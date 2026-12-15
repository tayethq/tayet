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
import { createPeople, systemWriter } from '../../src/people.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { policyOf, POLICY_EVENT } from '../../src/policy.ts'
import { homeserver } from '../../src/synapse.ts'
import { fakeFetch, fakeIntrospector, ME, PROVIDER, ROOM, SERVER, seed, type Fake } from '../support/fake-org.ts'
import { fakeNameClaims } from '../support/fake-names.ts'

// ADR-120 dec. 1, 2 and 14 (Proposto): the creation policy in #all, creation by a member, the optional
// `operator` of POST /v1/agents and PUT /v1/org/policy, against the fakes of fake-org.ts.

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
const AGENT = 'a-agentlocalab'
const AGENT_MXID = `@${AGENT}:${SERVER}`
const AGENT_KEY = `${ME}|${AGENT}:${SERVER}`
const POLICY_KEY = `${POLICY_EVENT}|`
const POLICY_PATH = `GET /_matrix/client/v3/rooms/${ROOM}/state/${POLICY_EVENT}/`
const mxid = (u: string): string => `@${u}:${SERVER}`

let dir: string
let server: Server | undefined
let base: string
let fake: Fake

async function start() {
  const fetchFn = fakeFetch(fake)
  const claims = fakeNameClaims()
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = jsonlAudit(join(dir, 'audit.jsonl'))
  const asSystem = systemWriter({ masAdmin: admin, synapse, serverName: SERVER })
  const exits = exitWorker({ dir: join(dir, 'exits'), masAdmin: admin, synapse, sleep: () => new Promise((r) => setImmediate(r)) })
  let n = 0
  let d = 0
  const service = createAgents({
    names: claims,
    masAdmin: admin,
    synapse,
    audit,
    exits,
    randomId: () => `agentlocala${BASE32[(n += 1)]}`,
    randomDevice: () => `DEVICE${String((d += 1)).padStart(4, '0')}`,
    serverName: SERVER,
    asSystem,
  })
  server = createOrgServer({
    groups: createGroups({ names: claims, claimsReady: () => true, masAdmin: admin, synapse, audit, serverName: SERVER, asSystem }),
    profile: createProfile({ masAdmin: admin, synapse, audit, serverName: SERVER, storeDir: dir }),
    introspector: fakeIntrospector(fake),
    audit,
    admins: createAdmins({ masAdmin: admin, synapse, audit, asSystem, serverName: SERVER, custodyUsername: 'cofre' }),
    people: createPeople({
      names: claims,
      withPerson: claims.withPerson,
      masAdmin: admin,
      synapse,
      audit,
      randomId: () => `r${(n += 1)}`,
      serverName: SERVER,
      providerId: PROVIDER,
      custodyUsername: 'cofre',
      asSystem,
      agents: service.cascade,
    }),
    agents: service,
  })
  const listening = server
  await new Promise<void>((r) => listening.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`
  return claims
}

const send = (token: string | undefined, method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<Response> =>
  fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': contentType } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  })
const create = (token: string, body: Record<string, unknown> = { name: 'Relatórios' }): Promise<Response> =>
  send(token, 'POST', '/v1/agents', body)
const putPolicy = (token: string | undefined, body: unknown, contentType?: string): Promise<Response> =>
  send(token, 'PUT', '/v1/org/policy', body, contentType)

const auditRaw = (): Promise<string> => readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => '')
const audit = async (): Promise<Array<Record<string, unknown>>> =>
  (await auditRaw())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)

const agentAccounts = (): Fake['users'] => fake.users.filter((u) => u.username.startsWith('a-'))
const agentSessions = (): Fake['sessions'] =>
  fake.sessions.filter((s) => typeof s.body.actor_user_id === 'string' && s.body.actor_user_id.startsWith('U-a-'))

// A person in #all: the org record and, when given, the membership in #all.
function person(u: string, content: Record<string, unknown>, membership?: string): void {
  fake.state.set(`${ME}|${u}:${SERVER}`, content)
  if (membership !== undefined) fake.state.set(`m.room.member|${mxid(u)}`, { membership })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'org-agents-policy-'))
  fake = seed()
  fake.users.push({ id: 'U-carol', username: 'carol' })
  // alice is admin; bob and carol are members without the flag. All three have joined #all.
  person('alice', { kind: 'member', name: 'Alice' }, 'join')
  person('bob', { kind: 'member', name: 'Bob' }, 'join')
  person('carol', { kind: 'member', name: 'Carol' }, 'join')
})

afterEach(async () => {
  if (server !== undefined) await new Promise((r) => server!.close(r))
  server = undefined
  await rm(dir, { recursive: true, force: true })
})

describe('policyOf (the read rule)', () => {
  it('no event → members; exactly { agents: members } → members; anything else → admins', () => {
    expect(policyOf(null)).toBe('members')
    expect(policyOf({ agents: 'members' })).toBe('members')
    expect(policyOf({ agents: 'admins' })).toBe('admins')
    for (const content of [{}, { agents: 'everyone' }, { agents: 1 }, { agents: 'members', extra: true }, { policy: 'members' }]) {
      expect(policyOf(content)).toBe('admins')
    }
  })
})

describe('POST /v1/agents: who creates, for whom', () => {
  it('admin creates for themself: 201 with the credential; `operator` equal to the caller counts as absent', async () => {
    await start()
    const res = await create('tok-alice', { name: 'Relatórios', operator: mxid('alice') })
    expect(res.status).toBe(201)
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toEqual({ userId: AGENT_MXID, name: 'Relatórios', color: 'areia', token: body.token, deviceId: 'DEVICE0001' })
    expect(fake.state.get(AGENT_KEY)).toEqual({ kind: 'agent', name: 'Relatórios', operator: 'alice', color: 'areia' })
    const entry = (await audit()).at(-1)!
    expect(entry).toMatchObject({ actor: 'alice', verb: 'agents.create', outcome: 'created', target: AGENT_MXID })
    expect(entry).not.toHaveProperty('operator')
  })

  it('admin creates for another member: 201 without a credential, no session minted, operator recorded', async () => {
    await start()
    const res = await create('tok-alice', { name: 'Relatórios', color: 'malva', operator: mxid('bob') })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ userId: AGENT_MXID, name: 'Relatórios', color: 'malva' })
    expect(fake.state.get(AGENT_KEY)).toEqual({ kind: 'agent', name: 'Relatórios', operator: 'bob', color: 'malva' })
    expect(agentSessions()).toEqual([])
    expect((await audit()).at(-1)).toMatchObject({
      actor: 'alice',
      verb: 'agents.create',
      outcome: 'created',
      target: AGENT_MXID,
      kind: 'agent',
      operator: mxid('bob'),
    })
    // bob sees it as his, needing a credential, and his reissue hands it over.
    const mine = (await (await send('tok-bob', 'GET', '/v1/agents/mine')).json()) as { agents: unknown[] }
    expect(mine.agents).toEqual([{ userId: AGENT_MXID, conversations: 0, needsCredential: true }])
    const reissued = await send('tok-bob', 'POST', `/v1/agents/${encodeURIComponent(AGENT_MXID)}/reissue`)
    expect(reissued.status).toBe(201)
    expect(await reissued.json()).toMatchObject({ deviceId: 'DEVICE0001' })
  })

  it.each([
    ['no policy event', undefined],
    ['policy members', { agents: 'members' }],
  ])('member creates their own agent with %s: 201 with the credential', async (_, content) => {
    await start()
    if (content !== undefined) fake.state.set(POLICY_KEY, content)
    const res = await create('tok-bob')
    expect(res.status).toBe(201)
    expect(await res.json()).toHaveProperty('token')
    expect(fake.state.get(AGENT_KEY)).toMatchObject({ operator: 'bob' })
  })

  it.each([
    ['admins', { agents: 'admins' }],
    ['an unknown value', { agents: 'everyone' }],
    ['malformed content', { agents: 'members', extra: 1 }],
    ['empty content', {}],
  ])('member with the policy as %s → 403 reason policy, nothing created', async (_, content) => {
    await start()
    fake.state.set(POLICY_KEY, content)
    const res = await create('tok-bob')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden', reason: 'policy' })
    expect(agentAccounts()).toEqual([])
    expect(agentSessions()).toEqual([])
    expect((await audit()).at(-1)).toMatchObject({ actor: 'bob', verb: 'agents.create', outcome: 'forbidden', reason: 'policy' })
  })

  it('the admin is not subject to the policy', async () => {
    await start()
    fake.state.set(POLICY_KEY, { agents: 'admins' })
    expect((await create('tok-alice')).status).toBe(201)
    expect((await create('tok-alice', { name: 'Outro', operator: mxid('bob') })).status).toBe(201)
  })

  it('member who passes another person as operator → 403, nothing created, operator in the audit', async () => {
    await start()
    const res = await create('tok-bob', { name: 'Relatórios', operator: mxid('carol') })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(agentAccounts()).toEqual([])
    expect((await audit()).at(-1)).toMatchObject({ actor: 'bob', verb: 'agents.create', outcome: 'forbidden', operator: mxid('carol') })
  })

  it('member passing their own id as operator counts as absent: 201 with the credential', async () => {
    await start()
    const res = await create('tok-bob', { name: 'Relatórios', operator: mxid('bob') })
    expect(res.status).toBe(201)
    expect(await res.json()).toHaveProperty('token')
  })

  describe('an operator who cannot operate agents → 409 not_member', () => {
    const cases: Array<[string, () => void, string]> = [
      ['invited (guest)', () => person('carol', { kind: 'guest', name: 'Carol' }, 'join'), 'carol'],
      ['pending (invite in #all, not joined)', () => person('carol', { kind: 'member', name: 'Carol' }, 'invite'), 'carol'],
      ['deactivated', () => (fake.users.find((u) => u.username === 'carol')!.deactivated = true), 'carol'],
      ['locked', () => (fake.users.find((u) => u.username === 'carol')!.locked = true), 'carol'],
      ['a tombstone', () => person('carol', { removed: true, kind: 'member' }, 'join'), 'carol'],
      ['missing in MAS', () => person('dave', { kind: 'member', name: 'Dave' }, 'join'), 'dave'],
    ]
    it.each(cases)('admin with %s as operator', async (_, arrange, who) => {
      await start()
      arrange()
      const res = await create('tok-alice', { name: 'Relatórios', operator: mxid(who) })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ reason: 'not_member', userId: mxid(who) })
      expect(agentAccounts()).toEqual([])
      expect((await audit()).at(-1)).toMatchObject({
        verb: 'agents.create',
        outcome: 'conflict',
        reason: 'not_member',
        operator: mxid(who),
      })
    })

    it('admin with an agent as operator', async () => {
      await start()
      expect((await create('tok-alice')).status).toBe(201)
      const res = await create('tok-alice', { name: 'Outro', operator: AGENT_MXID })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ reason: 'not_member', userId: AGENT_MXID })
      expect(agentAccounts()).toHaveLength(1)
    })

    it('an id that is not a user id of this server', async () => {
      await start()
      expect(await (await create('tok-alice', { name: 'R', operator: 'bob' })).json()).toEqual({ reason: 'not_member', userId: 'bob' })
      expect((await create('tok-alice', { name: 'R', operator: '@bob:elsewhere.example' })).status).toBe(409)
    })

    it.each([
      ['a guest', () => person('carol', { kind: 'guest', name: 'Carol' }, 'join')],
      ['pending', () => person('carol', { kind: 'member', name: 'Carol' }, 'invite')],
    ])('caller who is %s gets 409 before the policy, even with the policy at admins', async (_, arrange) => {
      await start()
      arrange()
      fake.state.set(POLICY_KEY, { agents: 'admins' })
      const res = await create('tok-carol')
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ reason: 'not_member', userId: mxid('carol') })
      const entry = (await audit()).at(-1)!
      expect(entry).toMatchObject({ actor: 'carol', outcome: 'conflict', reason: 'not_member' })
      expect(entry).not.toHaveProperty('operator')
    })
  })

  it('reading the policy fails → 502, nothing created', async () => {
    await start()
    fake.failing.add(POLICY_PATH)
    const res = await create('tok-bob')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'admin_unavailable' })
    expect(agentAccounts()).toEqual([])
    expect((await audit()).at(-1)).toMatchObject({ actor: 'bob', verb: 'agents.create', outcome: 'error' })
  })

  it('the admin never reads the policy', async () => {
    await start()
    fake.failing.add(POLICY_PATH)
    expect((await create('tok-alice')).status).toBe(201)
  })

  it('name collision keeps answering 409 name_taken, after the policy', async () => {
    const claims = await start()
    await claims.joinPeople('Bob', mxid('bob'))
    const collision = await create('tok-bob', { name: 'Bob' })
    expect(collision.status).toBe(409)
    expect(await collision.json()).toEqual({ reason: 'name_taken' })
    expect(claims.claimUnique).toHaveBeenCalledTimes(1)
    fake.state.set(POLICY_KEY, { agents: 'admins' })
    const forbidden = await create('tok-bob', { name: 'Bob' })
    expect(forbidden.status).toBe(403)
    expect(await forbidden.json()).toEqual({ error: 'forbidden', reason: 'policy' })
    expect(claims.claimUnique).toHaveBeenCalledTimes(1)
    expect(agentAccounts()).toEqual([])
  })

  it('creating for another person: a failure writing #all is compensated as before', async () => {
    await start()
    fake.failing.add(`PUT /_matrix/client/v3/rooms/${ROOM}/state/${ME}/${AGENT}:${SERVER}`)
    const res = await create('tok-alice', { name: 'Relatórios', operator: mxid('bob') })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'partial', step: 'org' })
    expect(fake.users.find((u) => u.username === AGENT)).toMatchObject({ deactivated: true })
    const entries = await audit()
    expect(entries.at(-1)).toMatchObject({ verb: 'agents.create', outcome: 'error', step: 'org', operator: mxid('bob') })
  })

  it('no token or session id ever reaches the audit', async () => {
    await start()
    const { token } = (await (await create('tok-bob')).json()) as { token: string }
    await create('tok-alice', { name: 'Outro', operator: mxid('carol') })
    const raw = await auditRaw()
    expect(raw).not.toContain(token)
    expect(raw).not.toMatch(/sess-of-|mpt\d/)
  })
})

describe('PUT /v1/org/policy', () => {
  it('admin writes { agents } in #all as system, 200 with the same body, audited with the value', async () => {
    await start()
    const res = await putPolicy('tok-alice', { agents: 'admins' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ agents: 'admins' })
    expect(fake.state.get(POLICY_KEY)).toEqual({ agents: 'admins' })
    expect((await audit()).at(-1)).toMatchObject({ sub: 'sub-alice', actor: 'alice', verb: 'org.policy', outcome: 'updated', policy: 'admins' })
    // The write went out with a system session, revoked at the end.
    expect(fake.sessions.filter((s) => s.body.actor_user_id === 'U-sys').every((s) => s.revoked)).toBe(true)
    // The next creation by a member reads it.
    expect(await (await create('tok-bob')).json()).toEqual({ error: 'forbidden', reason: 'policy' })
    expect((await putPolicy('tok-alice', { agents: 'members' })).status).toBe(200)
    expect((await create('tok-bob')).status).toBe(201)
  })

  it('is idempotent', async () => {
    await start()
    for (let i = 0; i < 2; i++) {
      const res = await putPolicy('tok-alice', { agents: 'members' })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ agents: 'members' })
    }
    expect(fake.state.get(POLICY_KEY)).toEqual({ agents: 'members' })
    expect((await audit()).filter((e) => e.verb === 'org.policy').map((e) => e.outcome)).toEqual(['updated', 'updated'])
  })

  it('non-admin → 403, nothing written', async () => {
    await start()
    const res = await putPolicy('tok-bob', { agents: 'admins' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(fake.state.has(POLICY_KEY)).toBe(false)
    expect((await audit()).at(-1)).toMatchObject({ actor: 'bob', verb: 'org.policy', outcome: 'forbidden' })
  })

  it.each([
    [{}],
    [{ agents: 'everyone' }],
    [{ agents: 'members', extra: 1 }],
    [{ policy: 'members' }],
    [['members']],
    ['"members"'],
    ['{not json'],
  ])('a body other than exactly { agents: members | admins } → 400 bad_request: %j', async (body) => {
    await start()
    const res = await putPolicy('tok-alice', body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_request' })
    expect(fake.state.has(POLICY_KEY)).toBe(false)
    expect((await audit()).at(-1)).toMatchObject({ verb: 'org.policy', outcome: 'error' })
  })

  it('without the JSON content type, or empty → 400', async () => {
    await start()
    expect((await putPolicy('tok-alice', JSON.stringify({ agents: 'admins' }), 'text/plain')).status).toBe(400)
    expect((await send('tok-alice', 'PUT', '/v1/org/policy')).status).toBe(400)
    expect(fake.state.has(POLICY_KEY)).toBe(false)
  })

  it('Synapse fails on the write → 502 admin_unavailable', async () => {
    await start()
    fake.failing.add(`PUT /_matrix/client/v3/rooms/${ROOM}/state/${POLICY_EVENT}/`)
    const res = await putPolicy('tok-alice', { agents: 'admins' })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'admin_unavailable' })
    expect((await audit()).at(-1)).toMatchObject({ verb: 'org.policy', outcome: 'error' })
  })

  it('MAS down → 502 admin_unavailable', async () => {
    await start()
    fake.refused = true
    const res = await putPolicy('tok-alice', { agents: 'admins' })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'admin_unavailable' })
  })

  it('401 without a valid token; 503 with the IdP down', async () => {
    await start()
    expect((await putPolicy(undefined, { agents: 'admins' })).status).toBe(401)
    expect((await putPolicy('tok-idp-down', { agents: 'admins' })).status).toBe(503)
    expect((await audit()).at(-1)).toMatchObject({ verb: 'org.policy', outcome: 'unauthorized' })
  })
})
