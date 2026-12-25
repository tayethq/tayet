// Entry point of the `cofre` custody agent, which receives the session keys of every encrypted
// room it is in and deposits them in the escrow. Pure wiring: the custody logic lives in
// custody-loop.ts (ports + fakes in the unit tests); what only the integration proves lives
// here: SDK, storage shim, signals.
//
// BOOT ORDER (critical, do not reorder):
//   1. fail-closed config (AGENT_STORAGE_KEY missing/wrong → the process does NOT start);
//   2. chdir(AGENT_STORE_DIR): node-indexeddb's LevelDBManager resolves `${cwd}/indexeddb`
//      as a singleton AT IMPORT;
//   3. whoami with the mct_ (BEFORE touching the store): the token's deviceId is compared with
//      the local marker; a mismatch = the store of a dead device → identity-reset;
//   4. dbManager.loadCache() BEFORE importing node-indexeddb/auto and the SDK;
//   5. persistent, encrypted initRustCrypto (storageKey: without it the store is born in
//      cleartext on disk).
//
// Shutdown (SIGTERM): stop sync → Level's flushWrites() → checkpoint → exit 0.
// SIGKILL with pending writes was not measured. Accepted risk: orderly death is the contract,
// and a torn store falls into the observable `store-unusable` path.
//
// Logs: one JSON line per signal (`evt`). room_id/session_id are operational and may appear;
// key MATERIAL (session_key, storageKey, token) NEVER does, the same discipline as the escrow.

import { readFile, rm, mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MatrixClient, MatrixEvent } from 'matrix-js-sdk'
import { loadConfig, type AgentConfig } from './config.ts'
import { addressedOf } from './addressed.ts'
import { readCheckpoint, writeCheckpoint } from './checkpoint.ts'
import {
  custodyTick,
  newCustodyState,
  RoomGoneError,
  type CustodyPorts,
  type SessionExportEntry,
} from './custody-loop.ts'
import { joinTick, newJoinQueueState, type JoinOutcome, type JoinPorts } from './join-queue.ts'
import { escrowDepositor } from './escrow-client.ts'
import { installIdbPrune, readInstalledIdbVersion } from './idb-prune.ts'

const TICK_MS = 3_000
const CHECKPOINT_MS = 10_000
// Margin over the checkpoint in the catch-up pagination: the checkpoint is written every
// CHECKPOINT_MS, so the real last instant alive can be up to that much more recent. 5 min of
// slack costs a few pages and never loses a birth.
const CHECKPOINT_MARGIN_MS = 5 * 60_000
// Page cap per room when there is NO checkpoint (first boot with an empty store): a search
// bounded by construction, never an endless sweep.
const MAX_BACKFILL_PAGES = 50
const SCROLLBACK_PAGE = 50

function log(line: Record<string, unknown>): void {
  console.log(JSON.stringify(line))
}

function fatal(line: Record<string, unknown>): never {
  log({ evt: 'fatal', ...line })
  process.exit(1)
}

// ── Identity: local marker of the device/keys (makes the loss window observable) ──────────

interface IdentityMarker {
  deviceId: string
  ed25519: string
  curve25519: string
}

async function readMarker(file: string): Promise<IdentityMarker | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as IdentityMarker
    if (
      typeof parsed.deviceId === 'string' &&
      typeof parsed.ed25519 === 'string' &&
      typeof parsed.curve25519 === 'string'
    ) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(value))
  await rename(tmp, file)
}

// ── Minimal REST (whoami/context): 429 retry in the style of the repo's harness ───────────

// The status travels in the error: `addressedAt` tells 404/403 (inaccessible room) from the
// rest without reading the message.
class HttpStatusError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function authedJson<T>(url: string, token: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (res.status === 429 && attempt < 10) {
      const retry = (await res.json().catch(() => ({}))) as { retry_after_ms?: number }
      await new Promise((r) => setTimeout(r, (retry.retry_after_ms ?? 500) + 100))
      continue
    }
    if (!res.ok) throw new HttpStatusError(`GET ${new URL(url).pathname} -> ${res.status}`, res.status)
    return (await res.json()) as T
  }
}

async function whoamiBounded(
  hsUrl: string,
  token: string,
): Promise<{ userId: string; deviceId: string }> {
  const deadline = Date.now() + 120_000
  let last = 'no attempt'
  while (Date.now() < deadline) {
    try {
      const r = await authedJson<{ user_id: string; device_id?: string }>(
        `${hsUrl}/_matrix/client/v3/account/whoami`,
        token,
      )
      if (r.device_id === undefined) throw new Error('whoami returned no device_id')
      return { userId: r.user_id, deviceId: r.device_id }
    } catch (err) {
      last = String(err)
      await new Promise((r) => setTimeout(r, 2_000))
    }
  }
  fatal({ stage: 'whoami', message: `homeserver/token não respondeu: ${last}` })
}

// ── Boot ──────────────────────────────────────────────────────────────────────────────────

let config: AgentConfig
try {
  config = loadConfig(process.env)
} catch (err) {
  fatal({ stage: 'config', message: String(err) })
}

await mkdir(config.storeDir, { recursive: true })
// BEFORE any import of node-indexeddb (singleton per cwd).
process.chdir(config.storeDir)

// ── Atomic remediation lives in the PROVISIONING, never here ──────────────────────────────
// Why the agent cannot remediate itself, as measured: a local wipe with a live token brings
// back the SAME device with a new olm identity. The device keys are re-accepted (mutable), the
// OTK upload gets a 400 (the reset counter collides) and the server serves dead OTKs with
// check_agent GREEN. The correct remediation is mint (new device) + wipe TOGETHER, and the
// mint belongs to the provisioning: ensure_agent_token, in both the dev-stack and the deploy
// scripts. The agent writes the sentinel and exits loudly; the restart crash-loop that lasts
// until the remediation is an accepted cost, LOUD on purpose.
const sentinelFile = join(config.storeDir, 'REMEDIATION_NEEDED')

async function haltForRemediation(reason: string, message?: string): Promise<never> {
  log({ evt: 'identity-reset', reason, ...(message !== undefined ? { message } : {}) })
  await writeJsonAtomic(sentinelFile, { reason, ...(message !== undefined ? { message } : {}) })
  log({ evt: 'remediation-needed', reason })
  process.exit(1)
}

{
  const pending = await readFile(sentinelFile, 'utf8').catch(() => null)
  if (pending !== null) {
    // Sentinel from a previous boot: NO network and no store. Exits before any key upload
    // (running half-remediated is what poisons the server).
    log({ evt: 'remediation-needed', sentinel: pending.trim() })
    process.exit(1)
  }
}

const token = (await readFile(config.tokenFile, 'utf8').catch(() => '')).trim()
if (token === '') fatal({ stage: 'token', message: `token vazio/ilegível em AGENT_TOKEN_FILE` })

const identity = await whoamiBounded(config.hsUrl, token)
log({ evt: 'whoami', userId: identity.userId, deviceId: identity.deviceId })

const markerFile = join(config.storeDir, 'identity.json')
const indexeddbDir = join(config.storeDir, 'indexeddb')
let marker = await readMarker(markerFile)
if (marker !== null && marker.deviceId !== identity.deviceId) {
  // New token = new device (each MAS mint creates a device). The store belongs to the dead
  // device: go on with an empty store, and the window becomes a signal, not silence.
  // The only wipe the agent still does on its own: here the device is ALREADY another one (the
  // mint happened), so the rebirth neither collides with an OTK counter nor reuses an
  // identity. It is safe.
  log({
    evt: 'identity-reset',
    reason: 'device-changed',
    previousDeviceId: marker.deviceId,
    deviceId: identity.deviceId,
  })
  await rm(indexeddbDir, { recursive: true, force: true })
  marker = null
}

// Order: loadCache → global shim → SDK.
const { default: dbManager } = await import('node-indexeddb/dbManager')
try {
  await dbManager.loadCache()
} catch (err) {
  // A torn Level blows up HERE, before initRustCrypto: same store-unusable class, same outcome
  // (sentinel + exit). Without this guard the process would die without a sentinel and the
  // restart would retry forever with no remediation signal.
  await haltForRemediation('store-unusable', String(err))
}
await import('node-indexeddb/auto')
try {
  const { IDBDatabase } = (await import('node-indexeddb')) as { IDBDatabase: unknown }
  const prune = installIdbPrune({ IDBDatabase, installedVersion: readInstalledIdbVersion(), log })
  if (!prune.ok) fatal({ stage: 'idb-version', installed: prune.installed, expected: prune.expected })
} catch (err) {
  fatal({ stage: 'idb-version', message: String(err) })
}
const sdk = await import('matrix-js-sdk')

const client: MatrixClient = sdk.createClient({
  baseUrl: config.hsUrl,
  userId: identity.userId,
  deviceId: identity.deviceId,
  accessToken: token,
})

try {
  await client.initRustCrypto({
    useIndexedDB: true,
    cryptoDatabasePrefix: 'tayet-cofre',
    storageKey: config.storageKey,
  })
} catch (err) {
  // Unusable store (corruption, wrong key). NEVER delete the store here: a restart with an
  // empty store and the SAME device is the recipe for the zombie (an agent that looks healthy
  // and receives no key). Sentinel + exit; the provisioning re-mints (new device) and wipes
  // TOGETHER.
  await haltForRemediation('store-unusable', String(err))
}

const crypto = client.getCrypto()
if (crypto === undefined) fatal({ stage: 'crypto', message: 'getCrypto() undefined pós-init' })

const ownKeys = await crypto.getOwnDeviceKeys()
if (marker !== null && (ownKeys.ed25519 !== marker.ed25519 || ownKeys.curve25519 !== marker.curve25519)) {
  // Same device, new keys: the store was recreated underneath. Carrying on is the measured
  // MECHANISM of the zombie (the OTK upload's 400 aborts the batch; the server keeps serving
  // OTKs of the dead identity). Sentinel + exit, without touching anything.
  await haltForRemediation('keys-diverged')
}
await writeJsonAtomic(markerFile, {
  deviceId: identity.deviceId,
  ed25519: ownKeys.ed25519,
  curve25519: ownKeys.curve25519,
} satisfies IdentityMarker)
log({ evt: 'identity', deviceId: identity.deviceId, ed25519: ownKeys.ed25519 })

// ── Loop state: cache of deposited sessions (optimization; the truth is the escrow) ───────

const depositedFile = join(config.storeDir, 'deposited.json')
const depositedAtBoot = await readFile(depositedFile, 'utf8')
  .then((raw) => JSON.parse(raw) as string[])
  .catch(() => [] as string[])
const state = newCustodyState(depositedAtBoot)
let depositedDirty = false

const checkpointFile = join(config.storeDir, 'checkpoint.json')
const bootCheckpoint = await readCheckpoint(checkpointFile)
const backfillCutoffTs =
  bootCheckpoint === null ? null : bootCheckpoint.lastAliveTs - CHECKPOINT_MARGIN_MS
log({ evt: 'boot', checkpoint: bootCheckpoint?.lastAliveTs ?? null })

// ── Timeline index: sessionId → first event seen (lowest origin_server_ts) ────────────────

interface FirstEvent {
  eventId: string
  ts: number
}
const firstEvents = new Map<string, FirstEvent>()
const firstEventKey = (roomId: string, sessionId: string): string => `${roomId}\n${sessionId}`

function indexTimelines(): void {
  for (const room of client.getRooms()) {
    for (const ev of room.getLiveTimeline().getEvents()) {
      indexEvent(room.roomId, ev)
    }
  }
}

function indexEvent(roomId: string, ev: MatrixEvent): void {
  if (ev.getWireType() !== 'm.room.encrypted') return
  const wire = ev.getWireContent() as { algorithm?: unknown; session_id?: unknown }
  if (wire.algorithm !== 'm.megolm.v1.aes-sha2' || typeof wire.session_id !== 'string') return
  const eventId = ev.getId()
  if (eventId === undefined) return
  const key = firstEventKey(roomId, wire.session_id)
  const known = firstEvents.get(key)
  if (known === undefined || ev.getTs() < known.ts) {
    firstEvents.set(key, { eventId, ts: ev.getTs() })
  }
}

// ── Backfill (catch-up after downtime): paginate backwards UP TO the checkpoint ───────────

const backfillWanted = new Set<string>()
const backfillPages = new Map<string, number>()
const backfillExhausted = new Set<string>()

async function backfillStep(): Promise<void> {
  for (const roomId of backfillWanted) {
    if (backfillExhausted.has(roomId)) continue
    const room = client.getRoom(roomId)
    // Room out of reach: the loop has already skipped its sessions as `room-gone`.
    if (room === null || room.getMyMembership() !== 'join') continue
    const events = room.getLiveTimeline().getEvents()
    const oldestTs = events.length > 0 ? events[0]!.getTs() : null
    if (backfillCutoffTs !== null && oldestTs !== null && oldestTs <= backfillCutoffTs) {
      // Already past the last instant alive: a birth during the downtime would be AFTER this
      // point. If the session still has no first event here, the signal stays in the log.
      backfillExhausted.add(roomId)
      log({ evt: 'backfill-cutoff-reached', roomId, oldestTs })
      continue
    }
    const pages = backfillPages.get(roomId) ?? 0
    if (pages >= MAX_BACKFILL_PAGES) {
      backfillExhausted.add(roomId)
      log({ evt: 'backfill-page-cap', roomId, pages })
      continue
    }
    const before = events.length
    try {
      await client.scrollback(room, SCROLLBACK_PAGE)
    } catch (err) {
      log({ evt: 'backfill-error', roomId, message: String(err) })
      continue
    }
    backfillPages.set(roomId, pages + 1)
    const after = room.getLiveTimeline().getEvents().length
    if (after === before) {
      // No progress = the start of the room's history was reached.
      backfillExhausted.add(roomId)
      log({ evt: 'backfill-history-start', roomId, pages: pages + 1 })
    }
  }
  backfillWanted.clear()
}

// ── Ports of the custody loop ─────────────────────────────────────────────────────────────

const depositToEscrow = escrowDepositor(config.escrowUrl, token)

// ── Join queue (serialized, free of livelock; gives up only on a dead room) ───────────────

const joinState = newJoinQueueState()

// Classification of the SDK error, in the shape of the live typings (MatrixError.data carries
// the Matrix error body, with retry_after_ms on M_LIMIT_EXCEEDED; httpStatus is the HTTP status:
// agent/node_modules/matrix-js-sdk/lib/http-api/errors.d.ts:38-53).
//
// Measured: for an invited room where NO local member is `join`, Synapse classifies the join as
// REMOTE and returns 404 M_UNKNOWN "Can't join remote room because no servers that are in the
// room have been provided."; on a single server that join never completes. 404 is the
// discriminator (it also covers an unknown/purged room: equally unjoinable forever). The 429 of
// the remote path (rc_joins.remote) has the SAME errcode as the local one, indistinguishable
// client-side, but with the queue honoring retry_after an attempt eventually gets past the
// limiter and receives the 404 that decides.
function classifyJoinError(err: unknown): JoinOutcome {
  const e = err as {
    httpStatus?: unknown
    errcode?: unknown
    data?: { retry_after_ms?: unknown }
  }
  if (e.errcode === 'M_LIMIT_EXCEEDED') {
    const retry = e.data?.retry_after_ms
    return { kind: 'ratelimited', retryAfterMs: typeof retry === 'number' ? retry : null }
  }
  if (e.httpStatus === 404) return { kind: 'dead', message: String(err) }
  return { kind: 'error', message: String(err) }
}

const joinPorts: JoinPorts = {
  invitedRooms: () =>
    client
      .getRooms()
      .filter((room) => room.getMyMembership() === 'invite')
      .map((room) => room.roomId),
  async attemptJoin(roomId) {
    try {
      await client.joinRoom(roomId)
      return { kind: 'joined' }
    } catch (err) {
      return classifyJoinError(err)
    }
  },
  rejectInvite: async (roomId) => {
    await client.leave(roomId)
  },
  myMembership: (roomId) => client.getRoom(roomId)?.getMyMembership() ?? null,
  log,
  now: () => Date.now(),
}

// Cost of the export in the current tick: the export is O(sessions) on every tick, the
// candidate for a slow tick on an accumulated store. Measured here, in the wiring, not in
// custody-loop.
interface ExportCost {
  ms: number
  sessions: number
}
let lastExport: ExportCost | null = null

const ports: CustodyPorts = {
  async exportSessions(): Promise<SessionExportEntry[]> {
    const start = Date.now()
    const entries = JSON.parse(await crypto.exportRoomKeysAsJson()) as SessionExportEntry[]
    lastExport = { ms: Date.now() - start, sessions: entries.length }
    return entries
  },
  firstEventOf(roomId, sessionId) {
    return firstEvents.get(firstEventKey(roomId, sessionId))?.eventId ?? null
  },
  async addressedAt(roomId, eventId) {
    // State AT THAT event (limit=0): the birth snapshot, which is correct EVEN in catch-up,
    // because /context returns the state of the past, not the current one.
    let data: { state?: unknown }
    try {
      data = await authedJson<{ state?: unknown }>(
        `${config.hsUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(eventId)}?limit=0`,
        token,
      )
    } catch (err) {
      // 404 (purged room) / 403 (custody account out of the room) is terminal.
      if (err instanceof HttpStatusError && (err.status === 404 || err.status === 403)) {
        throw new RoomGoneError(err.message, err.status)
      }
      throw err
    }
    return addressedOf(data.state)
  },
  async deposit(entry, addressed) {
    const outcome = await depositToEscrow(entry, addressed)
    depositedDirty = true
    return outcome
  },
  needsBackfill(roomId, sessionId) {
    backfillWanted.add(roomId)
    void sessionId
  },
  roomDead: (roomId) => joinState.dead.has(roomId),
  roomAccess(roomId) {
    // Only after the sync is the room's absence from the SDK information.
    if (!syncHealthy) return 'unknown'
    const membership = client.getRoom(roomId)?.getMyMembership()
    return membership === 'join' || membership === 'invite' ? 'member' : 'gone'
  },
  log,
  now: () => Date.now(),
}

// ── Main loop ─────────────────────────────────────────────────────────────────────────────

let ticking = false
let lastCheckpointWrite = 0
let syncHealthy = false
let syncState: string | null = null
// A join with the sync stopped is a loop: /join answers 200 and the SDK never sees the
// transition. One signal per outage (reset when the sync comes back), not one per tick.
let joinSkipLogged = false

async function tick(): Promise<void> {
  if (ticking) return
  ticking = true
  const tickStart = Date.now()
  lastExport = null
  try {
    if (syncHealthy) {
      joinSkipLogged = false
      await joinTick(joinPorts, joinState)
    } else if (!joinSkipLogged) {
      joinSkipLogged = true
      log({ evt: 'join-skipped-sync', state: syncState })
    }
    indexTimelines()
    await custodyTick(ports, state)
    await backfillStep()
    if (depositedDirty) {
      await writeJsonAtomic(depositedFile, [...state.deposited])
      depositedDirty = false
    }
    if (syncHealthy && Date.now() - lastCheckpointWrite >= CHECKPOINT_MS) {
      await writeCheckpoint(checkpointFile, { lastAliveTs: Date.now() })
      lastCheckpointWrite = Date.now()
    }
  } catch (err) {
    log({ evt: 'tick-error', message: String(err) })
  } finally {
    // Only a tick that overruns the interval is a signal; a gauge on every tick would be noise.
    const tickMs = Date.now() - tickStart
    if (tickMs > TICK_MS) {
      // TS narrows to the `null` from the start of the tick; the export rewrites it during the await.
      const cost = lastExport as ExportCost | null
      log({ evt: 'tick-slow', tickMs, exportMs: cost?.ms ?? null, sessions: cost?.sessions ?? null })
    }
    ticking = false
  }
}

client.on(sdk.ClientEvent.ToDeviceEvent, (ev: MatrixEvent) => {
  if (ev.getType() !== 'm.room_key') return
  const content: { room_id?: unknown; session_id?: unknown } = ev.getContent()
  log({
    evt: 'room-key-received',
    roomId: typeof content.room_id === 'string' ? content.room_id : null,
    sessionId: typeof content.session_id === 'string' ? content.session_id : null,
    sender: ev.getSender() ?? null,
  })
  void tick()
})

// Every transition becomes a signal: on a homeserver restart the SDK goes through RECONNECTING
// without ever reaching ERROR, and only ERROR used to be logged, so the outage was invisible.
client.on(sdk.ClientEvent.Sync, (next: string) => {
  syncHealthy = next === 'PREPARED' || next === 'SYNCING'
  if (next !== syncState) {
    log({ evt: 'sync-state', from: syncState, to: next })
    syncState = next
  }
})

// ── Orderly shutdown (compose's SIGTERM; stop_grace_period covers the flush) ──────────────

// The interval is born BEFORE startClient: a tick with empty state is a cheap no-op, and the
// shutdown can reference it without a TDZ window on an early SIGTERM.
const interval = setInterval(() => void tick(), TICK_MS)
let shuttingDown = false
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  log({ evt: 'shutdown', signal })
  clearInterval(interval)
  client.stopClient()
  try {
    if (depositedDirty) await writeJsonAtomic(depositedFile, [...state.deposited])
    await dbManager.flushWrites()
    // Checkpoint only if the sync was healthy: last-alive = "alive AND syncing". Advancing it
    // with a broken sync would wrongly shrink the catch-up search.
    if (syncHealthy) await writeCheckpoint(checkpointFile, { lastAliveTs: Date.now() })
  } catch (err) {
    log({ evt: 'shutdown-error', message: String(err) })
    process.exit(1)
  }
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

await client.startClient({ initialSyncLimit: 30 })
log({ evt: 'started' })
