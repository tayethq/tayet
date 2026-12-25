// The heart of the agent: an export-diff loop. The SOURCE of pending sessions is the crypto
// store itself (`exportRoomKeysAsJson`), which persists, so the diff survives a restart
// without auxiliary state. Each tick:
//
//   export → for each session not handled yet:
//     · initial index > 0 or undecodable → SKIPS with a signal (session received
//       mid-ratchet: the room predates the custody account's entry, and coverage starts at
//       the first session after that entry, because Megolm does not go backwards);
//     · first event of the session still unknown → DEFERS the deposit and asks for a
//       backfill (the addressed snapshot is the state AT THE FIRST event: without it there
//       is nothing to snapshot, and depositing with the current state would address people
//       who joined after the session was born);
//     · GET /context at the first event → addressed set at BIRTH → PUT to the escrow.
//       `exists` (200) is idempotent success: the TRUTH is the escrow's idempotency; the
//       local `deposited` set is an optimization (losing it only causes `exists` redeposits).
//     · network/5xx/escrow failure → retry with exponential backoff, NEVER discards: the
//       session stays pending until the escrow accepts it;
//     · inaccessible room (404/403 on /context, or room out of the SDK's reach after the
//       sync) → SKIPS with the `room-gone` signal: without /context there is no birth.
//
// Free of I/O through injected ports: the unit tests prove the loop with fakes, as elsewhere
// in the repo.

import { firstKnownIndexOf } from './megolm-index.ts'

// Entry of exportRoomKeysAsJson (shape confirmed on a real export). Extra fields of the entry
// (sender_key, m.shared_history, …) travel intact INSIDE `session` in the deposit.
export interface SessionExportEntry {
  room_id: string
  session_id: string
  session_key: string
  [key: string]: unknown
}

// The `addressedAt` wiring throws this error when /context answers 404/403 (room purged,
// custody account out of it). Terminal for the session, never a retry.
export class RoomGoneError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'RoomGoneError'
    this.status = status
  }
}

export interface CustodyPorts {
  exportSessions(): Promise<SessionExportEntry[]>
  // First KNOWN event of the session (lowest origin_server_ts seen in the timeline); null
  // while no event of it has been seen, which is what triggers the deferral.
  firstEventOf(roomId: string, sessionId: string): string | null
  // Room state AT THAT event (GET /context?limit=0), already reduced to localparts.
  addressedAt(roomId: string, eventId: string): Promise<string[]>
  deposit(entry: SessionExportEntry, addressed: string[]): Promise<'created' | 'exists'>
  // Tells the timeline's owner that the session needs backwards pagination (catch-up).
  needsBackfill(roomId: string, sessionId: string): void
  // Room the join queue gave up on: without a join there is no /context and no snapshot, so
  // its sessions are unrecoverable BY DESIGN and leave the pending set as skipped, never as
  // silence.
  roomDead(roomId: string): boolean
  // Is the room within the SDK's reach? `unknown` while the sync is not healthy (absence
  // before the sync proves nothing); `gone` = neither `join` nor `invite`.
  roomAccess(roomId: string): 'member' | 'gone' | 'unknown'
  log(line: Record<string, unknown>): void
  now(): number
}

export interface CustodyState {
  deposited: Set<string>
  skipped: Set<string>
  failures: Map<string, { count: number; nextAttemptTs: number }>
  // First-seen per pending session: feeds the `pending-sessions` gauge. In memory on purpose:
  // a restart observes again and resets the age, so the age is underestimated across restarts
  // (the count is not).
  firstSeen: Map<string, number>
  lastGaugeTs: number
}

export function newCustodyState(deposited: Iterable<string> = []): CustodyState {
  return {
    deposited: new Set(deposited),
    skipped: new Set(),
    failures: new Map(),
    firstSeen: new Map(),
    lastGaugeTs: 0,
  }
}

const BACKOFF_BASE_MS = 1_000
const BACKOFF_MAX_MS = 60_000
// Cadence of the pending gauge. Zero pending = silence (the gauge goes away).
export const PENDING_GAUGE_INTERVAL_MS = 60_000

export async function custodyTick(ports: CustodyPorts, state: CustodyState): Promise<void> {
  const skipRoomGone = (entry: SessionExportEntry, extra: Record<string, unknown> = {}): void => {
    // Inaccessible room: terminal skip with a signal, in the mold of `room-dead`. In memory: a
    // restart re-evaluates and re-emits once, by design (the skip is idempotent and needs no
    // new state on disk).
    state.skipped.add(entry.session_id)
    state.failures.delete(entry.session_id)
    ports.log({
      evt: 'session-skipped',
      reason: 'room-gone',
      roomId: entry.room_id,
      sessionId: entry.session_id,
      skippedTotal: state.skipped.size,
      ...extra,
    })
  }

  const entries = await ports.exportSessions()
  for (const entry of entries) {
    const sessionId = entry.session_id
    if (state.deposited.has(sessionId) || state.skipped.has(sessionId)) continue

    if (ports.roomDead(entry.room_id)) {
      // The room will never be joined: without /context there is no birth snapshot, and a room
      // everyone abandoned will have no new messages. Terminal skip with a signal.
      state.skipped.add(sessionId)
      ports.log({
        evt: 'session-skipped',
        reason: 'room-dead',
        roomId: entry.room_id,
        sessionId,
        skippedTotal: state.skipped.size,
      })
      continue
    }

    const index = firstKnownIndexOf(entry.session_key)
    if (index === null || index > 0) {
      state.skipped.add(sessionId)
      ports.log({
        evt: 'session-skipped',
        roomId: entry.room_id,
        sessionId,
        firstKnownIndex: index,
        skippedTotal: state.skipped.size,
      })
      continue
    }

    const failure = state.failures.get(sessionId)
    if (failure !== undefined && ports.now() < failure.nextAttemptTs) continue

    const firstEvent = ports.firstEventOf(entry.room_id, sessionId)
    if (firstEvent === null) {
      // No first event AND no room in the SDK after the sync: the backfill would have nowhere
      // to paginate, leaving a session silently pending forever. Skips with a signal.
      if (ports.roomAccess(entry.room_id) === 'gone') {
        skipRoomGone(entry)
        continue
      }
      ports.needsBackfill(entry.room_id, sessionId)
      continue
    }

    try {
      const addressed = await ports.addressedAt(entry.room_id, firstEvent)
      if (addressed.length === 0) {
        // A state with no join/invite member is not a valid birth: treated as a transient
        // failure (retry), never as an empty deposit (the escrow would reject it).
        throw new Error('empty addressed set')
      }
      const outcome = await ports.deposit(entry, addressed)
      state.deposited.add(sessionId)
      state.failures.delete(sessionId)
      ports.log({
        evt: 'session-deposited',
        roomId: entry.room_id,
        sessionId,
        firstEvent,
        outcome,
        addressedCount: addressed.length,
      })
    } catch (err) {
      if (err instanceof RoomGoneError) {
        skipRoomGone(entry, { firstEvent, status: err.status })
        continue
      }
      const count = (failure?.count ?? 0) + 1
      const backoffMs = Math.min(BACKOFF_BASE_MS * 2 ** (count - 1), BACKOFF_MAX_MS)
      state.failures.set(sessionId, { count, nextAttemptTs: ports.now() + backoffMs })
      ports.log({
        evt: 'deposit-retry',
        roomId: entry.room_id,
        sessionId,
        attempt: count,
        backoffMs,
        message: String(err),
      })
    }
  }

  // ── Pending gauge ───────────────────────────────────────────────────────────────────────
  // Pending = exported, not deposited, not skipped. The one-shot signal
  // (`backfill-cutoff-reached`) goes out once and turns into silence; the gauge re-emits every
  // ~60 s WHILE anything is pending, so a permanent pending session is never mute.
  const now = ports.now()
  const pending = entries.filter(
    (e) => !state.deposited.has(e.session_id) && !state.skipped.has(e.session_id),
  )
  const pendingIds = new Set(pending.map((e) => e.session_id))
  for (const e of pending) {
    if (!state.firstSeen.has(e.session_id)) state.firstSeen.set(e.session_id, now)
  }
  for (const id of state.firstSeen.keys()) {
    if (!pendingIds.has(id)) state.firstSeen.delete(id)
  }
  if (pending.length > 0 && now - state.lastGaugeTs >= PENDING_GAUGE_INTERVAL_MS) {
    const oldestTs = Math.min(...pending.map((e) => state.firstSeen.get(e.session_id)!))
    ports.log({ evt: 'pending-sessions', count: pending.length, oldestAgeMs: now - oldestTs })
    state.lastGaugeTs = now
  }
}
