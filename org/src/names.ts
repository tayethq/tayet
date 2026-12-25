// The organization's name registry: one `io.tayet.name` state event in #all per taken name, written
// only by `system`. The state key is an HMAC of the normalized name and the content names the holder
// by an HMAC of its id, so neither a name nor an id is in clear. An in-memory index, loaded from #all
// at boot, answers the checks; one serial queue orders every decision and write. Pending reservations
// live in memory only: a restart drops them and the client asks again.

import { createHmac, randomBytes } from 'node:crypto'
import { errorReason, type AuditLog } from './audit.ts'
import { AGENT_LOCALPART, type SeedAdmin, type SystemSession } from './mas-admin.ts'
import { ORG_MEMBER_EVENT, isTombstone, recordedKindOf, type Actor, type AsSystem, type PeopleResult, type WithPerson } from './people.ts'
import { AdminReadError, type OrgHomeserver, type StateEvent, type SynapseAdminReader } from './synapse.ts'

// A copy of normalizeName in shared/src/internal/names.ts (this service imports no other package):
// canonical decomposition without combining marks, lower case, hyphen read as space, runs of white
// space joined, ends trimmed. Both packages run the same vector table in their unit tests.
export function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
}

export const NAME_EVENT = 'io.tayet.name'
const CONVERSATION_EVENT = 'io.tayet.conversation'
const GROUP_EVENT = 'io.tayet.group' // groups.ts; not imported, to keep agents.ts → names.ts free of cycles
export const MAX_NAME_LENGTH = 255
export const MAX_PENDING_PER_ACCOUNT = 5
export const RESERVATION_TTL_MS = 10 * 60_000
export const NICKNAME_INTERVAL_MS = 60_000
const SEED_SESSION_TTL_S = 60
// A seed session is replaced this long before it expires, so no read starts on a dying token.
const SEED_SESSION_MARGIN_MS = 15_000
export const MAX_SEED_SESSIONS = 10
const SEED_READERS = 4
const LOAD_BACKOFF_MAX_MS = 60_000

export type UniqueKind = 'channel' | 'group' | 'agent'
type Entry = { class: 'unique'; kind: UniqueKind; holder: string } | { class: 'people'; holders: string[] }

interface Pending {
  key: string
  sub: string
  room?: string
  expiresAt: number
}

export interface NameKeys {
  nameKey(name: string): string
  holderKey(id: string): string
}

// The one secret of the registry: 32 random bytes in hex. It is never rotated; a lost key leaves the old
// entries orphaned and the next seed rebuilds what the server still holds.
export function nameKeys(hexKey: string): NameKeys {
  if (!/^[0-9a-f]{64}$/i.test(hexKey)) throw new Error('names key: expected 64 hex characters')
  const key = Buffer.from(hexKey, 'hex')
  const mac = (input: string): string => createHmac('sha256', key).update(input).digest('hex')
  return {
    nameKey: (name) => mac(`name:${normalizeName(name)}`),
    holderKey: (id) => mac(`holder:${id}`),
  }
}

export const isValidName = (name: unknown): name is string =>
  typeof name === 'string' && name.trim().length >= 1 && name.trim().length <= MAX_NAME_LENGTH && normalizeName(name) !== ''

export const isValidRoom = (room: unknown): room is string =>
  typeof room === 'string' && room.startsWith('!') && room.includes(':') && room.length <= MAX_NAME_LENGTH

function entryOf(content: Record<string, unknown>): Entry | null {
  if (content.class === 'unique' && typeof content.holder === 'string'
    && (content.kind === 'channel' || content.kind === 'group' || content.kind === 'agent')) {
    return { class: 'unique', kind: content.kind, holder: content.holder }
  }
  if (content.class === 'people' && Array.isArray(content.holders) && content.holders.every((h) => typeof h === 'string')) {
    return { class: 'people', holders: content.holders }
  }
  return null
}

// What the seed takes from one room's state. `all` is the organization room.
export interface Harvest {
  kind: UniqueKind | 'person'
  name: string
  holder: string // the plain id; hashed only at write time
}

export function harvestRoom(roomId: string, roomType: string | null, state: StateEvent[], all: string, excluded: Set<string>): Harvest[] {
  const one = (type: string): Record<string, unknown> | undefined => state.find((e) => e.type === type && e.stateKey === '')?.content
  const out: Harvest[] = []
  const createType = one('m.room.create')?.type
  const marker = one(CONVERSATION_EVENT)?.kind
  const roomName = one('m.room.name')?.name
  if (roomType !== 'm.space' && createType !== 'm.space' && marker !== 'direct' && marker !== 'group'
    && typeof roomName === 'string' && normalizeName(roomName) !== '') {
    out.push({ kind: 'channel', name: roomName, holder: roomId })
  }
  if (roomId !== all) return out
  const members = new Map<string, Record<string, unknown>>()
  for (const e of state) {
    if (e.type === ORG_MEMBER_EVENT) members.set(`@${e.stateKey}`, e.content)
    if (e.type === GROUP_EVENT && typeof e.content.handle === 'string' && normalizeName(e.content.handle) !== '') {
      out.push({ kind: 'group', name: e.content.handle, holder: e.stateKey })
    }
  }
  for (const [mxid, content] of members) {
    if (typeof content.name !== 'string' || normalizeName(content.name) === '') continue
    if (content.kind === 'agent') out.push({ kind: 'agent', name: content.name, holder: mxid })
    else if (content.kind !== 'guest' && !isTombstone(content)) out.push({ kind: 'person', name: content.name, holder: mxid })
  }
  for (const e of state) {
    if (e.type !== 'm.room.member' || e.content.membership !== 'join' || excluded.has(e.stateKey)) continue
    const record = members.get(e.stateKey)
    if (record?.kind === 'agent' || record?.kind === 'guest' || isTombstone(record)) continue
    const display = e.content.displayname
    if (typeof display === 'string' && normalizeName(display) !== '') out.push({ kind: 'person', name: display, holder: e.stateKey })
  }
  return out
}

export interface SeedReport {
  rooms: number
  written: number
  failed: number
  duplicates: Record<string, number>
  sessions: number
}

export interface NameClaims {
  claimUnique(kind: UniqueKind, name: string, holderId: string): Promise<'unavailable' | 'held' | 'in_use' | 'claimed'>
  releaseOthers(holderId: string, keepName: string): Promise<void>
  releaseName(name: string, holderId: string): Promise<void>
  joinPeople(name: string, holderId: string): Promise<'unavailable' | 'held' | 'in_use' | 'joined'>
  leavePeople(holderId: string, keepNames: string[]): Promise<void>
}

export interface Names extends NameClaims {
  nickname(actor: Actor, name: string): Promise<PeopleResult>
  reserve(actor: Actor, name: string, room: string | undefined): Promise<PeopleResult>
  confirm(actor: Actor, ficha: string, room: string, token: string): Promise<PeopleResult>
  release(actor: Actor, ficha: string): Promise<PeopleResult>
  ready(): boolean
  claimsReady(): boolean
  // Loads the index and seeds it, retrying either phase until it succeeds.
  start(): Promise<void>
  seed(): Promise<SeedReport | null>
}

export function createNames(deps: {
  keys: NameKeys
  withPerson: WithPerson
  asSystem: AsSystem
  synapse: OrgHomeserver
  admin: SeedAdmin & { revokeSession(id: string): Promise<void> }
  reader: SynapseAdminReader
  audit: AuditLog
  serverName: string
  custodyUsername: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  log?: (line: string) => void
}): Names {
  const { keys, withPerson, asSystem, synapse, admin, reader, audit } = deps
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const log = deps.log ?? ((line: string) => console.log(line))

  const index = new Map<string, Entry>()
  const byHolder = new Map<string, Set<string>>() // unique entries only: holder HMAC → name keys
  const pending = new Map<string, Pending>() // ficha → reservation
  const pendingByKey = new Map<string, string>() // name key → ficha
  const lastNickname = new Map<string, number>()
  let loaded = false
  let seeded = false
  // A removal can overtake the seed's snapshot. Skip that person's candidates from this boot.
  const removedDuringSeed = new Set<string>()
  let allRoom = ''

  let tail: Promise<unknown> = Promise.resolve()
  function serial<T>(op: () => Promise<T>): Promise<T> {
    const run = tail.then(op, op)
    tail = run.catch(() => undefined)
    return run
  }

  function setEntry(key: string, entry: Entry | null): void {
    const old = index.get(key)
    if (old?.class === 'unique') {
      const set = byHolder.get(old.holder)
      set?.delete(key)
      if (set?.size === 0) byHolder.delete(old.holder)
    }
    if (entry === null) {
      index.delete(key)
      return
    }
    index.set(key, entry)
    if (entry.class === 'unique') {
      const set = byHolder.get(entry.holder) ?? new Set<string>()
      set.add(key)
      byHolder.set(entry.holder, set)
    }
  }

  function dropPending(ficha: string): void {
    const p = pending.get(ficha)
    if (p === undefined) return
    pending.delete(ficha)
    if (pendingByKey.get(p.key) === ficha) pendingByKey.delete(p.key)
  }

  // An expired reservation counts as free; the next operation that looks at it removes it.
  function live(ficha: string | undefined): Pending | undefined {
    if (ficha === undefined) return undefined
    const p = pending.get(ficha)
    if (p !== undefined && p.expiresAt <= now()) {
      dropPending(ficha)
      return undefined
    }
    return p
  }

  const unavailable: PeopleResult = { status: 503, body: { reason: 'names_unavailable' } }
  const inUse: PeopleResult = { status: 409, body: { reason: 'name_in_use' } }
  const forbidden: PeopleResult = { status: 403, body: { reason: 'forbidden' } }
  const noContent: PeopleResult = { status: 204, body: {} }
  const isServiceAccount = (actor: Actor): boolean => actor.username === 'system' || actor.username === deps.custodyUsername

  async function writeEntry(token: string, roomId: string, key: string, entry: Entry | null): Promise<void> {
    await synapse.putState(token, roomId, NAME_EVENT, key, entry ?? {})
    setEntry(key, entry)
  }

  const claimUnique: NameClaims['claimUnique'] = (kind, name, holderId) => serial(async () => {
    if (!seeded) return 'unavailable'
    const key = keys.nameKey(name)
    const holder = keys.holderKey(holderId)
    const entry = index.get(key)
    if (entry?.class === 'unique' && entry.holder === holder) return 'held'
    if (entry !== undefined || live(pendingByKey.get(key)) !== undefined) return 'in_use'
    await asSystem((token, roomId) => writeEntry(token, roomId, key, { class: 'unique', kind, holder }))
    return 'claimed'
  })

  const joinPeople: NameClaims['joinPeople'] = (name, holderId) => serial(async () => {
    if (!seeded) return 'unavailable'
    const key = keys.nameKey(name)
    const holder = keys.holderKey(holderId)
    const entry = index.get(key)
    if (entry?.class === 'unique' || live(pendingByKey.get(key)) !== undefined) return 'in_use'
    if (entry?.holders.includes(holder)) return 'held'
    await asSystem((token, roomId) =>
      writeEntry(token, roomId, key, { class: 'people', holders: [...(entry?.holders ?? []), holder] }),
    )
    return 'joined'
  })

  async function auditCleanup(failed: number): Promise<void> {
    try {
      await audit.record({ verb: 'names.release', outcome: 'error', failed })
    } catch {
      // A failed audit sink cannot prevent compensation or strand the queue.
    }
  }

  async function cleanup(changes: Array<[string, Entry | null]>): Promise<void> {
    if (changes.length === 0) return
    let written = 0
    try {
      await asSystem(async (token, roomId) => {
        for (const [key, entry] of changes) {
          try {
            await writeEntry(token, roomId, key, entry)
            written += 1
          } catch {
            // The failed change remains indexed.
          }
        }
      })
    } catch {
      // Including a session that could not be opened.
    }
    if (written < changes.length) await auditCleanup(changes.length - written)
  }

  const releaseOthers: NameClaims['releaseOthers'] = (holderId, keepName) => serial(async () => {
    const keep = keys.nameKey(keepName)
    const held = byHolder.get(keys.holderKey(holderId)) ?? []
    await cleanup([...held].filter((key) => key !== keep).map((key) => [key, null]))
  })

  const releaseName: NameClaims['releaseName'] = (name, holderId) => serial(async () => {
    const key = keys.nameKey(name)
    const entry = index.get(key)
    if (entry?.class === 'unique' && entry.holder === keys.holderKey(holderId)) await cleanup([[key, null]])
  })

  const leavePeople: NameClaims['leavePeople'] = (holderId, keepNames) => serial(async () => {
    const holder = keys.holderKey(holderId)
    if (!seeded && keepNames.length === 0) removedDuringSeed.add(holder)
    if (!loaded) return auditCleanup(1)
    const keep = new Set(keepNames.map((name) => keys.nameKey(name)))
    const changes: Array<[string, Entry | null]> = []
    for (const [key, entry] of index) {
      if (entry.class !== 'people' || keep.has(key) || !entry.holders.includes(holder)) continue
      const holders = entry.holders.filter((id) => id !== holder)
      changes.push([key, holders.length > 0 ? { class: 'people', holders } : null])
    }
    await cleanup(changes)
  })

  async function nickname(actor: Actor, name: string): Promise<PeopleResult> {
    const reply = async (result: PeopleResult, outcome: 'ok' | 'conflict' | 'forbidden' | 'error' | 'rate_limited') => {
      await audit.record({ sub: actor.sub, verb: 'names.nickname', outcome })
      return result
    }
    if (isServiceAccount(actor) || AGENT_LOCALPART.test(actor.username)) return reply(forbidden, 'forbidden')
    if (!seeded) return reply(unavailable, 'error')
    const holderId = `@${actor.username}:${deps.serverName}`
    return withPerson(holderId, async () => {
      const record = await asSystem((token, roomId) =>
        synapse.getState(token, roomId, ORG_MEMBER_EVENT, holderId.slice(1)),
      )
      if (isTombstone(record) || recordedKindOf(record) === 'agent') return reply(forbidden, 'forbidden')
      if (recordedKindOf(record) !== 'member') return reply(noContent, 'ok')
      const last = lastNickname.get(holderId)
      const wait = last === undefined ? 0 : last + NICKNAME_INTERVAL_MS - now()
      if (wait > 0) {
        return reply({
          status: 429,
          body: { reason: 'nickname_too_soon' },
          headers: { 'Retry-After': String(Math.ceil(wait / 1000)) },
        }, 'rate_limited')
      }
      if (name !== '') {
        const claim = await joinPeople(name, holderId)
        if (claim === 'in_use') return reply(inUse, 'conflict')
        if (claim === 'unavailable') return reply(unavailable, 'error')
      }
      const fullName = typeof record?.name === 'string' ? record.name : ''
      await leavePeople(holderId, [fullName, name].filter(Boolean))
      const result = await reply(noContent, 'ok')
      lastNickname.set(holderId, now())
      return result
    })
  }

  async function reserve(actor: Actor, name: string, room: string | undefined): Promise<PeopleResult> {
    if (!loaded) return unavailable
    if (isServiceAccount(actor)) return forbidden
    const key = keys.nameKey(name)
    return serial(async () => {
      const entry = index.get(key)
      if (entry !== undefined && !(entry.class === 'unique' && room !== undefined && entry.holder === keys.holderKey(room))) {
        await audit.record({ sub: actor.sub, verb: 'names.reserve', outcome: 'conflict' })
        return inUse
      }
      const heldFicha = pendingByKey.get(key)
      const held = live(heldFicha)
      if (held !== undefined) {
        if (heldFicha !== undefined && held.sub === actor.sub && room !== undefined && held.room === room) {
          await audit.record({ sub: actor.sub, verb: 'names.reserve', outcome: 'unchanged' })
          return { status: 201, body: { ficha: heldFicha, expiresAt: new Date(held.expiresAt).toISOString() } }
        }
        await audit.record({ sub: actor.sub, verb: 'names.reserve', outcome: 'conflict' })
        return inUse
      }
      const mine = [...pending.keys()].filter((f) => live(f)?.sub === actor.sub).length
      if (mine >= MAX_PENDING_PER_ACCOUNT) {
        await audit.record({ sub: actor.sub, verb: 'names.reserve', outcome: 'rate_limited' })
        return { status: 429, body: { reason: 'too_many_pending' } }
      }
      const ficha = randomBytes(16).toString('hex')
      const expiresAt = now() + RESERVATION_TTL_MS
      pending.set(ficha, { key, sub: actor.sub, expiresAt, ...(room !== undefined ? { room } : {}) })
      pendingByKey.set(key, ficha)
      await audit.record({ sub: actor.sub, verb: 'names.reserve', outcome: 'created' })
      return { status: 201, body: { ficha, expiresAt: new Date(expiresAt).toISOString() } }
    })
  }

  // The caller's own view of the room, read with the caller's token before the queue: the room must
  // carry the reserved name, and the caller must hold the level that sets it. Any refusal keeps the
  // reservation, so the caller can try again before it expires.
  async function checkRoom(actor: Actor, key: string, room: string, token: string): Promise<PeopleResult | null> {
    const failed: PeopleResult = { status: 502, body: { reason: 'names_unavailable' } }
    const read = async (type: string): Promise<{ status: number; content?: Record<string, unknown> } | null> => {
      try {
        return await synapse.readStateAs(token, room, type, '')
      } catch {
        return null
      }
    }
    const name = await read('m.room.name')
    if (name === null || name.status >= 500) return failed
    if (name.status !== 200) return forbidden
    const value = name.content?.name
    if (typeof value !== 'string' || keys.nameKey(value) !== key) return { status: 400, body: { reason: 'room_name_mismatch' } }
    const levels = await read('m.room.power_levels')
    if (levels === null || levels.status >= 500) return failed
    // No power levels event: every account but the creator is at 0 and the name needs 50 (Synapse
    // event_auth get_user_power_level and get_send_level). The creator is not recognized here, so the
    // check refuses.
    if (levels.status === 404) return forbidden
    if (levels.status !== 200) return forbidden
    const pl = levels.content ?? {}
    const mxid = `@${actor.username}:${deps.serverName}`
    const asNumber = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    const users = (pl.users ?? {}) as Record<string, unknown>
    const events = (pl.events ?? {}) as Record<string, unknown>
    const mine = asNumber(users[mxid]) ?? asNumber(pl.users_default) ?? 0
    const needed = asNumber(events['m.room.name']) ?? asNumber(pl.state_default) ?? 50
    return mine >= needed ? null : forbidden
  }

  async function confirm(actor: Actor, ficha: string, room: string, token: string): Promise<PeopleResult> {
    if (!loaded) return unavailable
    if (isServiceAccount(actor)) return forbidden
    // The reservation's own checks first, so the room is only read for a live ficha of the caller's.
    const before = live(ficha)
    if (before === undefined) return { status: 404, body: { reason: 'not_found' } }
    if (before.sub !== actor.sub) {
      await audit.record({ sub: actor.sub, verb: 'names.confirm', outcome: 'forbidden' })
      return forbidden
    }
    if (before.room !== undefined && before.room !== room) return { status: 400, body: { reason: 'invalid_room' } }
    const refused = await checkRoom(actor, before.key, room, token)
    if (refused !== null) {
      await audit.record({ sub: actor.sub, verb: 'names.confirm', outcome: refused.status === 502 ? 'error' : refused.status === 400 ? 'bad_target' : 'forbidden' })
      return refused
    }
    return serial(async () => {
      const p = live(ficha)
      if (p === undefined) return { status: 404, body: { reason: 'not_found' } }
      if (p.sub !== actor.sub) {
        await audit.record({ sub: actor.sub, verb: 'names.confirm', outcome: 'forbidden' })
        return forbidden
      }
      if (p.room !== undefined && p.room !== room) return { status: 400, body: { reason: 'invalid_room' } }
      const holder = keys.holderKey(room)
      const entry = index.get(p.key)
      if (entry?.class === 'unique' && entry.holder === holder) {
        dropPending(ficha)
        await audit.record({ sub: actor.sub, verb: 'names.confirm', outcome: 'unchanged' })
        return noContent
      }
      if (entry !== undefined) {
        dropPending(ficha)
        await audit.record({ sub: actor.sub, verb: 'names.confirm', outcome: 'conflict' })
        return inUse
      }
      // The new entry first, then the room's other names: a failed release stays in the index and is
      // retried at the room's next confirmation.
      const firm: Entry = { class: 'unique', kind: 'channel', holder }
      const failed = await asSystem(async (token, roomId) => {
        await writeEntry(token, roomId, p.key, firm)
        dropPending(ficha)
        let failures = 0
        for (const old of [...(byHolder.get(holder) ?? [])]) {
          if (old === p.key) continue
          try {
            await writeEntry(token, roomId, old, null)
          } catch {
            failures += 1
          }
        }
        return failures
      })
      await audit.record({ sub: actor.sub, verb: 'names.confirm', outcome: 'completed', ...(failed > 0 ? { failed } : {}) })
      return noContent
    })
  }

  async function release(actor: Actor, ficha: string): Promise<PeopleResult> {
    if (!loaded) return unavailable
    if (isServiceAccount(actor)) return forbidden
    return serial(async () => {
      const p = live(ficha)
      if (p === undefined) return noContent
      if (p.sub !== actor.sub) {
        await audit.record({ sub: actor.sub, verb: 'names.release', outcome: 'forbidden' })
        return forbidden
      }
      dropPending(ficha)
      await audit.record({ sub: actor.sub, verb: 'names.release', outcome: 'ok' })
      return noContent
    })
  }

  async function load(): Promise<void> {
    let wait = 1_000
    for (;;) {
      try {
        const events = await asSystem(async (token, roomId) => {
          allRoom = roomId
          return synapse.stateOfType(token, roomId, NAME_EVENT)
        })
        await serial(() => {
          for (const { stateKey, content } of events) {
            const entry = entryOf(content)
            if (entry !== null) setEntry(stateKey, entry)
          }
          loaded = true
          return Promise.resolve()
        })
        await audit.record({ verb: 'names.load', outcome: 'ok', count: index.size }).catch(() => undefined)
        return
      } catch (err) {
        await audit.record({ verb: 'names.load', outcome: 'error', reason: errorReason(err) }).catch(() => undefined)
        await sleep(wait)
        wait = Math.min(wait * 2, LOAD_BACKOFF_MAX_MS)
      }
    }
  }

  class SeedAbort extends Error {}

  // The seed's admin sessions: one at a time, replaced before it expires or when Synapse refuses it,
  // at most MAX_SEED_SESSIONS; every one is revoked when replaced and the last in `finally`.
  function seedSessions() {
    let current: { session: SystemSession; mintedAt: number } | undefined
    let renewing: Promise<string> | undefined
    let used = 0
    const revoke = (s: SystemSession): Promise<void> => admin.revokeSession(s.id).catch(() => undefined)
    function renew(stale: string | undefined): Promise<string> {
      if (current !== undefined && current.session.token !== stale) return Promise.resolve(current.session.token)
      renewing ??= (async () => {
        try {
          if (used >= MAX_SEED_SESSIONS) throw new SeedAbort('seed sessions exhausted')
          used += 1
          const old = current
          current = undefined
          if (old !== undefined) await revoke(old.session)
          const session = await admin.mintSystemSeedSession(SEED_SESSION_TTL_S)
          current = { session, mintedAt: now() }
          return session.token
        } finally {
          renewing = undefined
        }
      })()
      return renewing
    }
    return {
      used: () => used,
      async token(): Promise<string> {
        if (renewing !== undefined) return renewing
        if (current !== undefined && now() - current.mintedAt < SEED_SESSION_TTL_S * 1000 - SEED_SESSION_MARGIN_MS) {
          return current.session.token
        }
        return renew(current?.session.token)
      },
      renew,
      async close(): Promise<void> {
        if (renewing !== undefined) await renewing.catch(() => undefined)
        if (current !== undefined) await revoke(current.session)
        current = undefined
      },
    }
  }

  async function readAll(): Promise<{ rooms: number; found: Harvest[]; sessions: number }> {
    const sessions = seedSessions()
    try {
      async function withToken<T>(read: (token: string) => Promise<T>): Promise<T> {
        const token = await sessions.token()
        try {
          return await read(token)
        } catch (err) {
          if (!(err instanceof AdminReadError && err.status === 401)) throw err
          return read(await sessions.renew(token))
        }
      }
      const rooms: Array<{ roomId: string; roomType: string | null }> = []
      let from: number | undefined
      for (let page = 0; ; page += 1) {
        if (page > 10_000) throw new Error('admin rooms: too many pages')
        const batch = await withToken((t) => reader.rooms(t, from))
        rooms.push(...batch.rooms)
        if (batch.next === undefined) break
        from = batch.next
      }
      const excluded = new Set([`@system:${deps.serverName}`, `@${deps.custodyUsername}:${deps.serverName}`])
      // Kept in the room list's order, so which of two duplicates is written does not depend on timing.
      const found: Harvest[][] = []
      let next = 0
      async function worker(): Promise<void> {
        while (next < rooms.length) {
          const at = next++
          const room = rooms[at]!
          const state = await withToken((t) => reader.roomState(t, room.roomId))
          found[at] = harvestRoom(room.roomId, room.roomType, state, allRoom, excluded)
        }
      }
      const workers = Array.from({ length: Math.min(SEED_READERS, rooms.length) }, () => worker().catch((err: unknown) => {
        next = rooms.length
        throw err
      }))
      const results = await Promise.allSettled(workers)
      const failed = results.find((result) => result.status === 'rejected')
      if (failed !== undefined) throw failed.reason
      return { rooms: rooms.length, found: found.flat(), sessions: sessions.used() }
    } finally {
      await sessions.close()
    }
  }

  const ORDER: Record<Harvest['kind'], number> = { channel: 0, group: 1, agent: 2, person: 3 }

  async function seed(): Promise<SeedReport | null> {
    let read: Awaited<ReturnType<typeof readAll>>
    try {
      read = await readAll()
    } catch (err) {
      await audit.record({ verb: 'names.seed', outcome: 'error', reason: errorReason(err) }).catch(() => undefined)
      log(JSON.stringify({ evt: 'names-seed', outcome: 'error' }))
      return null
    }
    const report: SeedReport = { rooms: read.rooms, written: 0, failed: 0, duplicates: {}, sessions: read.sessions }
    const seen = new Set<string>()
    const candidates = read.found
      .map((h) => ({ kind: h.kind, key: keys.nameKey(h.name), holder: keys.holderKey(h.holder) }))
      .filter((c) => {
        const id = `${c.key}/${c.holder}`
        if (seen.has(id)) return false
        seen.add(id)
        return true
      })
      .sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
    const duplicate = (held: Entry, kind: Harvest['kind']): void => {
      const pair = `${held.class === 'people' ? 'person' : held.kind}-${kind}`
      report.duplicates[pair] = (report.duplicates[pair] ?? 0) + 1
    }
    // If an earlier candidate fails to write, leave the key to the next attempt in the same order.
    const failedKeys = new Set<string>()
    for (const c of candidates) {
      if (failedKeys.has(c.key)) continue
      // Each entry is its own queue operation, so requests interleave with a long seed.
      await serial(async () => {
        const held = index.get(c.key)
        let next: Entry
        if (c.kind === 'person') {
          if (removedDuringSeed.has(c.holder)) return
          if (held?.class === 'unique') return duplicate(held, c.kind)
          if (held?.holders.includes(c.holder)) return
          next = { class: 'people', holders: [...(held?.holders ?? []), c.holder] }
        } else {
          if (held?.class === 'unique' && held.holder === c.holder) return
          if (held !== undefined) return duplicate(held, c.kind)
          next = { class: 'unique', kind: c.kind, holder: c.holder }
        }
        try {
          await asSystem((token, roomId) => writeEntry(token, roomId, c.key, next))
          report.written += 1
        } catch {
          failedKeys.add(c.key)
          report.failed += 1
        }
      })
    }
    await audit.record({ verb: 'names.seed', outcome: 'completed', seed: report }).catch(() => undefined)
    log(JSON.stringify({ evt: 'names-seed', ...report }))
    return report
  }

  return {
    reserve,
    confirm,
    release,
    claimUnique,
    releaseOthers,
    releaseName,
    joinPeople,
    leavePeople,
    nickname,
    ready: () => loaded,
    claimsReady: () => seeded,
    async start() {
      await load()
      let wait = 1_000
      for (;;) {
        const report = await seed()
        if (report !== null && report.failed === 0) {
          seeded = true
          removedDuringSeed.clear()
          return
        }
        await sleep(wait)
        wait = Math.min(wait * 2, LOAD_BACKOFF_MAX_MS)
      }
    },
    seed,
  }
}
