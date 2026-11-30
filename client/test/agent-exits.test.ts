import { describe, it, expect } from 'vitest'
import { MatrixEvent, RoomEvent, RoomStateEvent, type IEvent } from 'matrix-js-sdk'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { AgentExitStore, exitRecordOf, type MemberEventView } from '../src/acl/internal/agent-exits'
import { brandChannelId, brandUserId } from '@tayet/shared/internal'
import { findProtocolLeaks } from '@tayet/shared/leak-scan'
import type { AclTelemetry, AgentExit, DomainEvent } from '../src/acl'

// ADR-120 (Proposto) dec. 9; PLANO-ADMIN §8.13 M1, M2, P7, P10: the agent exits the ACL keeps per conversation.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@u-leitoraxyz22:tayet.local'
const OPERATOR = '@u-operadorxyz2:tayet.local'
const OTHER = '@u-outrapessoa2:tayet.local'
const AGENT = '@a-abcdefgh2345:tayet.local'
const ADMIN = '@u-adminxyzabc2:tayet.local'
const ORG = '!org:tayet.local'
const ROOM = '!room:tayet.local'
const CHANNEL = brandChannelId(ROOM)

const isAgent = (mxid: string): boolean => mxid.startsWith('@a-')

const view = (over: Partial<MemberEventView> = {}): MemberEventView => ({
  id: '$exit',
  type: 'm.room.member',
  sender: AGENT,
  stateKey: AGENT,
  ts: 1000,
  content: { membership: 'leave', 'io.tayet.exit': { code: 'transfer', person: OPERATOR } },
  prevContent: { membership: 'join', displayname: 'Relatórios' },
  ...over,
})

describe('exitRecordOf — which membership event draws a line (P7, M2, S3, W2)', () => {
  it('the agent leaving by itself with a known code and its name: a record', () => {
    expect(exitRecordOf(view(), isAgent)).toEqual({ id: '$exit', at: 1000, agent: AGENT, name: 'Relatórios', code: 'transfer', person: OPERATOR })
  })

  it('a kick by someone else, even with the field: nothing (S3)', () => {
    expect(exitRecordOf(view({ sender: ADMIN }), isAgent)).toBeUndefined()
  })

  it('an unknown code, a field that is not an object, no field: nothing (W2)', () => {
    expect(exitRecordOf(view({ content: { membership: 'leave', 'io.tayet.exit': { code: 'vacation' } } }), isAgent)).toBeUndefined()
    expect(exitRecordOf(view({ content: { membership: 'leave', 'io.tayet.exit': 'transfer' } }), isAgent)).toBeUndefined()
    expect(exitRecordOf(view({ content: { membership: 'leave' } }), isAgent)).toBeUndefined()
  })

  it('a refused invite (the previous content was an invite): nothing (P7)', () => {
    expect(exitRecordOf(view({ prevContent: { membership: 'invite', displayname: 'Relatórios' } }), isAgent)).toBeUndefined()
  })

  it('no name in the previous content, or a blank one: nothing (M2)', () => {
    expect(exitRecordOf(view({ prevContent: { membership: 'join' } }), isAgent)).toBeUndefined()
    expect(exitRecordOf(view({ prevContent: { membership: 'join', displayname: '  ' } }), isAgent)).toBeUndefined()
  })

  it('a person leaving, a join, another event type: nothing', () => {
    expect(exitRecordOf(view({ sender: OTHER, stateKey: OTHER }), isAgent)).toBeUndefined()
    expect(exitRecordOf(view({ content: { membership: 'join', 'io.tayet.exit': { code: 'transfer' } } }), isAgent)).toBeUndefined()
    expect(exitRecordOf(view({ type: 'm.room.message' }), isAgent)).toBeUndefined()
  })

  it('removal never keeps a person; the name is trimmed', () => {
    const record = exitRecordOf(
      view({ content: { membership: 'leave', 'io.tayet.exit': { code: 'removal', person: OPERATOR } }, prevContent: { membership: 'join', displayname: ' Relatórios ' } }),
      isAgent,
    )
    expect(record).toEqual({ id: '$exit', at: 1000, agent: AGENT, name: 'Relatórios', code: 'removal' })
  })
})

describe('AgentExitStore', () => {
  it('by event id, in time order, per conversation; roomsWith and clear', () => {
    const store = new AgentExitStore()
    const a = exitRecordOf(view({ id: '$b', ts: 2000 }), isAgent)!
    const b = exitRecordOf(view({ id: '$a', ts: 1000 }), isAgent)!
    expect(store.note(ROOM, a)).toBe(true)
    expect(store.note(ROOM, a)).toBe(false)
    store.note(ROOM, b)
    expect(store.list(ROOM).map((r) => r.id)).toEqual(['$a', '$b'])
    expect(store.roomsWith(AGENT)).toEqual([ROOM])
    expect(store.roomsWith(OTHER)).toEqual([])
    store.clear()
    expect(store.list(ROOM)).toEqual([])
  })
})

// ── the gateway: the guard on the live tail and on every page of the main timeline, the person resolved at read
// time against #all, and the list sent again when the operator changes there.

type Handler = (...a: unknown[]) => void

const exitRaw = (id: string, ts: number, exit: unknown, prev: Record<string, unknown> = { membership: 'join', displayname: 'Relatórios' }, sender = AGENT): Partial<IEvent> => ({
  event_id: id,
  type: 'm.room.member',
  sender,
  state_key: AGENT,
  origin_server_ts: ts,
  room_id: ROOM,
  content: { membership: 'leave', 'io.tayet.exit': exit },
  unsigned: { prev_content: prev },
})

function harness(opts: { guest?: boolean; operator?: string; tombstone?: boolean } = {}) {
  const orgState: Record<string, Record<string, unknown>> = {
    [AGENT.slice(1)]: { kind: 'agent', name: 'Relatórios', operator: (opts.operator ?? OPERATOR).slice(1).split(':')[0], color: 'ardosia', ...(opts.tombstone && { removed: true }) },
    [OPERATOR.slice(1)]: { kind: 'member', name: 'Rae Operadora' },
  }
  const stateEv = (key: string) => ({ getStateKey: () => key, getContent: () => orgState[key] ?? {}, getType: () => 'io.tayet.member' })
  const org = {
    roomId: ORG,
    getMyMembership: () => 'join',
    getCanonicalAlias: () => '#all:tayet.local',
    getMember: () => null,
    getMembers: () => [],
    currentState: {
      getStateEvents: (type: string, key?: string) => {
        if (type !== 'io.tayet.member') return key === undefined ? [] : null
        if (key === undefined) return Object.keys(orgState).map(stateEv)
        return orgState[key] ? stateEv(key) : null
      },
    },
  }
  let live: MatrixEvent[] = []
  let token: string | null = null
  const room = {
    roomId: ROOM,
    getMyMembership: () => 'join',
    getCanonicalAlias: () => null,
    getMember: () => null,
    getLiveTimeline: () => ({ getEvents: () => live, getPaginationToken: () => token }),
    currentState: { getStateEvents: () => null },
  }
  const rooms = opts.guest ? [room] : [org, room]
  const handlers = new Map<string, Handler[]>()
  const client = {
    getRooms: () => rooms,
    getRoom: (id: string) => rooms.find((r) => r.roomId === id) ?? null,
    getUserId: () => ME,
    getAccountData: () => undefined,
    decryptEventIfNeeded: async () => {},
    on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
    off: () => {},
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  const g = gateway as unknown as { client: unknown; live: boolean; wireEvents(c: unknown): void }
  g.client = client
  g.wireEvents(client)
  g.live = true
  const events: DomainEvent[] = []
  gateway.subscribe((e) => events.push(e))
  const fire = (name: string, ...args: unknown[]): void => {
    for (const h of handlers.get(name) ?? []) h(...args)
  }
  return {
    gateway,
    events,
    setLive: (raws: Partial<IEvent>[]) => (live = raws.map((r) => new MatrixEvent(r))),
    setToken: (t: string) => (token = t),
    timeline: (raw: Partial<IEvent>) => fire(RoomEvent.Timeline as string, new MatrixEvent(raw), room, false, false, { liveEvent: true }),
    setOperator: (operator: string) => {
      orgState[AGENT.slice(1)] = { ...orgState[AGENT.slice(1)], operator: operator.slice(1).split(':')[0] }
      const ev = new MatrixEvent({ type: 'io.tayet.member', state_key: AGENT.slice(1), room_id: ORG, content: orgState[AGENT.slice(1)] })
      fire(RoomStateEvent.Events as string, ev, { roomId: ORG }, null)
    },
  }
}

const changed = (events: DomainEvent[]): AgentExit[][] => events.flatMap((e) => (e.t === 'agentExits.changed' ? [e.exits] : []))

describe('gateway — listAgentExits and agentExits.changed', () => {
  it('a member reads the live window: the person is the current operator, with the agent as it was and its colour', async () => {
    const h = harness()
    h.setLive([exitRaw('$t', 1000, { code: 'transfer', person: OPERATOR })])
    const [exit] = await h.gateway.listAgentExits(CHANNEL)
    expect(exit).toEqual({
      id: '$t',
      at: 1000,
      agent: brandUserId(AGENT),
      agentAt: { name: 'Relatórios', color: 'ardosia' },
      code: 'transfer',
      person: brandUserId(OPERATOR),
      byYou: false,
    })
  })

  it('a person who is not the current operator: no person (S4)', async () => {
    const h = harness()
    h.setLive([exitRaw('$t', 1000, { code: 'transfer', person: OTHER })])
    const [exit] = await h.gateway.listAgentExits(CHANNEL)
    expect(exit!.person).toBeUndefined()
  })

  it('a guest (no #all): never a person, no colour', async () => {
    const h = harness({ guest: true })
    h.setLive([exitRaw('$t', 1000, { code: 'transfer', person: OPERATOR })])
    const [exit] = await h.gateway.listAgentExits(CHANNEL)
    expect(exit!.person).toBeUndefined()
    expect(exit!.agentAt).toEqual({ name: 'Relatórios' })
  })

  it('the operator code: "byYou" only when the person is this session (P10)', async () => {
    const mine = harness({ operator: ME })
    mine.setLive([exitRaw('$o', 1000, { code: 'operator', person: ME })])
    expect((await mine.gateway.listAgentExits(CHANNEL))[0]).toMatchObject({ code: 'operator', person: brandUserId(ME), byYou: true })
    const theirs = harness()
    theirs.setLive([exitRaw('$o', 1000, { code: 'operator', person: OPERATOR })])
    expect((await theirs.gateway.listAgentExits(CHANNEL))[0]).toMatchObject({ code: 'operator', person: brandUserId(OPERATOR), byYou: false })
    // The transfer to this session is not "you took it out".
    const transfer = harness({ operator: ME })
    transfer.setLive([exitRaw('$t', 1000, { code: 'transfer', person: ME })])
    expect((await transfer.gateway.listAgentExits(CHANNEL))[0]).toMatchObject({ code: 'transfer', byYou: false })
  })

  it('the removed agent: no person and the default colour (no colour from a tombstone)', async () => {
    const h = harness({ tombstone: true })
    h.setLive([exitRaw('$r', 1000, { code: 'removal' })])
    const [exit] = await h.gateway.listAgentExits(CHANNEL)
    expect(exit).toMatchObject({ code: 'removal', agentAt: { name: 'Relatórios' } })
    expect(exit!.agentAt.color).toBeUndefined()
    expect(exit!.person).toBeUndefined()
  })

  it('the live tail: one agentExits.changed on the channel with the whole list, never a message', async () => {
    const h = harness()
    const onChannel: DomainEvent[] = []
    h.gateway.subscribeChannel(CHANNEL, (e) => onChannel.push(e))
    h.timeline(exitRaw('$t', 1000, { code: 'transfer', person: OPERATOR }))
    h.timeline(exitRaw('$t', 1000, { code: 'transfer', person: OPERATOR }))
    expect(changed(onChannel)).toHaveLength(1)
    expect(changed(onChannel)[0]!.map((e) => e.id)).toEqual(['$t'])
    expect(h.events.filter((e) => e.t === 'message.received' || e.t === 'channel.changed')).toEqual([])
  })

  it('the live tail: a kick by someone else, an unknown code, a refused invite and no name draw nothing', () => {
    const h = harness()
    h.timeline(exitRaw('$k', 1000, { code: 'transfer', person: OPERATOR }, undefined, ADMIN))
    h.timeline(exitRaw('$u', 1001, { code: 'vacation' }))
    h.timeline(exitRaw('$i', 1002, { code: 'removal' }, { membership: 'invite', displayname: 'Relatórios' }))
    h.timeline(exitRaw('$n', 1003, { code: 'removal' }, { membership: 'join' }))
    expect(changed(h.events)).toEqual([])
  })

  it('the operator changes in #all: the list goes out again, and the person drops when it is no longer the operator', async () => {
    const h = harness()
    h.timeline(exitRaw('$t', 1000, { code: 'transfer', person: OPERATOR }))
    expect(changed(h.events).at(-1)![0]!.person).toBe(brandUserId(OPERATOR))
    h.setOperator(OTHER)
    const last = changed(h.events)
    expect(last).toHaveLength(2)
    expect(last[1]![0]!.person).toBeUndefined()
    expect((await h.gateway.listAgentExits(CHANNEL))[0]!.person).toBeUndefined()
  })

  it('a change in #all of an agent with no exit here sends nothing', () => {
    const h = harness()
    h.setOperator(OTHER)
    expect(changed(h.events)).toEqual([])
  })

  it('the cursor page feeds the guard too', async () => {
    const h = harness()
    const g = h.gateway as unknown as { require(): unknown; client: { createMessagesRequest?: unknown } }
    g.client.createMessagesRequest = async () => ({ chunk: [exitRaw('$old', 500, { code: 'removal' })], end: 'tok' })
    await h.gateway.getTimeline(CHANNEL, { cursor: 'x' as never })
    expect((await h.gateway.listAgentExits(CHANNEL)).map((e) => e.id)).toEqual(['$old'])
  })

  it('the first read fill page (a room whose join this session saw) feeds the guard too', async () => {
    const h = harness()
    h.setToken('tok')
    const g = h.gateway as unknown as { joinsSeen: Set<string>; client: { http?: unknown } }
    g.joinsSeen.add(ROOM)
    g.client.http = { authedRequest: async () => ({ chunk: [exitRaw('$fill', 400, { code: 'removal' })], end: 'tok2' }) }
    await h.gateway.getTimeline(CHANNEL)
    expect((await h.gateway.listAgentExits(CHANNEL)).map((e) => e.id)).toEqual(['$fill'])
  })

  it('no protocol id in the domain record but the branded ones', async () => {
    const h = harness()
    h.setLive([exitRaw('$t', 1000, { code: 'transfer', person: OPERATOR })])
    const exits = await h.gateway.listAgentExits(CHANNEL)
    expect(Object.keys(exits[0]!).sort()).toEqual(['agent', 'agentAt', 'at', 'byYou', 'code', 'id', 'person'])
    expect(findProtocolLeaks(exits[0]!.agentAt)).toEqual([])
  })
})
