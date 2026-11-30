import { describe, it, expect } from 'vitest'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { createPeopleClient, type PeopleClient } from '../src/acl/internal/escrow-client'
import { brandChannelId, brandUserId } from '@tayet/shared/internal'
import { AgentBusyError, NotMemberError, NotOperatorError, OperatesAgentsError, OrgAccessDeniedError, PeopleUnavailableError } from '../src/acl'
import type { AclTelemetry } from '../src/acl'

// ADR-120 (Proposto), PLANO-ADMIN 2a-2 (P1, P2, P3): the org client's agent reads and verbs, outcome by outcome,
// and the ACL over them — the operator read from #all, the domain errors, the 403 that closes the surface.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@me:tayet.local'
const AGENT = '@a-abcdefgh2345:tayet.local'
const ORPHAN = '@a-zyxwvuts2345:tayet.local'
const B = '@u-bbbbbbbbbbbb:tayet.local'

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
const slow = (fetchFn: typeof fetch) => createPeopleClient({ baseUrl: 'http://org.test', token: 'tok', fetchFn, timeoutMs: 5 })

describe('createPeopleClient — agents (ADR-120)', () => {
  it('remove: no body without a choice; the choice is the DELETE body', async () => {
    const plain = answering(200, { removed: true })
    expect(await plain.client.remove(B)).toEqual({ kind: 'removed' })
    expect(plain.seen).toEqual([{ url: `http://org.test/v1/people/${encodeURIComponent(B)}`, method: 'DELETE' }])
    const along = answering(200, { removed: true })
    await along.client.remove(B, { agents: 'remove' })
    expect(along.seen[0]!.body).toEqual({ agents: 'remove' })
    const moved = answering(200, { removed: true })
    await moved.client.remove(B, { agents: 'transfer', to: ME })
    expect(moved.seen[0]!.body).toEqual({ agents: 'transfer', to: ME })
  })

  it.each([
    [409, { reason: 'operates_agents', agents: 2 }, 'operates_agents'],
    [409, { reason: 'not_member', userId: B }, 'not_member'],
    [409, { reason: 'last_admin', userId: B }, 'rejected'],
    [409, { reason: 'something_new' }, 'rejected'],
    [403, { error: 'forbidden' }, 'forbidden'],
    [404, { error: 'not_found' }, 'rejected'],
    [502, { error: 'partial' }, 'unavailable'],
  ])('remove: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.remove(B, { agents: 'remove' })).toEqual({ kind })
  })

  it('orgAgents: GET /v1/org/agents; 200 brings the rows', async () => {
    const rows = [{ userId: AGENT, conversations: 3, orphan: false }]
    const { client, seen } = answering(200, { agents: rows })
    expect(await client.orgAgents()).toEqual({ kind: 'agents', agents: rows })
    expect(seen).toEqual([{ url: 'http://org.test/v1/org/agents', method: 'GET' }])
  })

  it('ownAgents: GET /v1/agents/mine; 200 brings the rows', async () => {
    const rows = [{ userId: AGENT, conversations: 0, needsCredential: true }]
    const { client, seen } = answering(200, { agents: rows })
    expect(await client.ownAgents()).toEqual({ kind: 'agents', agents: rows })
    expect(seen).toEqual([{ url: 'http://org.test/v1/agents/mine', method: 'GET' }])
  })

  it.each([
    [403, { error: 'forbidden' }, 'forbidden'],
    [400, {}, 'rejected'],
    [502, {}, 'unavailable'],
    [200, {}, 'unavailable'],
    [200, { agents: [{ userId: AGENT, conversations: -1, orphan: false }] }, 'unavailable'],
    [200, { agents: [{ userId: AGENT, conversations: 1 }] }, 'unavailable'],
  ])('orgAgents: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.orgAgents()).toEqual({ kind })
  })

  it.each([
    [502, {}, 'unavailable'],
    [200, { agents: [{ userId: AGENT, conversations: 1, needsCredential: 'yes' }] }, 'unavailable'],
    [400, {}, 'rejected'],
  ])('ownAgents: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.ownAgents()).toEqual({ kind })
  })

  it('previewTransfer: GET with `to` in the query; transfer: POST { to }', async () => {
    const preview = answering(200, { stays: 2, leaves: 1 })
    expect(await preview.client.previewTransfer(AGENT, B)).toEqual({ kind: 'counts', stays: 2, leaves: 1 })
    expect(preview.seen).toEqual([
      { url: `http://org.test/v1/agents/${encodeURIComponent(AGENT)}/transfer?to=${encodeURIComponent(B)}`, method: 'GET' },
    ])
    const move = answering(200, { stays: 2, leaves: 1 })
    expect(await move.client.transfer(AGENT, B)).toEqual({ kind: 'counts', stays: 2, leaves: 1 })
    expect(move.seen).toEqual([{ url: `http://org.test/v1/agents/${encodeURIComponent(AGENT)}/transfer`, method: 'POST', body: { to: B } }])
  })

  it.each([
    [409, { reason: 'not_member', userId: B }, 'not_member'],
    [409, { reason: 'same_operator' }, 'rejected'],
    [409, { reason: 'something_new' }, 'rejected'],
    [403, { error: 'forbidden' }, 'forbidden'],
    [404, { error: 'not_found' }, 'rejected'],
    [502, { error: 'partial', step: 'revoke' }, 'unavailable'],
    [200, { stays: 1 }, 'unavailable'],
  ])('previewTransfer and transfer: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.previewTransfer(AGENT, B)).toEqual({ kind })
    expect(await answering(status, body).client.transfer(AGENT, B)).toEqual({ kind })
  })

  it('the deadline and the network fold into unavailable on every read and verb', async () => {
    for (const fetchFn of [hanging, net]) {
      const c = slow(fetchFn)
      expect(await c.orgAgents()).toEqual({ kind: 'unavailable' })
      expect(await c.ownAgents()).toEqual({ kind: 'unavailable' })
      expect(await c.previewTransfer(AGENT, B)).toEqual({ kind: 'unavailable' })
      expect(await c.transfer(AGENT, B)).toEqual({ kind: 'unavailable' })
      expect(await c.remove(B, { agents: 'remove' })).toEqual({ kind: 'unavailable' })
    }
  })
})

// The ACL over the client: #all holds the operator of each agent (a localpart, written by `system`).
function gatewayWith(orgState: Record<string, Record<string, unknown>>, people: Partial<PeopleClient>): MatrixGateway {
  const ev = (key: string, content: Record<string, unknown>) => ({ getStateKey: () => key, getContent: () => content })
  const org = {
    roomId: '!org:tayet.local',
    getMyMembership: () => 'join',
    getCanonicalAlias: () => '#all:tayet.local',
    getMember: () => null,
    currentState: {
      getStateEvents: (type: string, key?: string) => {
        if (type !== 'io.tayet.member') return key === undefined ? [] : null
        if (key === undefined) return Object.entries(orgState).map(([k, c]) => ev(k, c))
        return orgState[key] ? ev(key, orgState[key]) : null
      },
    },
  }
  const client = { getUserId: () => ME, getRooms: () => [org], getRoom: () => org }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = client
  ;(gateway as unknown as { people: Partial<PeopleClient> }).people = people
  return gateway
}

describe('the ACL over the agent verbs (ADR-120)', () => {
  const state = {
    [AGENT.slice(1)]: { kind: 'agent', name: 'Relatórios', operator: 'u-bbbbbbbbbbbb', color: 'malva' },
    [ORPHAN.slice(1)]: { kind: 'agent', name: 'Conciliação' },
  }

  it('getOrgAgents: the operator comes from #all; without one it is absent', async () => {
    const { client } = answering(200, {
      agents: [
        { userId: AGENT, conversations: 3, orphan: false },
        { userId: ORPHAN, conversations: 0, orphan: true },
      ],
    })
    expect(await gatewayWith(state, client).getOrgAgents()).toEqual([
      { agent: brandUserId(AGENT), operator: brandUserId(B), conversations: 3, orphan: false },
      { agent: brandUserId(ORPHAN), conversations: 0, orphan: true },
    ])
  })

  it('getOrgAgents: 403 → OrgAccessDeniedError and isOrgAdmin turns false; 502 → PeopleUnavailableError', async () => {
    const gateway = gatewayWith(state, { ...answering(403).client, isAdmin: async () => true })
    await expect(gateway.getOrgAgents()).rejects.toBeInstanceOf(OrgAccessDeniedError)
    expect(await gateway.isOrgAdmin()).toBe(false)
    await expect(gatewayWith(state, answering(502).client).getOrgAgents()).rejects.toBeInstanceOf(PeopleUnavailableError)
  })

  it('getOwnAgents: branded rows; a failure is PeopleUnavailableError', async () => {
    const { client } = answering(200, { agents: [{ userId: AGENT, conversations: 2, needsCredential: true }] })
    expect(await gatewayWith(state, client).getOwnAgents()).toEqual([{ agent: brandUserId(AGENT), conversations: 2, needsCredential: true }])
    await expect(gatewayWith(state, answering(502).client).getOwnAgents()).rejects.toBeInstanceOf(PeopleUnavailableError)
  })

  it('previewAgentTransfer and transferAgent: counts; not_member → NotMemberError; same_operator rejects; 403 closes', async () => {
    const counts = { stays: 4, leaves: 2 }
    expect(await gatewayWith(state, answering(200, counts).client).previewAgentTransfer(brandUserId(AGENT), brandUserId(B))).toEqual(counts)
    expect(await gatewayWith(state, answering(200, counts).client).transferAgent(brandUserId(AGENT), brandUserId(B))).toEqual(counts)
    await expect(
      gatewayWith(state, answering(409, { reason: 'not_member' }).client).transferAgent(brandUserId(AGENT), brandUserId(B)),
    ).rejects.toBeInstanceOf(NotMemberError)
    const same = gatewayWith(state, answering(409, { reason: 'same_operator' }).client).transferAgent(brandUserId(AGENT), brandUserId(B))
    await expect(same).rejects.toThrow('Transfer rejected')
    await expect(gatewayWith(state, answering(403).client).previewAgentTransfer(brandUserId(AGENT), brandUserId(B))).rejects.toBeInstanceOf(
      OrgAccessDeniedError,
    )
    await expect(gatewayWith(state, answering(502).client).transferAgent(brandUserId(AGENT), brandUserId(B))).rejects.toBeInstanceOf(
      PeopleUnavailableError,
    )
  })

  it('removePerson: the choice reaches the body with the raw id; the 409s become domain errors', async () => {
    const moved = answering(200, { removed: true })
    await gatewayWith(state, moved.client).removePerson(brandUserId(B), { kind: 'transfer', to: brandUserId(ME) })
    expect(moved.seen[0]!.body).toEqual({ agents: 'transfer', to: ME })
    const along = answering(200, { removed: true })
    await gatewayWith(state, along.client).removePerson(brandUserId(B), { kind: 'remove' })
    expect(along.seen[0]!.body).toEqual({ agents: 'remove' })
    await expect(
      gatewayWith(state, answering(409, { reason: 'operates_agents', agents: 1 }).client).removePerson(brandUserId(B)),
    ).rejects.toBeInstanceOf(OperatesAgentsError)
    await expect(
      gatewayWith(state, answering(409, { reason: 'not_member' }).client).removePerson(brandUserId(B), { kind: 'transfer', to: brandUserId(B) }),
    ).rejects.toBeInstanceOf(NotMemberError)
  })
})

// PLANO-ADMIN §8.19 X1: the operator's read of the agent's conversations and the single exit (ADR-120 dec. 10).
const ROOM = '!r1:tayet.local'
const ROWS = [
  { id: ROOM, kind: 'channel', name: 'Projeto' },
  { id: '!r2:tayet.local', kind: 'group', members: [{ userId: ME, name: 'Eu' }, { userId: B, name: 'Bruno' }], others: 3 },
  { id: '!r3:tayet.local', kind: 'direct', members: [{ userId: B, name: 'Bruno' }] },
]

describe('createPeopleClient — the operator and the agent conversations (X1)', () => {
  it('agentConversations: GET /v1/agents/:id/conversations; 200 brings the rows as they are', async () => {
    const { client, seen } = answering(200, { conversations: ROWS })
    expect(await client.agentConversations(AGENT)).toEqual({ kind: 'conversations', conversations: ROWS })
    expect(seen).toEqual([{ url: `http://org.test/v1/agents/${encodeURIComponent(AGENT)}/conversations`, method: 'GET' }])
  })

  it.each([
    [403, { error: 'forbidden' }, 'forbidden'],
    [400, {}, 'rejected'],
    [404, {}, 'rejected'],
    [502, { error: 'admin_unavailable' }, 'unavailable'],
    [200, {}, 'unavailable'],
    [200, { conversations: [{ id: ROOM, kind: 'space' }] }, 'unavailable'],
    [200, { conversations: [{ id: 7, kind: 'channel' }] }, 'unavailable'],
    [200, { conversations: [{ id: ROOM, kind: 'group', name: 3 }] }, 'unavailable'],
    [200, { conversations: [{ id: ROOM, kind: 'group', members: [{ userId: B }] }] }, 'unavailable'],
    [200, { conversations: [{ id: ROOM, kind: 'group', members: [], others: -1 }] }, 'unavailable'],
  ])('agentConversations: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.agentConversations(AGENT)).toEqual({ kind })
  })

  it('leaveConversation: DELETE with both ids URL-encoded and no body; 200 and 404 both mean left', async () => {
    const ok = answering(200, { left: true })
    expect(await ok.client.leaveConversation(AGENT, ROOM)).toEqual({ kind: 'left' })
    expect(ok.seen).toEqual([
      { url: `http://org.test/v1/agents/${encodeURIComponent(AGENT)}/conversations/${encodeURIComponent(ROOM)}`, method: 'DELETE' },
    ])
    expect(await answering(404, { error: 'not_found' }).client.leaveConversation(AGENT, ROOM)).toEqual({ kind: 'left' })
  })

  it.each([
    [409, { reason: 'busy' }, 'busy'],
    [409, { reason: 'something_new' }, 'rejected'],
    [403, { error: 'forbidden' }, 'forbidden'],
    [400, { error: 'bad_request' }, 'rejected'],
    [502, { error: 'partial', step: 'leave' }, 'unavailable'],
    [502, { error: 'partial', step: 'session' }, 'unavailable'],
  ])('leaveConversation: %i %j → %s', async (status, body, kind) => {
    expect(await answering(status, body).client.leaveConversation(AGENT, ROOM)).toEqual({ kind })
  })

  it('the deadline and the network fold into unavailable on both', async () => {
    for (const fetchFn of [hanging, net]) {
      const c = slow(fetchFn)
      expect(await c.agentConversations(AGENT)).toEqual({ kind: 'unavailable' })
      expect(await c.leaveConversation(AGENT, ROOM)).toEqual({ kind: 'unavailable' })
    }
  })
})

describe('the ACL over the operator verbs (X1)', () => {
  const state = { [AGENT.slice(1)]: { kind: 'agent', name: 'Relatórios', operator: 'me', color: 'malva' } }

  it('getAgentConversations: branded ids; members with `self` for this session; no field that did not come', async () => {
    const { client } = answering(200, { conversations: ROWS })
    expect(await gatewayWith(state, client).getAgentConversations(brandUserId(AGENT))).toEqual([
      { id: brandChannelId(ROOM), kind: 'channel', name: 'Projeto' },
      {
        id: brandChannelId('!r2:tayet.local'),
        kind: 'group',
        members: [
          { user: brandUserId(ME), name: 'Eu', self: true },
          { user: brandUserId(B), name: 'Bruno', self: false },
        ],
        others: 3,
      },
      { id: brandChannelId('!r3:tayet.local'), kind: 'direct', members: [{ user: brandUserId(B), name: 'Bruno', self: false }] },
    ])
  })

  it('403 → NotOperatorError on both verbs, and isOrgAdmin does not change', async () => {
    const gateway = gatewayWith(state, { ...answering(403, { error: 'forbidden' }).client, isAdmin: async () => true })
    await expect(gateway.getAgentConversations(brandUserId(AGENT))).rejects.toBeInstanceOf(NotOperatorError)
    await expect(gateway.removeAgentFromConversation(brandUserId(AGENT), brandChannelId(ROOM))).rejects.toBeInstanceOf(NotOperatorError)
    expect(await gateway.isOrgAdmin()).toBe(true)
    const member = gatewayWith(state, { ...answering(403, { error: 'forbidden' }).client, isAdmin: async () => false })
    await expect(member.getAgentConversations(brandUserId(AGENT))).rejects.toBeInstanceOf(NotOperatorError)
    expect(await member.isOrgAdmin()).toBe(false)
  })

  it('removeAgentFromConversation: the raw ids reach the route; 200 and 404 resolve; busy → AgentBusyError; 502 → PeopleUnavailableError', async () => {
    const ok = answering(200, { left: true })
    await expect(gatewayWith(state, ok.client).removeAgentFromConversation(brandUserId(AGENT), brandChannelId(ROOM))).resolves.toBeUndefined()
    expect(ok.seen[0]!.url).toBe(`http://org.test/v1/agents/${encodeURIComponent(AGENT)}/conversations/${encodeURIComponent(ROOM)}`)
    await expect(
      gatewayWith(state, answering(404).client).removeAgentFromConversation(brandUserId(AGENT), brandChannelId(ROOM)),
    ).resolves.toBeUndefined()
    await expect(
      gatewayWith(state, answering(409, { reason: 'busy' }).client).removeAgentFromConversation(brandUserId(AGENT), brandChannelId(ROOM)),
    ).rejects.toBeInstanceOf(AgentBusyError)
    await expect(
      gatewayWith(state, answering(502, { error: 'partial', step: 'leave' }).client).removeAgentFromConversation(
        brandUserId(AGENT),
        brandChannelId(ROOM),
      ),
    ).rejects.toBeInstanceOf(PeopleUnavailableError)
    await expect(gatewayWith(state, answering(502).client).getAgentConversations(brandUserId(AGENT))).rejects.toBeInstanceOf(
      PeopleUnavailableError,
    )
  })

  it('without the service both are PeopleUnavailableError', async () => {
    const gateway = gatewayWith(state, {})
    ;(gateway as unknown as { people: undefined }).people = undefined
    await expect(gateway.getAgentConversations(brandUserId(AGENT))).rejects.toBeInstanceOf(PeopleUnavailableError)
    await expect(gateway.removeAgentFromConversation(brandUserId(AGENT), brandChannelId(ROOM))).rejects.toBeInstanceOf(PeopleUnavailableError)
  })
})
