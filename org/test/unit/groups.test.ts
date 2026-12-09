import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGroups } from '../../src/groups.ts'
import { createOrgServer } from '../../src/server.ts'
import { masAdmin } from '../../src/mas-admin.ts'
import { homeserver } from '../../src/synapse.ts'
import { createPeople, randomLocalpart, systemWriter } from '../../src/people.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { createProfile } from '../../src/profile.ts'
import { tmpdir } from 'node:os'
import type { AuditEntry } from '../../src/audit.ts'
import { fakeFetch, fakeIntrospector, ME, PROVIDER, ROOM, SERVER, seed } from '../support/fake-org.ts'

const EVENT = 'io.tayet.group'
const BOB = '@bob:tayet.local'
const DRAFT = { name: 'Backend', handle: 'backend', description: 'Private description', members: [BOB] }
const ROOT = '/v1/org/groups'
const stateKey = (id: string): string => `${EVENT}|${id}`
const groupKeys = (): string[] => [...fake.state.keys()].filter((key) => key.startsWith(`${EVENT}|`))

let fake: ReturnType<typeof seed>
let lines: AuditEntry[]
let server: Server | undefined
let base: string

function recordMember(id: string, membership = 'join', content: Record<string, unknown> = { kind: 'member' }): void {
  fake.state.set(`${ME}|${id.slice(1)}`, content)
  fake.rooms.get(ROOM)!.set(id, membership)
}

beforeEach(async () => {
  fake = seed()
  fake.rooms.set(ROOM, new Map([['@system:tayet.local', 'join']]))
  recordMember(BOB)
  lines = []
  const fetchFn = fakeFetch(fake)
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = {
    record(entry: AuditEntry): Promise<void> {
      lines.push(entry)
      return Promise.resolve()
    },
  }
  const deps = { masAdmin: admin, synapse, serverName: SERVER }
  const asSystem = systemWriter(deps)
  let lastId = 0
  const groups = createGroups({ ...deps, asSystem, audit, randomId: () => `group-${++lastId}` })
  const exits = exitWorker({ dir: tmpdir(), masAdmin: admin, synapse })
  const agents = createAgents({ ...deps, asSystem, audit, exits, randomId: randomLocalpart })
  const srv = createOrgServer({
    groups,
    audit,
    introspector: fakeIntrospector(fake),
    people: createPeople({ ...deps, asSystem, audit, randomId: randomLocalpart, providerId: PROVIDER, custodyUsername: 'cofre', agents: agents.cascade }),
    agents,
    admins: createAdmins({ ...deps, audit, custodyUsername: 'cofre' }),
    profile: createProfile({ ...deps, asSystem, audit, storeDir: tmpdir() }),
  })
  server = srv
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
})

afterEach(async () => {
  const srv = server
  server = undefined
  if (srv !== undefined) await new Promise((resolve) => srv.close(resolve))
})

const write = (method: string, suffix: string, body: unknown, token = 'tok-alice', type = 'application/json'): Promise<Response> =>
  fetch(`${base}${ROOT}${suffix}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': type },
    body: JSON.stringify(body),
  })
const create = (draft: unknown = DRAFT, token?: string): Promise<Response> => write('POST', '', draft, token)
const active = (value: boolean, id = 'group-1'): Promise<Response> => write('PUT', `/${id}/active`, { active: value })

async function check(res: Response, status: number, body: unknown): Promise<void> {
  expect(res.status).toBe(status)
  expect(await res.json()).toEqual(body)
}

describe('organization mention group writes', () => {
  it('creates as system and audits only the verb, actor and id', async () => {
    await check(await create(), 200, { id: 'group-1' })
    expect(fake.state.get(stateKey('group-1'))).toEqual({ ...DRAFT, active: true })
    expect(fake.sessions[0]?.body.actor_user_id).toBe('U-sys')
    expect(lines).toEqual([{ sub: 'sub-alice', actor: 'alice', verb: 'org.groups.create', group: 'group-1', outcome: 'created' }])
  })

  it('refuses non-admins on all three routes before any system session', async () => {
    await check(await create(DRAFT, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await write('PUT', '/group-1', DRAFT, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await write('PUT', '/group-1/active', { active: false }, 'tok-bob'), 403, { error: 'forbidden' })
    expect(groupKeys()).toEqual([])
    expect(fake.sessions).toEqual([])
    expect(lines.map((line) => line.outcome)).toEqual(['forbidden', 'forbidden', 'forbidden'])
  })

  it.each([
    [{ name: '', handle: '!' }, 'name'],
    [{ name: '😀'.repeat(41) }, 'name'],
    [{ handle: 'Backend', description: '😀'.repeat(121) }, 'handle'],
    [{ description: '😀'.repeat(121), members: [] }, 'description'],
    [{ members: [] }, 'members'],
  ])('refuses %j by %s before entering the system session', async (draft, reason) => {
    await check(await create({ ...DRAFT, ...draft }), 400, { reason })
    expect(lines.at(-1)).toMatchObject({ verb: 'org.groups.create', outcome: 'error', reason })
    expect(fake.sessions).toEqual([])
  })

  it('requires the exact JSON shapes and media type', async () => {
    const bodies = [null, { ...DRAFT, active: true }, { ...DRAFT, description: undefined }, { ...DRAFT, members: [2] }, { ...DRAFT, handle: 1 }]
    for (const body of bodies) await check(await create(body), 400, { error: 'bad_request' })
    await check(await write('POST', '', DRAFT, 'tok-alice', 'text/plain'), 400, { error: 'bad_request' })
    for (const body of [{ active: 1 }, { active: false, name: 'x' }, {}]) {
      await check(await write('PUT', '/group-1/active', body), 400, { error: 'bad_request' })
    }
    expect(lines).toHaveLength(9)
    expect(lines.every((line) => line.outcome === 'error')).toBe(true)
    expect(fake.sessions).toEqual([])
  })

  it('trims name and description, drops a blank description and deduplicates members', async () => {
    await check(await create({ ...DRAFT, name: '  Backend  ', description: '  ', members: [BOB, BOB] }), 200, { id: 'group-1' })
    expect(fake.state.get(stateKey('group-1'))).toEqual({ ...DRAFT, description: null, active: true })
    await check(await write('PUT', '/group-1', { ...DRAFT, description: '  Description  ' }), 200, { id: 'group-1' })
    expect(fake.state.get(stateKey('group-1'))).toEqual({ ...DRAFT, description: 'Description', active: true })
  })

  it('reserves handles through deactivation, allows updating the owner, and ignores malformed state', async () => {
    fake.state.set(stateKey('malformed'), { ...DRAFT, active: true, extra: 1 })
    await check(await create(), 200, { id: 'group-1' })
    await check(await create(), 409, { reason: 'handle_taken' })
    await check(await active(false), 200, { id: 'group-1' })
    await check(await create(), 409, { reason: 'handle_taken' })
    expect(lines.at(-1)).toMatchObject({ outcome: 'conflict', reason: 'handle_taken' })
    await check(await write('PUT', '/group-1', { ...DRAFT, name: 'New name' }), 200, { id: 'group-1' })
    expect(fake.state.get(stateKey('group-1'))).toEqual({ ...DRAFT, name: 'New name', active: false })
    await check(await write('PUT', '/malformed', DRAFT), 404, { error: 'not_found' })
  })

  it.each([
    ['@guest:tayet.local', 'join', { kind: 'guest' }],
    ['@pending:tayet.local', 'invite', { kind: 'member' }],
    ['@agent-record:tayet.local', 'join', { kind: 'agent' }],
    ['@a-abcdefgh2345:tayet.local', 'join', { kind: 'member' }],
    ['@foreign:other.test', 'join', { kind: 'member' }],
    ['@removed:tayet.local', 'join', { kind: 'member', removed: true }],
    ['@unknown:tayet.local', 'leave', undefined],
  ])('refuses ineligible member %s', async (userId, membership, record) => {
    if (record !== undefined) recordMember(userId, membership, record)
    await check(await create({ ...DRAFT, members: [BOB, userId] }), 409, { reason: 'not_member', userId })
    expect(lines.at(-1)).toMatchObject({ outcome: 'conflict', reason: 'not_member' })
    expect(groupKeys()).toEqual([])
  })

  it('checks draft shape before uniqueness and uniqueness before member eligibility', async () => {
    await check(await create(), 200, { id: 'group-1' })
    await check(await create({ ...DRAFT, description: 'x'.repeat(121) }), 400, { reason: 'description' })
    await check(await create({ ...DRAFT, members: ['@unknown:tayet.local'] }), 409, { reason: 'handle_taken' })
    await check(await create({ ...DRAFT, name: '' }, 'tok-bob'), 403, { error: 'forbidden' })
  })

  it('keeps 403 and validation ahead of Synapse failure and audits a failed upstream write', async () => {
    fake.failing.add(`GET /_matrix/client/v3/directory/room/#all:${SERVER}`)
    await check(await create(DRAFT, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await create({ ...DRAFT, name: '' }), 400, { reason: 'name' })
    await check(await create(), 502, { error: 'admin_unavailable' })
    expect(lines.at(-1)).toMatchObject({ verb: 'org.groups.create', actor: 'alice', outcome: 'error' })
    expect(groupKeys()).toEqual([])
  })

  it('accepts 60,000 bytes in the inactive form and refuses one more on create and edit', async () => {
    const prefix = '@large'
    const domain = ':tayet.local'
    const bytes = Buffer.byteLength(JSON.stringify({ ...DRAFT, members: [prefix + domain], active: false }))
    const member = prefix + 'x'.repeat(60_000 - bytes) + domain
    const over = `${member.slice(0, -domain.length)}x${domain}`
    recordMember(member)
    recordMember(over)
    await check(await create({ ...DRAFT, members: [member] }), 200, { id: 'group-1' })
    await check(await active(false), 200, { id: 'group-1' })
    expect(Buffer.byteLength(JSON.stringify(fake.state.get(stateKey('group-1'))))).toBe(60_000)
    await check(await create({ ...DRAFT, handle: 'backen2', members: [over] }), 413, { reason: 'too_large' })
    await check(await write('PUT', '/group-1', { ...DRAFT, members: [over] }), 413, { reason: 'too_large' })
    expect(lines.at(-1)).toMatchObject({ outcome: 'error', reason: 'too_large' })
  })

  it('refuses a declared body length above 65,536 before reading the body', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(`${base}${ROOT}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-alice', 'Content-Type': 'application/json', 'Content-Length': '65537' },
      }, (res) => { res.resume(); resolve(res.statusCode) })
      req.once('error', reject)
      req.end()
    })
    expect(status).toBe(400)
    expect(lines.at(-1)).toMatchObject({ verb: 'org.groups.create', outcome: 'error' })
  })

  it('handles missing ids, activation changes and no-op writes', async () => {
    await check(await write('PUT', '/unknown', DRAFT), 404, { error: 'not_found' })
    await check(await active(false, 'unknown'), 404, { error: 'not_found' })
    await check(await create(), 200, { id: 'group-1' })
    await check(await active(false), 200, { id: 'group-1' })
    expect(fake.state.get(stateKey('group-1'))?.active).toBe(false)
    await check(await active(true), 200, { id: 'group-1' })
    const before = fake.state.get(stateKey('group-1'))
    expect(before?.active).toBe(true)
    await check(await active(true), 200, { id: 'group-1' })
    expect(fake.state.get(stateKey('group-1'))).toBe(before)
    expect(lines.at(-1)).toMatchObject({ group: 'group-1', verb: 'org.groups.active', outcome: 'unchanged' })
  })

  it('serializes competing creates across the uniqueness read and the write', async () => {
    const results = await Promise.all([create(), create()])
    expect(results.map((res) => res.status).sort()).toEqual([200, 409])
    expect(groupKeys()).toEqual([stateKey('group-1')])
  })
})
