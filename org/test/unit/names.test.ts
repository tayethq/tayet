import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AuditEntry } from '../../src/audit.ts'
import type { Introspector } from '../../src/auth.ts'
import { keyedMutex, normalizeName as agentsNormalizeName } from '../../src/agents.ts'
import { masAdmin } from '../../src/mas-admin.ts'
import { createNames, nameKeys, normalizeName, RESERVATION_TTL_MS, type Names } from '../../src/names.ts'
import { createPeople, systemWriter, type People } from '../../src/people.ts'
import { createOrgServer, type OrgDeps } from '../../src/server.ts'
import { homeserver, synapseAdminReader } from '../../src/synapse.ts'
import { fakeFetch, ME, PROVIDER, ROOM, SERVER, seed } from '../support/fake-org.ts'

// The same table as shared/test/names.test.ts.
const VECTORS: Array<[string, string, string]> = [
  ['accent', 'Relatórios', 'relatorios'],
  ['upper case', 'VENDAS Sul', 'vendas sul'],
  ['hyphen', 'time-de-vendas', 'time de vendas'],
  ['repeated white space', 'time   de\t\nvendas', 'time de vendas'],
  ['ends', '  vendas  ', 'vendas'],
  ['NFC', 'José', 'jose'],
  ['NFD', 'José', 'jose'],
  ['hyphen next to spaces', 'a - b', 'a b'],
  ['only marks', '́̀', ''],
  ['only hyphens and spaces', ' - -- ', ''],
]

const KEY = 'abababababababababababababababababababababababababababababababab'
const keys = nameKeys(KEY)
const NAME = 'io.tayet.name'
const R1 = '!r1:tayet.local'
const R2 = '!r2:tayet.local'
const PATH = '/v1/org/names/reservations'

type RoomFixture = { type: string | null; state: Array<{ type: string; state_key: string; content: Record<string, unknown> }> }

let fake: ReturnType<typeof seed>
let lines: AuditEntry[]
let logs: string[]
let clock: number
let names: Names
let people: People
let failSession: boolean
let failAudit: boolean
let beforeFetch: ((method: string, path: string) => Promise<void> | undefined) | undefined
let server: Server | undefined
let base: string
// The admin API: the rooms besides #all, the tokens Synapse refuses, the rooms whose state read fails,
// the clock step of every state read, and the tokens each read used.
let adminRooms: Map<string, RoomFixture>
let expiredTokens: Set<string>
let failingRooms: Set<string>
let readStepMs: number
let adminTokens: string[]
// The caller's own view of the rooms (the confirm reads with the caller's token): the members with
// their level, the room's name, and the power levels when they differ from the members' (null: none).
type CallerRoom = { members: Map<string, number>; name?: string; levels?: Record<string, unknown> | null }
let callerRooms: Map<string, CallerRoom>
let callerReads: string[]
let callerFails: 'timeout' | 500 | undefined

const identities: Record<string, { sub: string; username: string }> = {
  'tok-alice': { sub: 'sub-alice', username: 'alice' },
  'tok-bob': { sub: 'sub-bob', username: 'bob' },
  'tok-system': { sub: 'sub-system', username: 'system' },
  'tok-cofre': { sub: 'sub-cofre', username: 'cofre' },
}
const introspector: Introspector = {
  subjectOf: () => Promise.resolve(null),
  accessOf: () => Promise.resolve(null),
  identityOf: (token) => Promise.resolve(identities[token] ?? null),
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function allRoomState(): RoomFixture['state'] {
  return [
    { type: 'm.room.name', state_key: '', content: { name: 'all' } },
    ...[...fake.state].map(([k, content]) => {
      const [type, ...stateKey] = k.split('|')
      return { type: type!, state_key: stateKey.join('|'), content }
    }),
  ]
}

function adminFetch(inner: typeof fetch): typeof fetch {
  return ((input: string, init?: RequestInit) => {
    const url = new URL(input)
    const path = decodeURIComponent(url.pathname)
    if (!path.startsWith('/_synapse/admin/v1/')) return inner(input, init)
    if ((init?.method ?? 'GET') !== 'GET') return Promise.resolve(json(405, {}))
    const token = /^Bearer (.+)$/.exec(new Headers(init?.headers).get('authorization') ?? '')?.[1] ?? ''
    const session = fake.sessions.find((s) => s.id === `sess-of-${token}`)
    if (session === undefined || session.revoked || expiredTokens.has(token)
      || !String(session.body.scope).split(' ').includes('urn:synapse:admin:*')) {
      return Promise.resolve(json(401, { errcode: 'M_UNKNOWN_TOKEN' }))
    }
    adminTokens.push(token)
    const all: Array<[string, RoomFixture]> = [[ROOM, { type: null, state: allRoomState() }], ...adminRooms]
    if (path === '/_synapse/admin/v1/rooms') {
      // Two rooms a page, whatever the limit: the reader walks every page.
      const from = Number(url.searchParams.get('from') ?? '0')
      const page = all.slice(from, from + 2).map(([id, r]) => ({ room_id: id, room_type: r.type }))
      return Promise.resolve(json(200, { rooms: page, ...(from + 2 < all.length ? { next_batch: from + 2 } : {}), total_rooms: all.length }))
    }
    const state = /^\/_synapse\/admin\/v1\/rooms\/([^/]+)\/state$/.exec(path)
    const room = all.find(([id]) => id === state?.[1])
    if (room === undefined) return Promise.resolve(json(404, {}))
    clock += readStepMs
    if (failingRooms.has(room[0])) return Promise.resolve(json(500, {}))
    return Promise.resolve(json(200, { state: room[1].state }))
  }) as typeof fetch
}

const nameEntries = (): Array<[string, Record<string, unknown>]> =>
  [...fake.state].filter(([k]) => k.startsWith(`${NAME}|`)).map(([k, v]) => [k.slice(NAME.length + 1), v])
const entry = (name: string): Record<string, unknown> | undefined => fake.state.get(`${NAME}|${keys.nameKey(name)}`)
const seedSessions = () => fake.sessions.filter((s) => s.body.human_name === 'org names seed')

function callerFetch(inner: typeof fetch): typeof fetch {
  return ((input: string, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(input).pathname)
    const token = /^Bearer (.+)$/.exec(new Headers(init?.headers).get('authorization') ?? '')?.[1] ?? ''
    const who = identities[token]
    const read = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/state\/([^/]+)\/$/.exec(path)
    if (who === undefined || read === null || (init?.method ?? 'GET') !== 'GET') return inner(input, init)
    callerReads.push(read[2]!)
    if (callerFails === 'timeout') return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    if (callerFails === 500) return Promise.resolve(json(500, {}))
    const room = callerRooms.get(read[1]!)
    const mxid = `@${who.username}:${SERVER}`
    if (room === undefined || !room.members.has(mxid)) return Promise.resolve(json(403, { errcode: 'M_FORBIDDEN' }))
    if (read[2] === 'm.room.name') return Promise.resolve(room.name === undefined ? json(404, {}) : json(200, { name: room.name }))
    if (read[2] === 'm.room.power_levels') {
      if (room.levels === null) return Promise.resolve(json(404, {}))
      return Promise.resolve(json(200, room.levels ?? { users: Object.fromEntries(room.members), users_default: 0, events: {}, state_default: 50 }))
    }
    return Promise.resolve(json(404, {}))
  }) as typeof fetch
}

// The room as the client leaves it before confirming: its name set, the given members at their levels.
function nameRoom(room: string, name: string, members: Record<string, number> = {}): void {
  const r = callerRooms.get(room) ?? { members: new Map<string, number>() }
  r.name = name
  for (const [user, level] of Object.entries(members)) r.members.set(`@${user}:${SERVER}`, level)
  callerRooms.set(room, r)
}

function build(): Names {
  const inner = callerFetch(adminFetch(fakeFetch(fake)))
  const fetchFn: typeof fetch = async (input, init) => {
    const wait = beforeFetch?.(init?.method ?? 'GET', decodeURIComponent(new URL(input instanceof Request ? input.url : input).pathname))
    if (wait !== undefined) await wait
    return inner(input, init)
  }
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = {
    record(line: AuditEntry): Promise<void> {
      if (failAudit) return Promise.reject(new Error('audit sink'))
      lines.push(line)
      return Promise.resolve()
    },
  }
  const withPerson = keyedMutex()
  const system = systemWriter({ masAdmin: admin, synapse, serverName: SERVER })
  const service = createNames({
    keys,
    withPerson,
    asSystem: (work) => failSession ? Promise.reject(new Error('session setup')) : system(work),
    synapse,
    admin,
    reader: synapseAdminReader({ url: 'http://synapse:8008', fetchFn }),
    audit,
    serverName: SERVER,
    custodyUsername: 'cofre',
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms)
      onSleep?.()
      return Promise.resolve()
    },
    log: (line) => logs.push(line),
  })
  people = createPeople({
    masAdmin: admin, synapse, audit, names: service, withPerson,
    randomId: () => 'newperson', serverName: SERVER, providerId: PROVIDER, custodyUsername: 'cofre',
    agents: {
      operatedBy: () => Promise.resolve([]), canOperate: () => Promise.resolve(false),
      transfer: () => Promise.resolve(), remove: () => Promise.resolve(),
    },
  })
  return service
}
let sleeps: number[]
let onSleep: (() => void) | undefined

async function serve(service: Names | undefined): Promise<void> {
  const unused = {} as never
  const deps: OrgDeps = {
    introspector,
    audit: { record: (line) => Promise.resolve(void lines.push(line)) },
    people: unused,
    agents: unused,
    admins: unused,
    profile: unused,
    groups: unused,
    ...(service !== undefined ? { names: service } : {}),
  }
  server = createOrgServer(deps)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    }, (res) => {
      let text = ''
      res.on('data', (c: Buffer) => (text += c.toString()))
      res.on('end', () => resolve({ status: res.statusCode!, body: text === '' ? {} : JSON.parse(text) as Record<string, unknown> }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

const reserve = (token: string, name: string, room?: string) =>
  call('POST', PATH, token, room === undefined ? { name } : { name, room })
const confirm = (token: string, ficha: unknown, room: string) => call('POST', `${PATH}/${String(ficha)}/confirm`, token, { room })
const release = (token: string, ficha: unknown) => call('DELETE', `${PATH}/${String(ficha)}`, token)

async function createChannel(token: string, name: string, room: string): Promise<void> {
  nameRoom(room, name, { [identities[token]!.username]: 100 })
  const r = await reserve(token, name)
  expect(r.status).toBe(201)
  expect((await confirm(token, r.body.ficha, room)).status).toBe(204)
}

beforeEach(() => {
  fake = seed()
  fake.rooms.set(ROOM, new Map([['@system:tayet.local', 'join']]))
  lines = []
  logs = []
  sleeps = []
  onSleep = undefined
  clock = Date.parse('2026-12-14T12:00:00Z')
  adminRooms = new Map()
  expiredTokens = new Set()
  failingRooms = new Set()
  readStepMs = 0
  adminTokens = []
  callerRooms = new Map()
  callerReads = []
  callerFails = undefined
  failSession = false
  failAudit = false
  beforeFetch = undefined
})

afterEach(async () => {
  if (server !== undefined) await new Promise((resolve) => server!.close(resolve))
  server = undefined
})

describe('normalizeName', () => {
  it.each(VECTORS)('%s', (_label, input, expected) => {
    expect(normalizeName(input)).toBe(expected)
    // The agent name lock uses the same rule.
    expect(agentsNormalizeName(input)).toBe(expected)
  })

  it('keys collide exactly when the names normalize alike, and names and holders never share a key', () => {
    expect(keys.nameKey('Time-de-Vendas')).toBe(keys.nameKey('time de  vendas'))
    expect(keys.nameKey('vendas')).not.toBe(keys.nameKey('venda'))
    expect(keys.nameKey('x')).not.toBe(keys.holderKey('x'))
    expect(keys.nameKey('x')).toMatch(/^[0-9a-f]{64}$/)
    expect(() => nameKeys('abc')).toThrow()
    expect(nameKeys('f'.repeat(64)).nameKey('x')).not.toBe(keys.nameKey('x'))
  })
})

describe('before the index loads', () => {
  it('the three routes answer 503 and the request is still authenticated first', async () => {
    names = build()
    await serve(names)
    expect(await reserve('tok-alice', 'Vendas')).toEqual({ status: 503, body: { reason: 'names_unavailable' } })
    expect((await confirm('tok-alice', 'a'.repeat(32), R1)).status).toBe(503)
    expect((await release('tok-alice', 'a'.repeat(32))).status).toBe(503)
    expect((await reserve('tok-nobody', 'Vendas')).status).toBe(401)
  })

  it('a server without the registry answers 503 too', async () => {
    await serve(undefined)
    expect((await reserve('tok-alice', 'Vendas')).status).toBe(503)
  })

  it('the load retries with a doubling backoff and reads the entries already in #all', async () => {
    fake.state.set(`${NAME}|${keys.nameKey('Vendas')}`, { class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
    fake.state.set(`${NAME}|${keys.nameKey('Livre')}`, {})
    const read = `GET /_matrix/client/v3/rooms/${ROOM}/state`
    fake.failing.add(read)
    names = build()
    onSleep = () => {
      expect(names.ready()).toBe(false)
      if (sleeps.length === 3) fake.failing.delete(read)
    }
    await names.start()
    expect(sleeps.slice(0, 3)).toEqual([1_000, 2_000, 4_000])
    expect(names.ready()).toBe(true)
    await serve(names)
    expect(await reserve('tok-alice', 'vendas')).toEqual({ status: 409, body: { reason: 'name_in_use' } })
    expect((await reserve('tok-alice', 'Livre')).status).toBe(201)
  })
})

describe('reservations', () => {
  beforeEach(async () => {
    names = build()
    await names.start()
    await serve(names)
  })

  it('reserves a free name and refuses its variants to another account without saying what holds it', async () => {
    const seeded = nameEntries().length
    const r = await reserve('tok-alice', 'Time de Vendas')
    expect(r.status).toBe(201)
    expect(r.body.ficha).toMatch(/^[0-9a-f]{32}$/)
    expect(Date.parse(String(r.body.expiresAt))).toBe(clock + 10 * 60_000)
    expect(await reserve('tok-bob', 'TIME-DE-VENDAS')).toEqual({ status: 409, body: { reason: 'name_in_use' } })
    // A reservation writes nothing.
    expect(nameEntries().length).toBe(seeded)
  })

  it('validates the name and the room', async () => {
    expect((await reserve('tok-alice', '   ')).body).toEqual({ reason: 'invalid_name' })
    expect((await reserve('tok-alice', '-́-')).body).toEqual({ reason: 'invalid_name' })
    expect((await reserve('tok-alice', 'x'.repeat(256))).body).toEqual({ reason: 'invalid_name' })
    expect((await reserve('tok-alice', 'Vendas', 'r1:tayet.local')).body).toEqual({ reason: 'invalid_room' })
    expect((await reserve('tok-alice', 'Vendas', '!r1')).body).toEqual({ reason: 'invalid_room' })
    expect((await call('POST', PATH, 'tok-alice', { name: 'Vendas', kind: 'channel' })).body).toEqual({ reason: 'bad_request' })
    const r = await reserve('tok-alice', 'Vendas')
    expect((await confirm('tok-alice', r.body.ficha, 'nope')).body).toEqual({ reason: 'invalid_room' })
  })

  it('refuses the service accounts', async () => {
    expect((await reserve('tok-system', 'Vendas')).status).toBe(403)
    expect((await reserve('tok-cofre', 'Vendas')).status).toBe(403)
  })

  it('holds at most five pending per account and keeps the original ficha on conflict', async () => {
    const first = await reserve('tok-alice', 'n1')
    expect(first.status).toBe(201)
    expect(await reserve('tok-alice', 'N1')).toEqual({ status: 409, body: { reason: 'name_in_use' } })
    const second = await reserve('tok-alice', 'n2')
    expect(second.status).toBe(201)
    for (const n of ['n3', 'n4', 'n5']) expect((await reserve('tok-alice', n)).status).toBe(201)
    expect(await reserve('tok-alice', 'n6')).toEqual({ status: 429, body: { reason: 'too_many_pending' } })
    expect((await reserve('tok-bob', 'n6')).status).toBe(201)
    expect((await release('tok-alice', second.body.ficha)).status).toBe(204)
    expect((await reserve('tok-alice', 'n6b')).status).toBe(201)
    nameRoom(R1, 'N1', { alice: 100 })
    expect((await confirm('tok-alice', first.body.ficha, R1)).status).toBe(204)
  })

  it('a reservation expires after ten minutes: the name is free and the ficha unknown', async () => {
    const r = await reserve('tok-alice', 'Vendas')
    clock += 10 * 60_000 - 1
    expect((await reserve('tok-bob', 'Vendas')).status).toBe(409)
    clock += 1
    expect((await confirm('tok-alice', r.body.ficha, R1)).status).toBe(404)
    expect((await reserve('tok-bob', 'Vendas')).status).toBe(201)
  })

  it("another account's ficha: 403 on confirm and release; release is idempotent", async () => {
    const r = await reserve('tok-alice', 'Vendas')
    expect((await confirm('tok-bob', r.body.ficha, R1)).status).toBe(403)
    expect((await release('tok-bob', r.body.ficha)).status).toBe(403)
    expect((await release('tok-alice', r.body.ficha)).status).toBe(204)
    expect((await release('tok-alice', r.body.ficha)).status).toBe(204)
    expect((await release('tok-alice', 'b'.repeat(32))).status).toBe(204)
    expect((await reserve('tok-bob', 'Vendas')).status).toBe(201)
  })
})

describe('same-account reservations', () => {
  const alice = identities['tok-alice']!
  const reserveForAlice = (name: string, room?: string) => names.reserve(alice, name, room)

  beforeEach(async () => {
    names = build()
    await names.start()
  })

  it('refuses a second reservation without a room and lets the first confirm', async () => {
    const first = await reserveForAlice('Vendas')
    expect(first.status).toBe(201)
    expect(await reserveForAlice('Vendas')).toEqual({ status: 409, body: { reason: 'name_in_use' } })
    expect(lines.at(-1)).toEqual({ sub: 'sub-alice', verb: 'names.reserve', outcome: 'conflict' })
    nameRoom(R1, 'Vendas', { alice: 100 })
    expect((await names.confirm(alice, String(first.body.ficha), R1, 'tok-alice')).status).toBe(204)
  })

  it('reuses the same room ficha and expiry even at the pending limit', async () => {
    const first = await reserveForAlice('Vendas', R1)
    expect(first.status).toBe(201)
    clock += 1_000
    expect(await reserveForAlice('Vendas', R1)).toEqual(first)
    expect(lines.at(-1)).toEqual({ sub: 'sub-alice', verb: 'names.reserve', outcome: 'unchanged' })
    for (const n of ['n2', 'n3', 'n4', 'n5']) expect((await reserveForAlice(n)).status).toBe(201)
    expect(await reserveForAlice('Vendas', R1)).toEqual(first)
    expect(await reserveForAlice('n6')).toEqual({ status: 429, body: { reason: 'too_many_pending' } })
  })

  it('refuses a second room for the same account and lets the first room confirm', async () => {
    const first = await reserveForAlice('Vendas', R1)
    expect(first.status).toBe(201)
    expect(await reserveForAlice('Vendas', R2)).toEqual({ status: 409, body: { reason: 'name_in_use' } })
    nameRoom(R1, 'Vendas', { alice: 100 })
    expect((await names.confirm(alice, String(first.body.ficha), R1, 'tok-alice')).status).toBe(204)
  })

  it('refuses to bind a live reservation without a room to an explicit room', async () => {
    expect((await reserveForAlice('Vendas')).status).toBe(201)
    expect(await reserveForAlice('Vendas', R1)).toEqual({ status: 409, body: { reason: 'name_in_use' } })
  })

  it('issues a fresh ficha to the same account after expiry', async () => {
    const first = await reserveForAlice('Vendas', R1)
    expect(first.status).toBe(201)
    clock += RESERVATION_TTL_MS
    const again = await reserveForAlice('Vendas', R1)
    expect(again.status).toBe(201)
    expect(again.body.ficha).toMatch(/^[0-9a-f]{32}$/)
    expect(again.body.ficha).not.toBe(first.body.ficha)
  })
})

describe('confirmation', () => {
  beforeEach(async () => {
    names = build()
    await names.start()
    await serve(names)
  })

  it('create: writes the firm entry with the room as holder, in one revoked system session', async () => {
    const before = fake.sessions.length
    await createChannel('tok-alice', 'Vendas', R1)
    expect(entry('vendas')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
    const writes = fake.sessions.slice(before)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.revoked).toBe(true)
    expect(writes[0]!.body.scope).toBe('urn:matrix:client:api:*')
    expect((await reserve('tok-bob', 'vendas')).status).toBe(409)
    // Audit lines carry no name, ficha or room.
    expect(JSON.stringify(lines)).not.toMatch(/vendas|r1:|[0-9a-f]{32}/i)
  })

  it('a room reserving a name it already holds gets the ficha and the confirmation writes nothing', async () => {
    await createChannel('tok-alice', 'Vendas', R1)
    expect((await reserve('tok-bob', 'vendas', R2)).status).toBe(409)
    nameRoom(R1, 'Vendas', { bob: 50 })
    const r = await reserve('tok-bob', 'VENDAS', R1)
    expect(r.status).toBe(201)
    const sessions = fake.sessions.length
    expect((await confirm('tok-bob', r.body.ficha, R1)).status).toBe(204)
    expect(fake.sessions.length).toBe(sessions)
  })

  it('rename: writes the new entry, then releases the old one', async () => {
    await createChannel('tok-alice', 'Vendas', R1)
    nameRoom(R1, 'Comercial')
    const r = await reserve('tok-alice', 'Comercial', R1)
    expect((await confirm('tok-alice', r.body.ficha, R1)).status).toBe(204)
    expect(entry('comercial')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
    expect(entry('vendas')).toEqual({})
    expect((await reserve('tok-bob', 'Vendas')).status).toBe(201)
  })

  it('a room different from the reservation is 400; a name taken meanwhile is 409', async () => {
    nameRoom(R1, 'Vendas', { alice: 100 })
    const r = await reserve('tok-alice', 'Vendas', R1)
    expect(await confirm('tok-alice', r.body.ficha, R2)).toEqual({ status: 400, body: { reason: 'invalid_room' } })
    expect((await confirm('tok-alice', r.body.ficha, R1)).status).toBe(204)
  })

  it('a failed release stays held and is redone at the next confirmation of the same room', async () => {
    await createChannel('tok-alice', 'Vendas', R1)
    const old = `PUT /_matrix/client/v3/rooms/${ROOM}/state/${NAME}/${keys.nameKey('vendas')}`
    fake.failing.add(old)
    nameRoom(R1, 'Comercial')
    const r = await reserve('tok-alice', 'Comercial', R1)
    expect((await confirm('tok-alice', r.body.ficha, R1)).status).toBe(204)
    expect(lines.find((l) => l.verb === 'names.confirm' && l.failed === 1)).toBeDefined()
    expect(entry('vendas')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
    expect((await reserve('tok-bob', 'Vendas')).status).toBe(409)
    fake.failing.delete(old)
    nameRoom(R1, 'Mercado')
    const next = await reserve('tok-alice', 'Mercado', R1)
    expect((await confirm('tok-alice', next.body.ficha, R1)).status).toBe(204)
    expect(entry('vendas')).toEqual({})
    expect(entry('comercial')).toEqual({})
    expect(entry('mercado')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
  })

  it('a failed write of the new entry is 502 and keeps the ficha', async () => {
    nameRoom(R1, 'Vendas', { alice: 100 })
    const r = await reserve('tok-alice', 'Vendas')
    const put = `PUT /_matrix/client/v3/rooms/${ROOM}/state/${NAME}/${keys.nameKey('vendas')}`
    fake.failing.add(put)
    expect(await confirm('tok-alice', r.body.ficha, R1)).toEqual({ status: 502, body: { reason: 'names_unavailable' } })
    fake.failing.delete(put)
    expect((await confirm('tok-alice', r.body.ficha, R1)).status).toBe(204)
  })
})

describe("confirmation reads the room with the caller's token", () => {
  beforeEach(async () => {
    names = build()
    await names.start()
    await serve(names)
    await createChannel('tok-alice', 'Vendas', R1)
  })

  // A refusal writes nothing as system and leaves the ficha good for a retry.
  async function refused(token: string, room: string, expected: { status: number; body: Record<string, unknown> }): Promise<unknown> {
    const r = await reserve(token, 'Livre')
    expect(r.status).toBe(201)
    const sessions = fake.sessions.length
    const state = JSON.stringify([...fake.state])
    expect(await confirm(token, r.body.ficha, room)).toEqual(expected)
    expect(fake.sessions.length).toBe(sessions)
    expect(JSON.stringify([...fake.state])).toBe(state)
    return r.body.ficha
  }

  it("a room the caller cannot read is 403, the other room's entry is intact and the ficha stays good", async () => {
    const ficha = await refused('tok-bob', R1, { status: 403, body: { reason: 'forbidden' } })
    expect(entry('vendas')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
    // A room that does not exist reads the same.
    expect(await confirm('tok-bob', ficha, '!nowhere:tayet.local')).toEqual({ status: 403, body: { reason: 'forbidden' } })
    nameRoom(R2, 'Livre', { bob: 100 })
    expect((await confirm('tok-bob', ficha, R2)).status).toBe(204)
    expect(entry('livre')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R2) })
  })

  it('a room with no name set is 403', async () => {
    callerRooms.set(R2, { members: new Map([[`@bob:${SERVER}`, 100]]) })
    await refused('tok-bob', R2, { status: 403, body: { reason: 'forbidden' } })
  })

  it("a room whose name is not the reserved one is 400 room_name_mismatch, and the ficha stays good", async () => {
    nameRoom(R2, 'Outro', { bob: 100 })
    const ficha = await refused('tok-bob', R2, { status: 400, body: { reason: 'room_name_mismatch' } })
    nameRoom(R2, 'LIVRE')
    expect((await confirm('tok-bob', ficha, R2)).status).toBe(204)
  })

  it("a member below the level that sets the name is 403, also in the name's own room", async () => {
    nameRoom(R1, 'Livre', { bob: 0 })
    await refused('tok-bob', R1, { status: 403, body: { reason: 'forbidden' } })
    expect(entry('vendas')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R1) })
  })

  it('levels follow the power levels event: users, then users_default; events, then state_default', async () => {
    nameRoom(R2, 'Livre', { bob: 0 })
    const room = callerRooms.get(R2)!
    // users wins over users_default.
    room.levels = { users: { [`@bob:${SERVER}`]: 5 }, users_default: 10, events: { 'm.room.name': 10 } }
    const ficha = await refused('tok-bob', R2, { status: 403, body: { reason: 'forbidden' } })
    // users_default when the caller is not listed; state_default when the event type is not.
    room.levels = { users_default: 10, state_default: 10 }
    expect((await confirm('tok-bob', ficha, R2)).status).toBe(204)
  })

  it('without a power levels event the caller is refused (403)', async () => {
    nameRoom(R2, 'Livre', { bob: 100 })
    callerRooms.get(R2)!.levels = null
    await refused('tok-bob', R2, { status: 403, body: { reason: 'forbidden' } })
  })

  it('a read that times out or answers 5xx is 502 and keeps the ficha', async () => {
    nameRoom(R2, 'Livre', { bob: 100 })
    callerFails = 'timeout'
    const ficha = await refused('tok-bob', R2, { status: 502, body: { reason: 'names_unavailable' } })
    callerFails = 500
    expect(await confirm('tok-bob', ficha, R2)).toEqual({ status: 502, body: { reason: 'names_unavailable' } })
    callerFails = undefined
    expect((await confirm('tok-bob', ficha, R2)).status).toBe(204)
  })

  it("the happy path reads the room's name and power levels, then writes", async () => {
    nameRoom(R2, 'Livre', { bob: 50 })
    const r = await reserve('tok-bob', 'livre')
    callerReads = []
    expect((await confirm('tok-bob', r.body.ficha, R2)).status).toBe(204)
    expect(callerReads).toEqual(['m.room.name', 'm.room.power_levels'])
    expect(entry('livre')).toEqual({ class: 'unique', kind: 'channel', holder: keys.holderKey(R2) })
    expect(JSON.stringify(lines)).not.toMatch(/livre|r2:|tok-|[0-9a-f]{32}/i)
  })

  it('an unknown or foreign ficha is answered before any read', async () => {
    const r = await reserve('tok-alice', 'Livre')
    callerReads = []
    expect((await confirm('tok-bob', r.body.ficha, R1)).status).toBe(403)
    expect((await confirm('tok-bob', 'f'.repeat(32), R1)).status).toBe(404)
    expect(callerReads).toEqual([])
  })
})

describe('seed', () => {
  const marker = (kind: string) => ({ type: 'io.tayet.conversation', state_key: '', content: { kind } })
  const named = (name: string) => ({ type: 'm.room.name', state_key: '', content: { name } })

  function populate(): void {
    adminRooms.set('!c1:tayet.local', { type: null, state: [named('Vendas')] })
    adminRooms.set('!c2:tayet.local', { type: null, state: [named('VENDAS'), { type: 'm.room.create', state_key: '', content: {} }] })
    adminRooms.set('!arch:tayet.local', { type: null, state: [named('Arquivo'), marker('channel')] })
    adminRooms.set('!space:tayet.local', { type: 'm.space', state: [named('Espaco')] })
    adminRooms.set('!dm:tayet.local', { type: null, state: [named('Conversa'), marker('direct')] })
    adminRooms.set('!grp:tayet.local', { type: null, state: [named('Grupo'), marker('group')] })
    adminRooms.set('!blank:tayet.local', { type: null, state: [named(' - ')] })
    fake.state.set(`${ME}|bot1:tayet.local`, { kind: 'agent', name: 'Ana' })
    fake.state.set(`${ME}|gone:tayet.local`, { removed: true, kind: 'agent' })
    fake.state.set(`${ME}|ana:tayet.local`, { kind: 'member', name: 'ana' })
    fake.state.set(`${ME}|guest:tayet.local`, { kind: 'guest', name: 'Visitante' })
    fake.state.set(`${ME}|ex:tayet.local`, { removed: true, kind: 'member', name: 'Antigo' })
    fake.state.set('io.tayet.group|g1', { name: 'Backend', handle: 'backend' })
    fake.state.set('m.room.member|@ana:tayet.local', { membership: 'join', displayname: 'Ana B' })
    fake.state.set('m.room.member|@bob:tayet.local', { membership: 'join', displayname: 'Ana B' })
    fake.state.set('m.room.member|@system:tayet.local', { membership: 'join', displayname: 'Sistema' })
    fake.state.set('m.room.member|@cofre:tayet.local', { membership: 'join', displayname: 'Cofre' })
    fake.state.set('m.room.member|@bot1:tayet.local', { membership: 'join', displayname: 'Robo' })
    fake.state.set('m.room.member|@guest:tayet.local', { membership: 'join', displayname: 'Convidado' })
    fake.state.set('m.room.member|@ex:tayet.local', { membership: 'join', displayname: 'Apelido antigo' })
    fake.state.set('m.room.member|@left:tayet.local', { membership: 'leave', displayname: 'Saiu' })
  }

  it('writes what is missing, counts the duplicates without writing them, and logs only numbers', async () => {
    populate()
    names = build()
    await names.start()
    const holder = (id: string) => keys.holderKey(id)
    expect(entry('all')).toEqual({ class: 'unique', kind: 'channel', holder: holder(ROOM) })
    expect(entry('vendas')).toEqual({ class: 'unique', kind: 'channel', holder: holder('!c1:tayet.local') })
    expect(entry('arquivo')?.kind).toBe('channel')
    expect(entry('backend')).toEqual({ class: 'unique', kind: 'group', holder: holder('g1') })
    expect(entry('ana')).toEqual({ class: 'unique', kind: 'agent', holder: holder('@bot1:tayet.local') })
    expect(entry('ana b')).toEqual({ class: 'people', holders: [holder('@ana:tayet.local'), holder('@bob:tayet.local')] })
    for (const absent of ['espaco', 'conversa', 'grupo', 'visitante', 'antigo', 'apelido antigo', 'sistema', 'cofre', 'robo', 'convidado', 'saiu']) {
      expect(entry(absent)).toBeUndefined()
    }
    const report = lines.find((l) => l.verb === 'names.seed')
    expect(report?.seed).toEqual({ rooms: 8, written: 7, failed: 0, duplicates: { 'channel-channel': 1, 'agent-person': 1 }, sessions: 1 })
    const text = JSON.stringify([lines, logs])
    for (const leak of ['Vendas', 'vendas', 'Ana', '!c1', '@bob', keys.nameKey('vendas'), keys.holderKey(ROOM), 'mpt']) {
      expect(text).not.toContain(leak)
    }
    // The admin session: the admin scope, its own name, revoked at the end.
    expect(seedSessions()).toHaveLength(1)
    expect(seedSessions()[0]!.body.scope).toBe('urn:matrix:client:api:* urn:synapse:admin:*')
    expect(seedSessions()[0]!.body.expires_in).toBe(60)
    expect(seedSessions().every((s) => s.revoked)).toBe(true)
    // Idempotent: a second boot writes nothing.
    const writes = nameEntries().length
    expect((await names.seed())?.written).toBe(0)
    expect(nameEntries().length).toBe(writes)
  })

  it('a name the seed finds is then refused to new reservations', async () => {
    populate()
    names = build()
    await names.start()
    await serve(names)
    expect((await reserve('tok-alice', 'Back-End')).status).toBe(201)
    expect((await reserve('tok-alice', 'BACKEND')).status).toBe(409)
    expect((await reserve('tok-alice', 'ana b')).status).toBe(409)
  })

  it('renews the admin session before it expires and when Synapse refuses it; every one is revoked', async () => {
    populate()
    readStepMs = 20_000
    names = build()
    await names.start()
    const report = lines.find((l) => l.verb === 'names.seed')?.seed
    expect(report?.written).toBe(7)
    expect(report!.sessions).toBeGreaterThan(1)
    expect(new Set(adminTokens).size).toBe(report!.sessions)
    expect(seedSessions().every((s) => s.revoked)).toBe(true)
  })

  it('renews on a 401', async () => {
    populate()
    names = build()
    const first = `mpt${fake.sessions.length + 1}` // the load's write session comes first
    expiredTokens.add(first)
    await names.start()
    expect(lines.find((l) => l.verb === 'names.seed')?.seed?.sessions).toBe(2)
    expect(seedSessions().every((s) => s.revoked)).toBe(true)
  })

  it('past ten sessions the seed writes nothing at all and every session is revoked', async () => {
    populate()
    for (let i = 0; i < 40; i++) adminRooms.set(`!x${i}:tayet.local`, { type: null, state: [named(`Sala ${i}`)] })
    readStepMs = 50_000
    names = build()
    onSleep = () => {
      expect(nameEntries()).toEqual([])
      expect(seedSessions()).toHaveLength(10)
      expect(seedSessions().every((s) => s.revoked)).toBe(true)
      readStepMs = 0
    }
    await names.start()
    expect(sleeps).toEqual([1_000])
    expect(lines.find((l) => l.verb === 'names.seed')).toMatchObject({ outcome: 'error' })
    expect(names.ready()).toBe(true)
    expect(entry('vendas')).toBeDefined()
  })

  it('a failed read writes nothing and still revokes the session', async () => {
    populate()
    failingRooms.add('!arch:tayet.local')
    names = build()
    onSleep = () => {
      expect(nameEntries()).toEqual([])
      expect(seedSessions().length).toBeGreaterThan(0)
      expect(seedSessions().every((s) => s.revoked)).toBe(true)
      failingRooms.clear()
    }
    await names.start()
    expect(sleeps).toEqual([1_000])
    expect(lines.find((l) => l.verb === 'names.seed')?.outcome).toBe('error')
    expect(entry('arquivo')).toBeDefined()
  })

  it('a failed write is counted and the rest is written', async () => {
    populate()
    fake.failing.add(`PUT /_matrix/client/v3/rooms/${ROOM}/state/${NAME}/${keys.nameKey('backend')}`)
    names = build()
    onSleep = () => {
      expect(entry('backend')).toBeUndefined()
      fake.failing.clear()
    }
    await names.start()
    expect(sleeps).toEqual([1_000])
    expect(lines.find((l) => l.verb === 'names.seed')?.seed).toMatchObject({ written: 6, failed: 1 })
    expect(entry('backend')).toBeDefined()
  })

  it('a seed retry preserves the order of candidates for a key whose write failed', async () => {
    populate()
    const path = `/_matrix/client/v3/rooms/${ROOM}/state/${NAME}/${keys.nameKey('ana')}`
    const failedWrite = `PUT ${path}`
    let heldAfterFailure: Record<string, unknown> | undefined
    let attempts = 0
    fake.failing.add(failedWrite)
    beforeFetch = (method, url) => {
      if (method === 'PUT' && url === path && ++attempts === 2) fake.failing.delete(failedWrite)
      return undefined
    }
    names = build()
    onSleep = () => {
      heldAfterFailure = entry('ana')
      fake.failing.delete(failedWrite)
    }
    await names.start()
    expect(heldAfterFailure).toBeUndefined()
    expect(sleeps).toEqual([1_000])
    expect(entry('ana')).toEqual({ class: 'unique', kind: 'agent', holder: keys.holderKey('@bot1:tayet.local') })
    expect(lines.filter((line) => line.verb === 'names.seed').at(-1)?.seed?.duplicates).toMatchObject({ 'agent-person': 1 })
  })
})

function barrier(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('firm claims', () => {
  const alice = identities['tok-alice']!
  const bob = identities['tok-bob']!
  const holder = `@alice:${SERVER}`
  const other = `@bob:${SERVER}`
  const put = (name: string) => `PUT /_matrix/client/v3/rooms/${ROOM}/state/${NAME}/${keys.nameKey(name)}`

  it('waits for the seed while channel reservations can already use the index', async () => {
    fake.state.set(`${ME}|alice:${SERVER}`, { kind: 'member', name: 'Alice Full' })
    names = build()
    expect(await names.claimUnique('group', 'Free', 'group')).toBe('unavailable')
    expect(await names.joinPeople('Free', holder)).toBe('unavailable')
    await names.leavePeople(holder, [])
    expect(lines.at(-1)).toMatchObject({ outcome: 'error', failed: 1 })
    failingRooms.add(ROOM)
    const pause = barrier()
    const retry = barrier()
    onSleep = () => {
      retry.resolve()
      // Hold the next read open until the assertions below finish.
      beforeFetch = (_, path) => path.startsWith('/_synapse/admin/v1/') ? pause.promise : undefined
    }
    const start = names.start()
    await retry.promise
    try {
      expect(names.ready()).toBe(true)
      expect((await names.reserve(alice, 'Channel', undefined)).status).toBe(201)
      expect(await names.claimUnique('group', 'Free', 'group')).toBe('unavailable')
      expect(await names.joinPeople('Free', holder)).toBe('unavailable')
      expect(await names.nickname(alice, 'Nick')).toEqual({ status: 503, body: { reason: 'names_unavailable' } })
    } finally {
      failingRooms.clear()
      pause.resolve()
    }
    await start
    expect((await names.nickname(alice, 'Nick')).status).toBe(204)
    expect(await names.claimUnique('group', 'Free', 'group')).toBe('claimed')
  })

  it('normalizes unique claims, preserves the held entry, and treats people and live fichas as taken', async () => {
    names = build()
    await names.start()
    expect(await names.claimUnique('agent', 'São Paulo', holder)).toBe('claimed')
    expect(entry('sao-paulo')).toEqual({ class: 'unique', kind: 'agent', holder: keys.holderKey(holder) })
    const before = fake.sessions.length
    expect(await names.claimUnique('agent', 'SAO-PAULO', holder)).toBe('held')
    expect(await names.claimUnique('group', 'sao paulo', 'group')).toBe('in_use')
    expect(await names.joinPeople('sao paulo', other)).toBe('in_use')
    expect(fake.sessions).toHaveLength(before)
    expect(await names.joinPeople('Ana', holder)).toBe('joined')
    expect(await names.claimUnique('agent', 'ANA', other)).toBe('in_use')
    const afterJoin = fake.sessions.length
    expect(await names.joinPeople('Ana', holder)).toBe('held')
    expect(fake.sessions).toHaveLength(afterJoin)
    expect(await names.joinPeople('Ana', other)).toBe('joined')
    expect(entry('Ana')).toEqual({ class: 'people', holders: [keys.holderKey(holder), keys.holderKey(other)] })
    expect((await names.reserve(bob, 'Pendente', undefined)).status).toBe(201)
    expect(await names.claimUnique('agent', 'Pendente', other)).toBe('in_use')
    expect(await names.joinPeople('Pendente', holder)).toBe('in_use')
    clock += RESERVATION_TTL_MS
    expect(await names.joinPeople('Pendente', holder)).toBe('joined')
  })

  it('leaves the index unchanged after failed firm writes and allows a later claim', async () => {
    names = build()
    await names.start()
    fake.failing.add(put('Free'))
    await expect(names.claimUnique('agent', 'Free', holder)).rejects.toThrow()
    await expect(names.joinPeople('Free', other)).rejects.toThrow()
    expect(entry('Free')).toBeUndefined()
    fake.failing.clear()
    expect(await names.claimUnique('agent', 'Free', holder)).toBe('claimed')
  })

  it('keeps failed releases indexed, retries releaseOthers, and ignores another holder', async () => {
    names = build()
    await names.start()
    await names.claimUnique('agent', 'Old', holder)
    await names.claimUnique('agent', 'New', holder)
    await names.releaseName('New', other)
    fake.failing.add(put('Old'))
    await names.releaseName('Old', holder)
    await names.releaseOthers(holder, 'New')
    expect(lines.slice(-2)).toEqual([
      { verb: 'names.release', outcome: 'error', failed: 1 },
      { verb: 'names.release', outcome: 'error', failed: 1 },
    ])
    expect(await names.joinPeople('Old', other)).toBe('in_use')
    fake.failing.clear()
    await names.releaseOthers(holder, 'New')
    expect(entry('Old')).toEqual({})
    expect(entry('New')).toMatchObject({ holder: keys.holderKey(holder) })
  })

  it('leaves only the requested people entries and preserves other holders', async () => {
    names = build()
    await names.start()
    for (const name of ['Full', 'Old', 'Shared']) await names.joinPeople(name, holder)
    await names.joinPeople('Shared', other)
    fake.failing.add(put('Old'))
    await names.leavePeople(holder, ['Full'])
    expect(entry('Full')).toEqual({ class: 'people', holders: [keys.holderKey(holder)] })
    expect(entry('Shared')).toEqual({ class: 'people', holders: [keys.holderKey(other)] })
    expect(entry('Old')).toEqual({ class: 'people', holders: [keys.holderKey(holder)] })
    expect(lines.at(-1)).toEqual({ verb: 'names.release', outcome: 'error', failed: 1 })
    fake.failing.clear()
    await names.leavePeople(holder, ['Full'])
    expect(entry('Old')).toEqual({})
  })

  it('cleanup resolves even when session setup and the audit sink fail', async () => {
    names = build()
    await names.start()
    await names.claimUnique('agent', 'Old', holder)
    await names.joinPeople('Person', holder)
    failSession = true
    failAudit = true
    await names.releaseName('Old', holder)
    await names.releaseOthers(holder, 'New')
    await names.leavePeople(holder, [])
    failSession = false
    failAudit = false
    expect(await names.joinPeople('Old', other)).toBe('in_use')
    expect(await names.claimUnique('agent', 'Person', other)).toBe('in_use')
    expect(await names.joinPeople('Next', other)).toBe('joined')
  })

  it('limits concurrent nickname changes for one holder and releases the old nicknames after the interval', async () => {
    fake.state.set(`${ME}|alice:${SERVER}`, { kind: 'member', name: 'Alice Full' })
    names = build()
    await names.start()
    const writes: string[] = []
    beforeFetch = (method, path) => {
      if (method === 'PUT' && path.includes(`/state/${NAME}/`)) writes.push(`${method} ${path}`)
      return undefined
    }
    const [first, second] = await Promise.all([names.nickname(alice, 'First'), names.nickname(alice, 'Second')])
    expect(first.status).toBe(204)
    expect(second).toEqual({
      status: 429, body: { reason: 'nickname_too_soon' }, headers: { 'Retry-After': '60' },
    })
    expect(lines.at(-1)).toEqual({ sub: alice.sub, verb: 'names.nickname', outcome: 'rate_limited' })
    expect(writes).toEqual([put('First')])
    expect(entry('First')).toEqual({ class: 'people', holders: [keys.holderKey(holder)] })
    expect(entry('Second')).toBeUndefined()

    clock += 58_001
    expect(await names.nickname(alice, 'Second')).toEqual({
      status: 429, body: { reason: 'nickname_too_soon' }, headers: { 'Retry-After': '2' },
    })
    expect(writes).toHaveLength(1)

    clock += 1_999
    expect((await names.nickname(alice, 'Second')).status).toBe(204)
    expect(entry('First')).toEqual({})
    expect(entry('Second')).toEqual({ class: 'people', holders: [keys.holderKey(holder)] })
    clock += 60_000
    expect((await names.nickname(alice, '')).status).toBe(204)
    expect(entry('Second')).toEqual({})
    expect(entry('Alice Full')).toEqual({ class: 'people', holders: [keys.holderKey(holder)] })
    expect((await names.nickname(alice, 'Third')).status).toBe(429)
  })

  it('lets another account change its nickname while the first account is limited', async () => {
    fake.state.set(`${ME}|alice:${SERVER}`, { kind: 'member', name: 'Alice Full' })
    fake.state.set(`${ME}|bob:${SERVER}`, { kind: 'member', name: 'Bob Full' })
    names = build()
    await names.start()
    expect((await names.nickname(alice, 'Alice Nick')).status).toBe(204)
    expect((await names.nickname(alice, 'Second Alice Nick')).status).toBe(429)
    expect((await names.nickname(bob, 'Bob Nick')).status).toBe(204)
    expect(entry('Bob Nick')).toEqual({ class: 'people', holders: [keys.holderKey(other)] })
  })

  it('lets a member retry immediately after a conflict or a failed acquisition write', async () => {
    fake.state.set(`${ME}|alice:${SERVER}`, { kind: 'member', name: 'Alice Full' })
    names = build()
    await names.start()
    expect(await names.claimUnique('agent', 'Taken', 'agent')).toBe('claimed')
    expect(await names.nickname(alice, 'Taken')).toEqual({ status: 409, body: { reason: 'name_in_use' } })
    fake.failing.add(put('Failed'))
    await expect(names.nickname(alice, 'Failed')).rejects.toThrow()
    expect(entry('Failed')).toBeUndefined()
    expect((await names.nickname(alice, 'Free')).status).toBe(204)
  })

  it('lets a member retry immediately when the success audit fails', async () => {
    fake.state.set(`${ME}|alice:${SERVER}`, { kind: 'member', name: 'Alice Full' })
    names = build()
    await names.start()
    failAudit = true
    await expect(names.nickname(alice, 'First')).rejects.toThrow('audit sink')
    expect(entry('First')).toEqual({ class: 'people', holders: [keys.holderKey(holder)] })
    failAudit = false
    expect((await names.nickname(alice, 'Second')).status).toBe(204)
    expect(entry('First')).toEqual({})
  })

  it.each([
    [{ kind: 'guest' }, 204],
    [{ removed: true, kind: 'member' }, 403],
  ])('keeps nickname requests for %j outside the cooldown', async (record, status) => {
    const key = `${ME}|alice:${SERVER}`
    const member = { kind: 'member', name: 'Alice Full' }
    fake.state.set(key, record)
    names = build()
    await names.start()
    expect((await names.nickname(alice, 'Ignored')).status).toBe(status)
    expect(entry('Ignored')).toBeUndefined()
    fake.state.set(key, member)
    expect((await names.nickname(alice, 'Nick')).status).toBe(204)
    fake.state.set(key, record)
    expect((await names.nickname(alice, 'Ignored')).status).toBe(status)
    expect(entry('Ignored')).toBeUndefined()
  })

  it('a nickname queued behind removal reads the tombstone and cannot recreate a claim', async () => {
    fake.state.set(`${ME}|bob:${SERVER}`, { kind: 'member', name: 'Bob Full' })
    names = build()
    await names.start()
    const reached = barrier()
    const resume = barrier()
    beforeFetch = (method, path) => {
      if (method !== 'PUT' || !path.endsWith(`/${ME}/bob:${SERVER}`)) return
      reached.resolve()
      return resume.promise
    }
    const removal = people.removePerson(other, alice)
    await reached.promise
    const nickname = names.nickname(bob, 'Nick')
    // A different holder can take a name while the member write is paused.
    expect(await names.claimUnique('agent', 'Elsewhere', '@agent')).toBe('claimed')
    resume.resolve()
    expect((await removal).status).toBe(200)
    expect((await nickname).status).toBe(403)
    expect(entry('Nick')).toBeUndefined()
    expect(entry('Bob Full')).toEqual({})
  })

  it('a nickname queued behind a reinvite keeps the new full name', async () => {
    fake.state.set(`${ME}|bob:${SERVER}`, { kind: 'member', removed: true })
    fake.emails.push({ user_id: 'U-bob', email: 'bob@example.test' })
    names = build()
    await names.start()
    const reached = barrier()
    const resume = barrier()
    beforeFetch = (method, path) => {
      if (method !== 'PUT' || !path.endsWith(`/${ME}/bob:${SERVER}`)) return
      reached.resolve()
      return resume.promise
    }
    const reinvite = people.invitePerson({ name: 'Bob Full', kind: 'member', email: 'bob@example.test' }, alice)
    await reached.promise
    const nickname = names.nickname(bob, 'New Nick')
    resume.resolve()
    expect((await reinvite).status).toBe(201)
    expect((await nickname).status).toBe(204)
    for (const name of ['Bob Full', 'New Nick']) {
      expect(entry(name)).toEqual({ class: 'people', holders: [keys.holderKey(other)] })
    }
  })

  it('a removal after the seed snapshot does not let the seed restore the deleted name', async () => {
    fake.state.set(`${ME}|bob:${SERVER}`, { kind: 'member', name: 'Bob Full' })
    const reached = barrier()
    const resume = barrier()
    adminRooms.set(R1, { type: null, state: [{ type: 'm.room.name', state_key: '', content: { name: 'Channel' } }] })
    beforeFetch = (method, path) => {
      if (method !== 'GET' || path !== `/_synapse/admin/v1/rooms/${R1}/state`) return
      reached.resolve()
      return resume.promise
    }
    // Simulate a fresh boot. The empty index has loaded and the admin read of #all can finish while
    // another room's read is paused, so the seed can already have captured Bob's live record.
    names = build()
    const start = names.start()
    await reached.promise
    expect((await people.removePerson(other, alice)).status).toBe(200)
    resume.resolve()
    await start
    expect(entry('Bob Full')).toBeUndefined()
  })
})
