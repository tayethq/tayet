// Join queue of the auto-join (the custody account must join: the addressed snapshot needs the
// room state, and an invite only sees stripped state), serialized and free of livelock.
// Measured facts that fix the design:
//   · Synapse's Ratelimiter counts REJECTED attempts: a blind retry (~2/s) escalates its own
//     retry_after (87 s measured) and locks the room for hours; a restart does not cure it;
//   · the queue starved behind the locked rooms: 6 new rooms with NO attempt at all while
//     4 zombies cycled.
// Hence the four invariants of this module:
//   · ONE join in flight at a time (serialization), but NEVER head-of-line: a rescheduled
//     room leaves the front and the next eligible one tries in the SAME tick;
//   · a 429 honors the server's retry_after_ms + margin: a rejected attempt is never
//     hammered again inside the window the server itself asked for;
//   · giving up ≠ delaying: after N attempts the room gets the escalated signal `join-stalled`
//     and CONTINUES at a low cadence (abandoning the join = abandoning coverage, since the
//     deposit requires the join). Only a DEAD room is given up on: without a local `join`
//     member Synapse classifies the join as remote and it NEVER completes on a single server.
//     Giving up becomes the `room-dead` signal, and the room's sessions are skipped in the
//     custody loop (roomDead: material unrecoverable BY DESIGN);
//   · `joined` without a transition in the SDK does not re-enqueue: `/join` is idempotent on
//     the server (200 without a new event, so no /sync corrects the local `invite`), and
//     re-enqueueing once looped on every tick. The room waits for confirmation in
//     `awaitingSync`; without it by JOIN_CONFIRM_TIMEOUT_MS, `join-unconfirmed` signal and the
//     stall cadence.
//
// Free of I/O through injected ports, like custody-loop: classifying the SDK error (429/404)
// stays in the wiring (main.ts); the unit tests prove the queue with fakes.

export type JoinOutcome =
  | { kind: 'joined' }
  | { kind: 'ratelimited'; retryAfterMs: number | null }
  | { kind: 'dead'; message: string }
  | { kind: 'error'; message: string }

export interface JoinPorts {
  // Rooms where my current membership is `invite` (source: the SDK's sync).
  invitedRooms(): string[]
  // ONE join attempt, already classified by the wiring. Never rejects.
  attemptJoin(roomId: string): Promise<JoinOutcome>
  // Rejects the dead room's invite (POST /leave: confirmed 200 even without a local `join`
  // member). Without the reject the dead invite persists on the server: the `dead` set is in
  // memory, so EVERY restart re-enqueues the whole backlog and pays the rc_joins.remote budget
  // again (0.01/s!). That buildup was measured, with the NEW dead room starved behind the
  // ~90 s retry_after of the old zombies.
  rejectInvite(roomId: string): Promise<void>
  // Current membership of the room in the SDK (null = unknown room): the join's confirmation.
  myMembership(roomId: string): string | null
  log(line: Record<string, unknown>): void
  now(): number
}

export interface JoinQueueState {
  queue: Map<string, { attempts: number; nextAttemptTs: number }>
  // Rooms given up on: the custody loop consults this to skip their sessions.
  dead: Set<string>
  // Rooms with `joined` whose SDK has not left `invite` yet: out of the queue until confirmed.
  awaitingSync: Map<string, { joinedAt: number }>
}

export function newJoinQueueState(): JoinQueueState {
  return { queue: new Map(), dead: new Set(), awaitingSync: new Map() }
}

// Margin over the server's retry_after_ms: the limiter counts rejected attempts, so arriving
// 1 ms early locks the room again. The margin buys the clock/network slack.
export const JOIN_RETRY_MARGIN_MS = 1_000
// 429 without retry_after_ms in the body (should not happen on Synapse; defense): fixed wait.
export const JOIN_DEFAULT_RETRY_MS = 5_000
// Escalated signal after N attempts without success: from there on the cadence drops.
export const JOIN_STALL_ATTEMPTS = 8
export const JOIN_STALLED_CADENCE_MS = 5 * 60_000
// Maximum wait for the `invite` → other transition in the SDK after a `joined`.
export const JOIN_CONFIRM_TIMEOUT_MS = 5 * 60_000
const JOIN_BACKOFF_BASE_MS = 2_000
const JOIN_BACKOFF_MAX_MS = 60_000

export async function joinTick(ports: JoinPorts, state: JoinQueueState): Promise<void> {
  for (const [roomId, { joinedAt }] of state.awaitingSync) {
    if (ports.myMembership(roomId) !== 'invite') {
      state.awaitingSync.delete(roomId)
      continue
    }
    const waitedMs = ports.now() - joinedAt
    if (waitedMs < JOIN_CONFIRM_TIMEOUT_MS) continue
    // The server accepted and the SDK never saw it: retrying in 3 s is the loop. Back to the
    // queue already at the stall count, with the next attempt only after the low cadence.
    state.awaitingSync.delete(roomId)
    ports.log({ evt: 'join-unconfirmed', roomId, waitedMs })
    state.queue.set(roomId, {
      attempts: JOIN_STALL_ATTEMPTS,
      nextAttemptTs: ports.now() + JOIN_STALLED_CADENCE_MS,
    })
  }
  for (const roomId of ports.invitedRooms()) {
    if (!state.queue.has(roomId) && !state.dead.has(roomId) && !state.awaitingSync.has(roomId)) {
      state.queue.set(roomId, { attempts: 0, nextAttemptTs: 0 })
    }
  }
  for (const [roomId, entry] of state.queue) {
    if (ports.now() < entry.nextAttemptTs) continue
    // Serialized by construction: one await at a time, in queue order. A rescheduled room
    // (future nextAttemptTs) is skipped by the guard above: zero head-of-line.
    const outcome = await ports.attemptJoin(roomId)
    entry.attempts += 1
    if (outcome.kind === 'joined') {
      state.queue.delete(roomId)
      state.awaitingSync.set(roomId, { joinedAt: ports.now() })
      ports.log({ evt: 'joined', roomId })
      continue
    }
    if (outcome.kind === 'dead') {
      state.queue.delete(roomId)
      state.dead.add(roomId)
      ports.log({ evt: 'room-dead', roomId, attempts: entry.attempts, message: outcome.message })
      try {
        await ports.rejectInvite(roomId)
        ports.log({ evt: 'invite-rejected', roomId })
      } catch (err) {
        // Best-effort: the room is already in `dead` (this process does not retry); on a
        // restart the 404→reject cycle retries discarding the invite.
        ports.log({ evt: 'invite-reject-failed', roomId, message: String(err) })
      }
      continue
    }
    let delayMs: number
    if (outcome.kind === 'ratelimited') {
      delayMs = (outcome.retryAfterMs ?? JOIN_DEFAULT_RETRY_MS) + JOIN_RETRY_MARGIN_MS
      ports.log({
        evt: 'join-ratelimited',
        roomId,
        attempt: entry.attempts,
        retryAfterMs: outcome.retryAfterMs,
      })
    } else {
      delayMs = Math.min(JOIN_BACKOFF_BASE_MS * 2 ** (entry.attempts - 1), JOIN_BACKOFF_MAX_MS)
      ports.log({ evt: 'join-error', roomId, attempt: entry.attempts, message: outcome.message })
    }
    if (entry.attempts >= JOIN_STALL_ATTEMPTS) {
      // The low cadence NEVER shortens the window the server asked for: max, not override.
      delayMs = Math.max(delayMs, JOIN_STALLED_CADENCE_MS)
      ports.log({ evt: 'join-stalled', roomId, attempts: entry.attempts, nextAttemptInMs: delayMs })
    }
    entry.nextAttemptTs = ports.now() + delayMs
  }
}
