import { describe, it, expect } from 'vitest'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { createPeopleClient, type PeopleClient } from '../src/acl/internal/escrow-client'
import { brandUserId } from '@tayet/shared/internal'
import { AgentPolicyError, NameInUseError, NotMemberError, OrgAccessDeniedError, PeopleUnavailableError } from '../src/acl'
import type { AclTelemetry, DomainEvent } from '../src/acl'

// ADR-120 (Proposto) dec. 1 and 2, PLANO-ADMIN 2b-2 (N1, N2, N3): the org client's create with an operator and the
// policy write, outcome by outcome; the ACL over them — the policy read from #all through the sync (no event:
// members; unreadable: admins; a guest: admins), the value written held until the stream brings a policy event,
// agentPolicy.changed only on a change, and the create's domain errors.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@lara:tayet.local'
const B = '@u-bbbbbbbbbbbb:tayet.local'
const AGENT = '@a-abcdefgh2345:tayet.local'
const ORG = '!all:tayet.local'
const POLICY = 'io.tayet.policy'

const answering = (status: number, body: unknown = {}) => {
  const seen: Array<{ url: string; method: string; body?: unknown }> = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method!, ...(init.body ? { body: JSON.parse(init.body as string) as unknown } : {}) })
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return { client: createPeopleClient({ baseUrl: 'http://org.test/', token: 'tok', fetchFn }), seen }
}
const hanging = ((_url: string, init: RequestInit) =>
  new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
  })) as typeof fetch
const net = (() => Promise.reject(new Error('net'))) as typeof fetch

describe('createPeopleClient — create with an operator and the policy (ADR-120 dec. 1, 2)', () => {
  it('createAgent: `operator` travels only when given; for someone else the 201 carries no credential', async () => {
    const self = answering(201, { userId: AGENT, name: 'R', color: 'areia', token: 'mpt_x', deviceId: 'D' })
    expect(await self.client.createAgent({ name: 'R', color: 'areia' })).toEqual({ kind: 'created', userId: AGENT, token: 'mpt_x' })
    expect(self.seen).toEqual([{ url: 'http://org.test/v1/agents', method: 'POST', body: { name: 'R', color: 'areia' } }])
    const other = answering(201, { userId: AGENT, name: 'R', color: 'areia' })
    expect(await other.client.createAgent({ name: 'R', color: 'areia', operator: B })).toEqual({ kind: 'created', userId: AGENT })
    expect(other.seen[0]!.body).toEqual({ name: 'R', color: 'areia', operator: B })
  })

  it.each([
    [409, { reason: 'name_taken' }, 'name_taken'],
    [409, { reason: 'not_member', userId: B }, 'not_member'],
    [409, { reason: 'something_new' }, 'rejected'],
    [409, {}, 'rejected'],
    [403, { error: 'forbidden', reason: 'policy' }, 'policy'],
    [403, { error: 'forbidden' }, 'forbidden'],
    [400, { error: 'bad_request' }, 'rejected'],
    [502, { error: 'admin_unavailable' }, 'unavailable'],
    [201, { name: 'R' }, 'unavailable'],
  ])('createAgent: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.createAgent({ name: 'R', color: 'areia', operator: B })).toEqual({ kind })
  })

  it('createAgent for this session: a 201 without a credential is the service misbehaving', async () => {
    expect(await answering(201, { userId: AGENT }).client.createAgent({ name: 'R', color: 'areia' })).toEqual({ kind: 'unavailable' })
  })

  it('setPolicy: PUT /v1/org/policy { agents }', async () => {
    const { client, seen } = answering(200, { agents: 'admins' })
    expect(await client.setPolicy('admins')).toEqual({ kind: 'written' })
    expect(seen).toEqual([{ url: 'http://org.test/v1/org/policy', method: 'PUT', body: { agents: 'admins' } }])
  })

  it.each([
    [403, { error: 'forbidden' }, 'forbidden'],
    [400, { error: 'bad_request' }, 'rejected'],
    [502, { error: 'admin_unavailable' }, 'unavailable'],
    [503, {}, 'unavailable'],
  ])('setPolicy: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.setPolicy('members')).toEqual({ kind })
  })

  it('the deadline and the network fold into unavailable', async () => {
    for (const fetchFn of [hanging, net]) {
      const c = createPeopleClient({ baseUrl: 'http://org.test', token: 'tok', fetchFn, timeoutMs: 5 })
      expect(await c.setPolicy('members')).toEqual({ kind: 'unavailable' })
      expect(await c.createAgent({ name: 'R', color: 'areia', operator: B })).toEqual({ kind: 'unavailable' })
    }
  })
})

// The fake-client idiom of org-channel-people-changed.test.ts: wireEvents on a recording fake, then drive the
// captured handlers. `policy` is the content of the policy state in #all (undefined: no event).
function harness(opts: { policy?: Record<string, unknown>; sender?: string; joined?: boolean; people?: Partial<PeopleClient> } = {}) {
  let policy = opts.policy
  let sender = opts.sender ?? '@system:tayet.local'
  let joined = opts.joined ?? true
  const policyEvent = () => ({
    getType: () => POLICY,
    getStateKey: () => '',
    getContent: () => policy ?? {},
    getSender: () => sender,
    getRoomId: () => ORG,
  })
  const room = {
    roomId: ORG,
    getMyMembership: () => (joined ? 'join' : 'leave'),
    getCanonicalAlias: () => '#all:tayet.local',
    getMember: () => null,
    currentState: {
      roomId: ORG,
      getStateEvents: (type: string, key?: string) => {
        if (type === POLICY && key === '') return policy === undefined ? null : policyEvent()
        return key === undefined ? [] : null
      },
    },
  }
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const fakeClient = {
    on: (e: unknown, h: (...args: unknown[]) => void) => handlers.set(String(e), h),
    off: () => {},
    getUserId: () => ME,
    getRooms: () => [room],
    getRoom: (id: string) => (id === ORG ? room : null),
    getAccountData: () => undefined,
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = fakeClient
  ;(gateway as unknown as { people: Partial<PeopleClient> | undefined }).people = opts.people
  ;(gateway as unknown as { wireEvents: (c: unknown) => void }).wireEvents(fakeClient)
  const changed: string[] = []
  ;(gateway as unknown as { subscribe: (h: (e: DomainEvent) => void) => void }).subscribe((e) => {
    if (e.t === 'agentPolicy.changed') changed.push(e.policy)
  })
  return {
    gateway,
    changed,
    setSender: (value: string) => {
      sender = value
    },
    // The stream brings a policy event: the store moves first, as the SDK does, then RoomState.events fires.
    syncPolicy: (content: Record<string, unknown>) => {
      policy = content
      handlers.get('RoomState.events')!(policyEvent(), room.currentState, null)
    },
    join: () => {
      joined = true
      handlers.get('sync')!('SYNCING', null)
    },
  }
}

describe('the ACL over the policy (ADR-120 dec. 2; N1, N2)', () => {
  it.each([
    [undefined, 'members'],
    [{ agents: 'members' }, 'members'],
    [{ agents: 'admins' }, 'admins'],
    [{ agents: 'everyone' }, 'admins'],
    [{}, 'admins'],
    [{ agents: 'members', note: 'x' }, 'admins'],
  ])('getAgentPolicy: #all holds %j → %s', (policy, expected) => {
    expect(harness({ policy }).gateway.getAgentPolicy()).toBe(expected)
  })

  it.each([ME, '@system:other.test'])('getAgentPolicy: a policy from %s reads admins', (sender) => {
    expect(harness({ policy: { agents: 'members' }, sender }).gateway.getAgentPolicy()).toBe('admins')
  })

  it('agentPolicy.changed reports admins when the policy sender changes from system to a member', () => {
    const policy = { agents: 'members' }
    const h = harness({ policy })
    expect(h.gateway.getAgentPolicy()).toBe('members')
    h.syncPolicy(policy)
    h.setSender(ME)
    h.syncPolicy(policy)
    expect(h.changed).toEqual(['members', 'admins'])
  })

  it('a guest (no #all joined) always reads admins, with no event in the store or with members', () => {
    expect(harness({ joined: false }).gateway.getAgentPolicy()).toBe('admins')
    expect(harness({ joined: false, policy: { agents: 'members' } }).gateway.getAgentPolicy()).toBe('admins')
  })

  it('agentPolicy.changed follows the stream, only on a change of value', () => {
    const h = harness({ policy: { agents: 'members' } })
    h.syncPolicy({ agents: 'members' })
    expect(h.changed).toEqual(['members'])
    h.syncPolicy({ agents: 'members' })
    expect(h.changed).toEqual(['members'])
    h.syncPolicy({ agents: 'admins' })
    h.syncPolicy({ agents: 'members' })
    expect(h.changed).toEqual(['members', 'admins', 'members'])
  })

  it('#all appearing reports the policy it holds', () => {
    const h = harness({ joined: false, policy: { agents: 'members' } })
    expect(h.gateway.getAgentPolicy()).toBe('admins')
    h.join()
    expect(h.gateway.getAgentPolicy()).toBe('members')
    expect(h.changed).toEqual(['members'])
  })

  it('setAgentPolicy: on the 200 the value written is read back and reported at once, until the stream brings the event', async () => {
    const { client, seen } = answering(200, { agents: 'admins' })
    const h = harness({ policy: { agents: 'members' }, people: client })
    h.syncPolicy({ agents: 'members' })
    await h.gateway.setAgentPolicy('admins')
    expect(seen[0]).toEqual({ url: 'http://org.test/v1/org/policy', method: 'PUT', body: { agents: 'admins' } })
    // The store still holds members: the value written wins (the switch does not flip back).
    expect(h.gateway.getAgentPolicy()).toBe('admins')
    expect(h.changed).toEqual(['members', 'admins'])
    // The echo of the write: no second report.
    h.syncPolicy({ agents: 'admins' })
    expect(h.changed).toEqual(['members', 'admins'])
    // From then on the store rules: another admin's write moves it.
    h.syncPolicy({ agents: 'members' })
    expect(h.gateway.getAgentPolicy()).toBe('members')
    expect(h.changed).toEqual(['members', 'admins', 'members'])
  })

  it('a policy event from another sender clears the locally written policy', async () => {
    const h = harness({ policy: { agents: 'admins' }, people: answering(200, { agents: 'members' }).client })
    await h.gateway.setAgentPolicy('members')
    expect(h.gateway.getAgentPolicy()).toBe('members')
    h.setSender(ME)
    h.syncPolicy({ agents: 'members' })
    expect(h.gateway.getAgentPolicy()).toBe('admins')
  })

  it('setAgentPolicy: 403 closes the surface; 502 and the network are PeopleUnavailableError; 400 rejects; none reports', async () => {
    const denied = harness({ people: { ...answering(403).client, isAdmin: async () => true } })
    expect(await denied.gateway.isOrgAdmin()).toBe(true)
    await expect(denied.gateway.setAgentPolicy('admins')).rejects.toBeInstanceOf(OrgAccessDeniedError)
    expect(await denied.gateway.isOrgAdmin()).toBe(false)
    await expect(harness({ people: answering(502).client }).gateway.setAgentPolicy('admins')).rejects.toBeInstanceOf(PeopleUnavailableError)
    await expect(harness().gateway.setAgentPolicy('admins')).rejects.toBeInstanceOf(PeopleUnavailableError)
    await expect(harness({ people: answering(400).client }).gateway.setAgentPolicy('admins')).rejects.toThrow('Policy rejected')
    const failed = harness({ policy: { agents: 'members' }, people: answering(502).client })
    await failed.gateway.setAgentPolicy('admins').catch(() => undefined)
    expect(failed.gateway.getAgentPolicy()).toBe('members')
    expect(failed.changed).toEqual([])
  })
})

describe('the ACL over the create with an operator (ADR-120 dec. 1; N3)', () => {
  it('no operator, or this session itself: no `operator` in the body, and the credential comes back', async () => {
    for (const operator of [undefined, brandUserId(ME)]) {
      const { client, seen } = answering(201, { userId: AGENT, name: 'R', color: 'areia', token: 'mpt_x', deviceId: 'D' })
      expect(await harness({ people: client }).gateway.createAgent('R', 'areia', operator)).toEqual({ userId: brandUserId(AGENT), token: 'mpt_x' })
      expect(seen[0]!.body).toEqual({ name: 'R', color: 'areia' })
    }
  })

  it('someone else: the raw id in the body, and no credential', async () => {
    const { client, seen } = answering(201, { userId: AGENT, name: 'R', color: 'areia' })
    const made = await harness({ people: client }).gateway.createAgent('R', 'areia', brandUserId(B))
    expect(seen[0]!.body).toEqual({ name: 'R', color: 'areia', operator: B })
    expect(made).toEqual({ userId: brandUserId(AGENT) })
    expect('token' in made).toBe(false)
  })

  it('409 by reason; 403 policy keeps the surface; 403 without it closes', async () => {
    const op = brandUserId(B)
    await expect(harness({ people: answering(409, { reason: 'name_taken' }).client }).gateway.createAgent('R', 'areia', op)).rejects.toBeInstanceOf(
      NameInUseError,
    )
    await expect(harness({ people: answering(409, { reason: 'not_member' }).client }).gateway.createAgent('R', 'areia', op)).rejects.toBeInstanceOf(
      NotMemberError,
    )
    await expect(harness({ people: answering(409, { reason: 'x' }).client }).gateway.createAgent('R', 'areia', op)).rejects.toThrow('Agent rejected')
    const policy = harness({ people: { ...answering(403, { error: 'forbidden', reason: 'policy' }).client, isAdmin: async () => true } })
    expect(await policy.gateway.isOrgAdmin()).toBe(true)
    await expect(policy.gateway.createAgent('R', 'areia')).rejects.toBeInstanceOf(AgentPolicyError)
    expect(await policy.gateway.isOrgAdmin()).toBe(true)
    const denied = harness({ people: { ...answering(403, { error: 'forbidden' }).client, isAdmin: async () => true } })
    expect(await denied.gateway.isOrgAdmin()).toBe(true)
    await expect(denied.gateway.createAgent('R', 'areia', op)).rejects.toBeInstanceOf(OrgAccessDeniedError)
    expect(await denied.gateway.isOrgAdmin()).toBe(false)
  })
})
