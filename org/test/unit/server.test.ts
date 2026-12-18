import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createOrgServer } from '../../src/server.ts'
import { createGroups } from '../../src/groups.ts'
import { createProfile } from '../../src/profile.ts'
import { jsonlAudit } from '../../src/audit.ts'
import { masAdmin } from '../../src/mas-admin.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents, keyedMutex } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { createPeople, randomLocalpart, systemWriter } from '../../src/people.ts'
import { createNames, nameKeys, type Names } from '../../src/names.ts'
import { homeserver } from '../../src/synapse.ts'
import { fakeFetch, fakeIntrospector, ME, PROVIDER, ROOM, SERVER, seed, type Fake } from '../support/fake-org.ts'
import { fakeNameClaims } from '../support/fake-names.ts'

// The org service's own surface: liveness, and nothing of the escrow's.

let fake: Fake
let registry: Names
let clock: number
let claims: ReturnType<typeof fakeNameClaims>
let dir: string
let server: Server
let base: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'org-server-'))
  fake = seed()
  clock = 0
  fake.rooms.set(ROOM, new Map([[`@system:${SERVER}`, 'join']]))
  const fetchFn = fakeFetch(fake)
  claims = fakeNameClaims()
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = jsonlAudit(join(dir, 'audit.jsonl'))
  const exits = exitWorker({ dir: join(dir, 'exits'), masAdmin: admin, synapse })
  const agents = createAgents({ names: claims, masAdmin: admin, synapse, audit, exits, randomId: randomLocalpart, serverName: SERVER })
  const withPerson = keyedMutex()
  registry = createNames({
    keys: nameKeys('ab'.repeat(32)), asSystem: systemWriter({ masAdmin: admin, synapse, serverName: SERVER }),
    synapse, admin, audit, withPerson, serverName: SERVER, custodyUsername: 'cofre',
    reader: { rooms: () => Promise.resolve({ rooms: [] }), roomState: () => Promise.resolve([]) },
    now: () => clock,
    log: () => {},
  })
  const introspector = fakeIntrospector(fake)
  server = createOrgServer({
    names: registry,
    groups: createGroups({ names: claims, claimsReady: () => true, masAdmin: admin, synapse, audit, serverName: SERVER, asSystem: systemWriter({ masAdmin: admin, synapse, serverName: SERVER }) }),
    profile: createProfile({ masAdmin: admin, synapse, audit, serverName: SERVER, storeDir: dir }),
    introspector: { ...introspector, identityOf: (token) => ['system', 'cofre', 'a-agentlocalab'].includes(token)
      ? Promise.resolve({ sub: 'service', username: token })
      : introspector.identityOf(token) },
    audit,
    people: createPeople({ names: claims, withPerson, masAdmin: admin, synapse, audit, randomId: randomLocalpart, serverName: SERVER, providerId: PROVIDER, custodyUsername: 'cofre', agents: agents.cascade }),
    agents,
    admins: createAdmins({ masAdmin: admin, synapse, audit, serverName: SERVER, custodyUsername: 'cofre' }),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((r) => server.close(r))
  await rm(dir, { recursive: true, force: true })
})

describe('org server', () => {
  it('GET /healthz → 200 without a token, and is not audited', async () => {
    const res = await fetch(`${base}/healthz`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => '')).toBe('')
  })

  it.each([
    ['GET', '/v1/secret'],
    ['PUT', '/v1/sessions'],
    ['POST', '/v1/account/revoke-others'],
    ['GET', '/v1/people'],
  ])('%s %s → 404', async (method, path) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer tok-alice' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })

  // ADR-120 dec. 10: the two routes of the operator, matched before /v1/agents/:userId.
  const agent = encodeURIComponent(`@a-agentlocalab:${SERVER}`)
  const lines = async (): Promise<Array<Record<string, unknown>>> =>
    (await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)

  it.each([
    ['GET', `/v1/agents/${agent}/conversations`, 'agents.conversations'],
    ['DELETE', `/v1/agents/${agent}/conversations/${encodeURIComponent(`!r1:${SERVER}`)}`, 'agents.leave'],
  ])('%s %s reaches its verb (403 for a caller who does not operate the agent)', async (method, path, verb) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer tok-bob' } })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect((await lines()).at(-1)).toMatchObject({ verb, actor: 'bob', target: `@a-agentlocalab:${SERVER}`, outcome: 'forbidden' })
  })

  it.each([
    ['POST', `/v1/agents/${agent}/conversations`],
    ['DELETE', `/v1/agents/${agent}/conversations`],
    ['GET', `/v1/agents/${agent}/conversations/${encodeURIComponent(`!r1:${SERVER}`)}`],
    ['PATCH', `/v1/agents/${agent}/conversations/${encodeURIComponent(`!r1:${SERVER}`)}`],
    ['DELETE', `/v1/agents/${agent}/conversations/!r1:${SERVER}/extra`],
  ])('%s %s → 404 not_found, no audit', async (method, path) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer tok-bob' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
    expect(await lines()).toEqual([])
  })

  it('without a token → 401 on both routes', async () => {
    expect((await fetch(`${base}/v1/agents/${agent}/conversations`)).status).toBe(401)
    expect((await fetch(`${base}/v1/agents/${agent}/conversations/x`, { method: 'DELETE' })).status).toBe(401)
  })
})

describe('PUT /v1/org/names/nickname', () => {
  const nickname = (body: unknown, token = 'tok-alice', type = 'application/json') =>
    fetch(`${base}/v1/org/names/nickname`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': type }, body: JSON.stringify(body),
    })

  it('authenticates the caller and reports when the registry is not ready', async () => {
    expect((await nickname({ name: '' }, 'invalid')).status).toBe(401)
    const res = await nickname({ name: '' })
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ reason: 'names_unavailable' })
  })

  it.each([
    [{ name: '', extra: true }, 'application/json'],
    [{ name: 0 }, 'application/json'],
    [{ name: '' }, 'text/plain'],
    [{ name: 'a'.repeat(1024) }, 'application/json'],
  ])('refuses malformed requests', async (body, type) => {
    await registry.start()
    const res = await nickname(body, 'tok-alice', type)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ reason: 'bad_request' })
  })

  it('validates the trimmed nonempty name', async () => {
    await registry.start()
    const res = await nickname({ name: ' -- ' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ reason: 'invalid_name' })
  })

  it.each(['system', 'cofre', 'a-agentlocalab'])('refuses %s', async (token) => {
    await registry.start()
    const res = await nickname({ name: 'Nick' }, token)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ reason: 'forbidden' })
  })

  it.each([
    [null, 204], [{}, 204], [{ kind: 'guest' }, 204],
    [{ removed: true, kind: 'member' }, 403], [{ removed: true, kind: 'guest' }, 403],
  ])('handles member state %j without registry writes', async (record, status) => {
    if (record !== null) fake.state.set(`${ME}|alice:${SERVER}`, record)
    await registry.start()
    expect((await nickname({ name: 'Nick' })).status).toBe(status)
    expect([...fake.state.keys()].filter((key) => key.startsWith('io.tayet.name|'))).toEqual([])
  })

  it('refuses a firm name, then trims and clears a nickname without logging it', async () => {
    fake.state.set(`${ME}|alice:${SERVER}`, { kind: 'member', name: 'Alice Full' })
    await registry.start()
    await registry.claimUnique('agent', 'Firm', '@agent')
    const res = await nickname({ name: 'Firm' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ reason: 'name_in_use' })
    expect((await nickname({ name: ' Private Nick ' })).status).toBe(204)
    expect(await registry.claimUnique('agent', 'Private Nick', '@agent')).toBe('in_use')
    const limited = await nickname({ name: '  ' })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    expect(await limited.json()).toEqual({ reason: 'nickname_too_soon' })
    clock += 60_000
    expect((await nickname({ name: '  ' })).status).toBe(204)
    const claim = await registry.claimUnique('agent', 'Private Nick', '@agent')
    expect(claim).toBe('claimed')
    const audit = await readFile(join(dir, 'audit.jsonl'), 'utf8')
    expect(audit).not.toContain('Private Nick')
    expect(audit).not.toContain('Firm')
  })
})
