import { request, type Server } from 'node:http'
import { createConnection, type AddressInfo, type Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGroups, MAX_GROUP_BODY_BYTES } from '../../src/groups.ts'
import { createOrgServer } from '../../src/server.ts'
import { masAdmin, type PeopleAdmin } from '../../src/mas-admin.ts'
import { homeserver } from '../../src/synapse.ts'
import { createPeople, randomLocalpart, systemWriter } from '../../src/people.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { createProfile, MAX_LOGO_BYTES } from '../../src/profile.ts'
import { tmpdir } from 'node:os'
import type { AuditEntry } from '../../src/audit.ts'
import { fakeFetch, fakeIntrospector, ME, PROVIDER, ROOM, SERVER, seed } from '../support/fake-org.ts'
import { fakeNameClaims } from '../support/fake-names.ts'

const EVENT = 'io.tayet.group'
const BOB = '@bob:tayet.local'
const DRAFT = { name: 'Backend', handle: 'backend', description: 'Private description', members: [BOB] }
const ROOT = '/v1/org/groups'
const gid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const stateKey = (id: string): string => `${EVENT}|${id}`
const groupKeys = (): string[] => [...fake.state.keys()].filter((key) => key.startsWith(`${EVENT}|`))

let claims: ReturnType<typeof fakeNameClaims>
let claimsReady: boolean
let fake: ReturnType<typeof seed>
let lines: AuditEntry[]
let server: Server | undefined
let base: string
let adminGate: PeopleAdmin['isAdmin']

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
  claims = fakeNameClaims()
  claimsReady = true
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
  adminGate = (username) => admin.isAdmin(username)
  const groups = createGroups({
    names: claims,
    claimsReady: () => claimsReady,
    ...deps, masAdmin: { isAdmin: (username) => adminGate(username) }, asSystem, audit, randomId: () => gid(++lastId),
  })
  const exits = exitWorker({ dir: tmpdir(), masAdmin: admin, synapse })
  const agents = createAgents({ names: claims, ...deps, asSystem, audit, exits, randomId: randomLocalpart })
  const srv = createOrgServer({
    groups,
    audit,
    introspector: fakeIntrospector(fake),
    people: createPeople({ names: claims, withPerson: claims.withPerson, ...deps, asSystem, audit, randomId: randomLocalpart, providerId: PROVIDER, custodyUsername: 'cofre', agents: agents.cascade }),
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

const write = (
  method: string, suffix: string, body: unknown, token = 'tok-alice', type = 'application/json', signal?: AbortSignal,
): Promise<Response> =>
  fetch(`${base}${ROOT}${suffix}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': type },
    body: JSON.stringify(body),
    signal,
  })
const create = (draft: unknown = DRAFT, token?: string): Promise<Response> => write('POST', '', draft, token)
const active = (value: boolean, id = gid(1)): Promise<Response> => write('PUT', `/${id}/active`, { active: value })

async function check(res: Response, status: number, body: unknown): Promise<void> {
  expect(res.status).toBe(status)
  expect(await res.json()).toEqual(body)
}

function chunk(data: string): string {
  return `${Buffer.byteLength(data).toString(16)}\r\n${data}\r\n`
}

async function* chunkedResponses(socket: Socket): AsyncGenerator<string, void> {
  const terminator = '\r\n0\r\n\r\n'
  let pending = ''
  for await (const data of socket) {
    pending += (data as Buffer).toString('utf8')
    let end = pending.indexOf(terminator)
    while (end !== -1) {
      yield pending.slice(0, end)
      pending = pending.slice(end + terminator.length)
      end = pending.indexOf(terminator)
    }
  }
}

function checkChunkedResponse(response: string | void, status: number, body: Record<string, unknown>): void {
  const json = JSON.stringify(body)
  expect(response).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `))
  expect(response).toMatch(`\r\n\r\n${Buffer.byteLength(json).toString(16)}\r\n${json}`)
}

describe('organization mention group writes', () => {
  it('creates as system and audits only the verb, actor and id', async () => {
    await check(await create(), 200, { id: gid(1) })
    expect(fake.state.get(stateKey(gid(1)))).toEqual({ ...DRAFT, active: true })
    expect(fake.sessions[0]?.body.actor_user_id).toBe('U-sys')
    expect(lines).toEqual([{ sub: 'sub-alice', actor: 'alice', verb: 'org.groups.create', group: gid(1), outcome: 'created' }])
  })

  it('refuses non-admins on all three routes before any system session', async () => {
    await check(await create(DRAFT, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await write('PUT', `/${gid(1)}`, DRAFT, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await write('PUT', `/${gid(1)}/active`, { active: false }, 'tok-bob'), 403, { error: 'forbidden' })
    expect(groupKeys()).toEqual([])
    expect(fake.sessions).toEqual([])
    expect(lines.map((line) => line.outcome)).toEqual(['forbidden', 'forbidden', 'forbidden'])
  })

  it.each(['create', 'active'] as const)('allows an admin %s while a non-admin admin check is pending', async (verb) => {
    const creating = verb === 'create'
    const method = creating ? 'POST' : 'PUT'
    const suffix = creating ? '' : `/${gid(1)}/active`
    const key = stateKey(gid(1))
    if (!creating) fake.state.set(key, { ...DRAFT, active: true })

    let releaseBob!: () => void
    const bobMayFinish = new Promise<void>((resolve) => { releaseBob = resolve })
    let bobEntered = false
    const isAdmin = adminGate
    adminGate = async (username) => {
      if (username !== 'bob') return isAdmin(username)
      bobEntered = true
      await bobMayFinish
      return false
    }

    const bob = write(method, suffix, creating ? { ...DRAFT, handle: 'bob-group' } : { active: true }, 'tok-bob')
    const alice = async (): Promise<void> => {
      try {
        await vi.waitFor(() => expect(bobEntered).toBe(true), { timeout: 3000 })
        const body = creating ? DRAFT : { active: false }
        const res = await write(method, suffix, body, 'tok-alice', 'application/json', AbortSignal.timeout(3000))
        await check(res, 200, { id: gid(1) })
        expect(lines.map((line) => line.actor)).toEqual(['alice'])
      } finally {
        releaseBob()
      }
    }
    const [refused] = await Promise.all([bob, alice()])
    await check(refused, 403, { error: 'forbidden' })
    expect(lines.filter((line) => line.actor === 'bob')).toEqual([{
      sub: 'sub-bob', actor: 'bob', verb: `org.groups.${verb}`, outcome: 'forbidden',
      ...(creating ? {} : { group: gid(1) }),
    }])
    expect(groupKeys()).toEqual([key])
    expect(fake.state.get(key)).toEqual({ ...DRAFT, active: creating })
  }, 8000)

  it.each([
    ['create', 'POST', '', DRAFT],
    ['update', 'PUT', `/${gid(1)}`, { ...DRAFT, name: 'Updated group' }],
    ['active', 'PUT', `/${gid(1)}/active`, { active: false }],
  ] as const)('checks admin again inside the lock for %s', async (verb, method, suffix, body) => {
    const key = stateKey(gid(1))
    if (verb !== 'create') fake.state.set(key, { ...DRAFT, active: true })
    const before = fake.state.get(key)
    let checks = 0
    adminGate = () => Promise.resolve(++checks === 1)

    await check(await write(method, suffix, body), 403, { error: 'forbidden' })
    expect(checks).toBe(2)
    expect(fake.state.get(key)).toBe(before)
    expect(fake.sessions).toEqual([])
    expect(lines).toEqual([{
      sub: 'sub-alice', actor: 'alice', verb: `org.groups.${verb}`, outcome: 'forbidden',
      ...(verb === 'create' ? {} : { group: gid(1) }),
    }])
  })

  it('audits a failed admin check and returns 502', async () => {
    adminGate = () => Promise.reject(new Error('admin check failed'))
    await check(await write('PUT', `/${gid(1)}`, DRAFT), 502, { error: 'admin_unavailable' })
    expect(groupKeys()).toEqual([])
    expect(lines).toEqual([{
      sub: 'sub-alice', actor: 'alice', verb: 'org.groups.update', group: gid(1), outcome: 'error', reason: 'admin check failed',
    }])
  })

  it.each([
    ['a long id', 'x'.repeat(2000)],
    ['a short id', 'not-a-uuid'],
    ['an uppercase UUID', gid(1).replace('8000', 'A000')],
    ['a UUID of another version', gid(1).replace('4000', '1000')],
  ])('omits the group id from the 404 audit for %s', async (_label, id) => {
    await check(await write('PUT', `/${id}`, DRAFT), 404, { error: 'not_found' })
    await check(await active(false, id), 404, { error: 'not_found' })
    expect(lines).toEqual([
      { sub: 'sub-alice', actor: 'alice', verb: 'org.groups.update', outcome: 'not_found' },
      { sub: 'sub-alice', actor: 'alice', verb: 'org.groups.active', outcome: 'not_found' },
    ])
  })

  it('omits malformed group ids from forbidden audits and keeps the id of a missing UUID', async () => {
    await check(await write('PUT', '/not-a-uuid', DRAFT, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await write('PUT', '/not-a-uuid/active', { active: false }, 'tok-bob'), 403, { error: 'forbidden' })
    await check(await write('PUT', `/${gid(1)}`, DRAFT), 404, { error: 'not_found' })
    expect(lines).toEqual([
      { sub: 'sub-bob', actor: 'bob', verb: 'org.groups.update', outcome: 'forbidden' },
      { sub: 'sub-bob', actor: 'bob', verb: 'org.groups.active', outcome: 'forbidden' },
      { sub: 'sub-alice', actor: 'alice', verb: 'org.groups.update', group: gid(1), outcome: 'not_found' },
    ])
  })

  it.each([
    ['malformed percent encoding', '/%E0%A4%A', DRAFT, 'org.groups.update'],
    ['decoded non-UUID and an invalid draft', '/not%2Da%2Duuid', {}, 'org.groups.update'],
    ['decoded non-UUID and an invalid active body', '/not%2Da%2Duuid/active', {}, 'org.groups.active'],
  ] as const)('omits the group id on handler 400 for %s', async (_label, suffix, body, verb) => {
    await check(await write('PUT', suffix, body), 400, { error: 'bad_request' })
    expect(lines).toEqual([{ sub: 'sub-alice', actor: 'alice', verb, outcome: 'error' }])
  })

  it('keeps a decoded UUID on the handler audit for an invalid body', async () => {
    const encodedId = `%30${gid(1).slice(1)}`
    await check(await write('PUT', `/${encodedId}`, {}), 400, { error: 'bad_request' })
    expect(lines).toEqual([{
      sub: 'sub-alice', actor: 'alice', verb: 'org.groups.update', group: gid(1), outcome: 'error',
    }])
  })

  it('updates and deactivates a group stored under a legacy id without auditing that id', async () => {
    const id = 'legacy-key'
    const key = stateKey(id)
    fake.state.set(key, { ...DRAFT, active: true })
    const draft = { ...DRAFT, name: 'Updated group' }

    await check(await write('PUT', `/${id}`, draft), 200, { id })
    expect(fake.state.get(key)).toEqual({ ...draft, active: true })
    await check(await active(false, id), 200, { id })
    expect(fake.state.get(key)).toEqual({ ...draft, active: false })
    expect(lines).toEqual([
      { sub: 'sub-alice', actor: 'alice', verb: 'org.groups.update', outcome: 'updated' },
      { sub: 'sub-alice', actor: 'alice', verb: 'org.groups.active', outcome: 'updated' },
    ])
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
      await check(await write('PUT', `/${gid(1)}/active`, body), 400, { error: 'bad_request' })
    }
    expect(lines).toHaveLength(9)
    expect(lines.every((line) => line.outcome === 'error')).toBe(true)
    expect(fake.sessions).toEqual([])
  })

  it('trims name and description, drops a blank description and deduplicates members', async () => {
    await check(await create({ ...DRAFT, name: '  Backend  ', description: '  ', members: [BOB, BOB] }), 200, { id: gid(1) })
    expect(fake.state.get(stateKey(gid(1)))).toEqual({ ...DRAFT, description: null, active: true })
    await check(await write('PUT', `/${gid(1)}`, { ...DRAFT, description: '  Description  ' }), 200, { id: gid(1) })
    expect(fake.state.get(stateKey(gid(1)))).toEqual({ ...DRAFT, description: 'Description', active: true })
  })

  it('reserves handles through deactivation, allows updating the owner, and ignores malformed state', async () => {
    fake.state.set(stateKey('malformed'), { ...DRAFT, active: true, extra: 1 })
    await check(await create(), 200, { id: gid(1) })
    await check(await create(), 409, { reason: 'handle_taken' })
    await check(await active(false), 200, { id: gid(1) })
    await check(await create(), 409, { reason: 'handle_taken' })
    expect(lines.at(-1)).toMatchObject({ outcome: 'conflict', reason: 'handle_taken' })
    await check(await write('PUT', `/${gid(1)}`, { ...DRAFT, name: 'New name' }), 200, { id: gid(1) })
    expect(fake.state.get(stateKey(gid(1)))).toEqual({ ...DRAFT, name: 'New name', active: false })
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
    await check(await create(), 200, { id: gid(1) })
    await check(await create({ ...DRAFT, description: 'x'.repeat(121) }), 400, { reason: 'description' })
    await check(await create({ ...DRAFT, members: ['@unknown:tayet.local'] }), 409, { reason: 'handle_taken' })
    await check(await create({ ...DRAFT, name: '' }, 'tok-bob'), 403, { error: 'forbidden' })
  })

  it.each(['agent', 'person'] as const)('refuses a handle held by an existing %s', async (kind) => {
    if (kind === 'person') await claims.joinPeople('Backend', BOB)
    else await claims.claimUnique('agent', 'Backend', '@agent:tayet.local')
    await check(await create(), 409, { reason: 'handle_taken' })
    expect(groupKeys()).toEqual([])
  })

  it('keeps the HTTP body for failed claims and writes and compensates a claimed group id', async () => {
    claims.claimUnique.mockResolvedValueOnce('unavailable').mockRejectedValueOnce(new Error('claim write'))
    await check(await create(), 503, { reason: 'names_unavailable' })
    await check(await create(), 502, { error: 'admin_unavailable' })
    claims.releaseName.mockClear()
    fake.failing.add(`PUT /_matrix/client/v3/rooms/${ROOM}/state/${EVENT}/${gid(3)}`)
    await check(await create(), 502, { error: 'admin_unavailable' })
    expect(claims.releaseName.mock.calls).toEqual([['backend', gid(3)]])
    expect(claims.entries.has('backend')).toBe(false)
  })

  it('compensates failed eligibility and frees the old handle after a successful edit', async () => {
    await check(await create({ ...DRAFT, members: ['@unknown:tayet.local'] }), 409, { reason: 'not_member', userId: '@unknown:tayet.local' })
    expect(claims.releaseName).toHaveBeenCalledWith('backend', gid(1))
    await check(await create(), 200, { id: gid(2) })
    await check(await write('PUT', `/${gid(2)}`, { ...DRAFT, handle: 'platform' }), 200, { id: gid(2) })
    expect(claims.entries.has('backend')).toBe(false)
    expect(claims.entries.get('platform')).toEqual({ kind: 'group', holder: gid(2) })
    const before = [claims.claimUnique.mock.calls.length, claims.releaseOthers.mock.calls.length, claims.releaseName.mock.calls.length]
    await check(await active(false, gid(2)), 200, { id: gid(2) })
    expect([claims.claimUnique.mock.calls.length, claims.releaseOthers.mock.calls.length, claims.releaseName.mock.calls.length]).toEqual(before)
  })

  it('uses exact uniqueness for all-hyphen handles without checking the registry', async () => {
    await check(await create({ ...DRAFT, handle: '--' }), 200, { id: gid(1) })
    await check(await create({ ...DRAFT, handle: '---' }), 200, { id: gid(2) })
    await check(await create({ ...DRAFT, handle: '--' }), 409, { reason: 'handle_taken' })
    expect(claims.claimUnique).not.toHaveBeenCalled()
    expect(claims.releaseOthers).not.toHaveBeenCalled()
  })

  it('waits for the seed before retiring an indexed handle in favor of an all-hyphen handle', async () => {
    await check(await create(), 200, { id: gid(1) })
    claimsReady = false
    const changed = { ...DRAFT, handle: '--' }
    await check(await write('PUT', `/${gid(1)}`, changed), 503, { reason: 'names_unavailable' })
    expect(fake.state.get(stateKey(gid(1)))?.handle).toBe('backend')
    claimsReady = true
    await check(await write('PUT', `/${gid(1)}`, changed), 200, { id: gid(1) })
    expect(claims.entries.has('backend')).toBe(false)
  })

  it('allows an unchanged normalized handle even when another holder owns its seeded entry', async () => {
    await check(await create({ ...DRAFT, handle: 'back-end' }), 200, { id: gid(1) })
    claims.entries.set('back end', { kind: 'channel', holder: '!channel' })
    claims.claimUnique.mockClear()
    await check(await write('PUT', `/${gid(1)}`, { ...DRAFT, handle: 'back--end' }), 200, { id: gid(1) })
    expect(claims.claimUnique).not.toHaveBeenCalled()
    expect(claims.releaseOthers).toHaveBeenLastCalledWith(gid(1), 'back--end')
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
    await check(await create({ ...DRAFT, members: [member] }), 200, { id: gid(1) })
    await check(await active(false), 200, { id: gid(1) })
    expect(Buffer.byteLength(JSON.stringify(fake.state.get(stateKey(gid(1)))))).toBe(60_000)
    await check(await create({ ...DRAFT, handle: 'backen2', members: [over] }), 413, { reason: 'too_large' })
    await check(await write('PUT', `/${gid(1)}`, { ...DRAFT, members: [over] }), 413, { reason: 'too_large' })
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

  it.each([
    { label: 'groups, complete', path: ROOT, limit: MAX_GROUP_BODY_BYTES, type: 'application/json', status: 400, error: 'bad_request', complete: true },
    { label: 'groups, still sending', path: ROOT, limit: MAX_GROUP_BODY_BYTES, type: 'application/json', status: 400, error: 'bad_request', complete: false },
    { label: 'logo, complete', path: '/v1/org/logo', limit: MAX_LOGO_BYTES, type: 'image/png', status: 413, error: 'too_large', complete: true },
  ])('refuses an oversized chunked body ($label)', async ({ path, limit, type, status, error, complete }) => {
    const { hostname, port, host } = new URL(base)
    const socket = createConnection({ host: hostname, port: Number(port) })
    const deadline = setTimeout(() => socket.destroy(new Error('Timed out waiting for the HTTP response')), 3000)
    const responses = chunkedResponses(socket)
    let keepSending: ReturnType<typeof setInterval> | undefined
    try {
      socket.write([
        `POST ${path} HTTP/1.1`, `Host: ${host}`, 'Authorization: Bearer tok-alice',
        `Content-Type: ${type}`, 'Transfer-Encoding: chunked', 'Connection: keep-alive', '', '',
      ].join('\r\n'))
      const payload = (path === ROOT ? JSON.stringify(DRAFT) : '').padEnd(limit)
      for (let offset = 0; offset < payload.length; offset += 16_384) {
        socket.write(chunk(payload.slice(offset, offset + 16_384)))
      }
      socket.write(chunk(' ') + (complete ? '0\r\n\r\n' : chunk(' ')))
      if (!complete) keepSending = setInterval(() => socket.write(chunk(' ')), 20)

      const first = await responses.next()
      checkChunkedResponse(first.value, status, { error })
      if (complete) {
        socket.write(`GET /healthz HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
        const second = await responses.next()
        checkChunkedResponse(second.value, 200, { ok: true })
      }
    } finally {
      clearTimeout(deadline)
      clearInterval(keepSending)
      socket.destroy()
      await responses.return()
    }
  }, 5000)

  it('handles missing ids, activation changes and no-op writes', async () => {
    await check(await write('PUT', '/unknown', DRAFT), 404, { error: 'not_found' })
    await check(await active(false, 'unknown'), 404, { error: 'not_found' })
    await check(await create(), 200, { id: gid(1) })
    await check(await active(false), 200, { id: gid(1) })
    expect(fake.state.get(stateKey(gid(1)))?.active).toBe(false)
    await check(await active(true), 200, { id: gid(1) })
    const before = fake.state.get(stateKey(gid(1)))
    expect(before?.active).toBe(true)
    await check(await active(true), 200, { id: gid(1) })
    expect(fake.state.get(stateKey(gid(1)))).toBe(before)
    expect(lines.at(-1)).toMatchObject({ group: gid(1), verb: 'org.groups.active', outcome: 'unchanged' })
  })

  it('serializes competing creates across the uniqueness read and the write', async () => {
    const results = await Promise.all([create(), create()])
    expect(results.map((res) => res.status).sort()).toEqual([200, 409])
    expect(groupKeys()).toEqual([stateKey(gid(1))])
  })
})
