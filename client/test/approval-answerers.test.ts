import { describe, it, expect, vi } from 'vitest'
import { EventStatus, MatrixEvent, RoomEvent, type IEvent } from 'matrix-js-sdk'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { ApprovalAggregator, type AnswerFact, type AnswerPage } from '../src/acl/internal/approval-state'
import {
  APPROVAL_BLOCK,
  APPROVAL_MSGTYPE,
  APPROVAL_RESPONSE_BLOCK,
  APPROVAL_RESPONSE_MSGTYPE,
  RESPONSE_REL_TYPE,
  type ApprovalCardFacts,
} from '@tayet/shared/internal'
import type { ApprovalState } from '@tayet/shared'
import type { AclTelemetry, DomainEvent, MessageId } from '../src/acl'

// A card that names the only people whose answer counts, in the client: the aggregator hands the list to
// the rule (an answer from anyone else neither resolves the card nor takes a place under needed), the
// translation carries it on the body, and the answer verb refuses the viewer who is not named. No stack:
// fake ports, and a fake client and room over real SDK events for the verb.

const ME = '@me:tayet.local'
const AGENT = '@a-abcdefghijkm:tayet.local'
const BOB = '@bob:tayet.local'
const CAROL = '@carol:tayet.local'
const DAVE = '@dave:tayet.local'
const ROOM_ID = '!room:tayet.local'
const CARD_ID = '$card:tayet.local'
const CARD = CARD_ID as unknown as MessageId

const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' as const },
  { id: 'reject', label: 'Recusar' },
]
const FACTS = (answerers: string[] | undefined, needed?: number): ApprovalCardFacts => ({
  options: OPTIONS,
  author: AGENT,
  closedAt: undefined,
  bornClosedAt: undefined,
  edited: false,
  ...(needed !== undefined && { needed }),
  ...(answerers !== undefined && { answerers }),
})
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
}
const fact = (eventId: string, sender: string, ts: number, option: string): AnswerFact => ({ eventId, sender, ts, decrypted: true, option })

function aggregator(pages: Record<string, AnswerPage>) {
  const fetchPage = vi.fn(async (_room: string, _card: string, from: string | undefined) => {
    const page = pages[from ?? 'start']
    if (!page) throw new Error('no page')
    return page
  })
  const changed = vi.fn()
  const agg = new ApprovalAggregator({
    fetchPage,
    fetchEditPage: vi.fn(async () => ({ edits: [] })),
    accounts: () => ({ custodian: '@cofre:tayet.local', systemAccount: '@sistema:tayet.local' }),
    changed,
    detach: (work) => void work,
  })
  return { agg, fetchPage, changed }
}

describe('ApprovalAggregator — a card that names who may answer', () => {
  it('an answer from outside the list is skipped; the read goes on to the named one, which resolves the card', async () => {
    const { agg, fetchPage } = aggregator({
      start: { answers: [fact('$r1', DAVE, 2000, 'approve')], next: 'p2' },
      p2: { answers: [fact('$r2', BOB, 3000, 'reject')] },
    })
    agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB, CAROL]))
    await flush()
    expect(fetchPage.mock.calls.map((c) => c[2])).toEqual([undefined, 'p2'])
    expect(agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB, CAROL]))).toEqual({ kind: 'answered', by: BOB, at: 3000, option: 'reject' })
  })

  it('a live answer from outside moves nothing; a live one from a named person resolves it', async () => {
    const { agg, changed } = aggregator({ start: { answers: [] } })
    agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB]))
    await flush()
    changed.mockClear()
    agg.noteAnswer(ROOM_ID, CARD_ID, fact('$r1', DAVE, 2000, 'approve'))
    expect(changed).not.toHaveBeenCalled()
    expect(agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB]))).toEqual({ kind: 'open' })
    agg.noteAnswer(ROOM_ID, CARD_ID, fact('$r2', BOB, 3000, 'approve'))
    expect(changed).toHaveBeenCalledWith(ROOM_ID, CARD_ID)
    expect(agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB]))).toEqual({ kind: 'answered', by: BOB, at: 3000, option: 'approve' })
  })

  it('with needed: a quorum among the named; an answer from outside takes no place', async () => {
    const { agg } = aggregator({
      start: { answers: [fact('$r1', BOB, 2000, 'approve'), fact('$r2', DAVE, 2500, 'approve'), fact('$r3', CAROL, 3000, 'reject')] },
    })
    agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB, CAROL], 2))
    await flush()
    expect(agg.stateFor(ROOM_ID, CARD_ID, FACTS([BOB, CAROL], 2))).toEqual({
      kind: 'multi',
      needed: 2,
      answers: [
        { by: BOB, at: 2000, option: 'approve' },
        { by: CAROL, at: 3000, option: 'reject' },
      ],
      closed: false,
    })
  })

  it('without the list the first person resolves it (unchanged)', async () => {
    const { agg } = aggregator({ start: { answers: [fact('$r1', DAVE, 2000, 'approve'), fact('$r2', BOB, 3000, 'reject')] } })
    agg.stateFor(ROOM_ID, CARD_ID, FACTS(undefined))
    await flush()
    expect(agg.stateFor(ROOM_ID, CARD_ID, FACTS(undefined))).toEqual({ kind: 'answered', by: DAVE, at: 2000, option: 'approve' })
  })
})

// ── The verb and the translation, through the gateway ───────────────────────────────────────────

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
type Handler = (...args: never[]) => void
type Deferred = { resolve: (v: { event_id: string }) => void; reject: (e: unknown) => void }

const cardRaw = (block: Record<string, unknown>): Partial<IEvent> => ({
  event_id: CARD_ID,
  room_id: ROOM_ID,
  sender: AGENT,
  type: 'm.room.message',
  origin_server_ts: 1000,
  content: { msgtype: APPROVAL_MSGTYPE, body: 'Publicar?', [APPROVAL_BLOCK]: { options: OPTIONS, ...block } },
})
const answerRaw = (id: string, sender: string, option: string, ts: number): Partial<IEvent> => ({
  event_id: id,
  room_id: ROOM_ID,
  sender,
  type: 'm.room.message',
  origin_server_ts: ts,
  content: { msgtype: APPROVAL_RESPONSE_MSGTYPE, body: option, [APPROVAL_RESPONSE_BLOCK]: { option }, 'm.relates_to': { rel_type: RESPONSE_REL_TYPE, event_id: CARD_ID } },
})

function harness(block: Record<string, unknown>) {
  const card = new MatrixEvent(cardRaw(block))
  const echoes: MatrixEvent[] = []
  const room = {
    roomId: ROOM_ID,
    getCanonicalAlias: () => null,
    getMyMembership: () => 'join',
    findEventById: (id: string) => (id === CARD_ID ? card : undefined),
    getThread: () => undefined,
    getLiveTimeline: () => ({ getEvents: () => [card, ...echoes], getPaginationToken: () => null }),
    relations: { getChildEventsForEvent: () => undefined },
    hasEncryptionStateEvent: () => false,
  }
  const handlers = new Map<string, Handler[]>()
  const onServer: Partial<IEvent>[] = []
  const fetchRelations = vi.fn(async (_room: string, _card: string, relType: string) => ({ chunk: relType === RESPONSE_REL_TYPE ? [...onServer] : [] }))
  const sends: Deferred[] = []
  const sendEvent = vi.fn(
    (_room: string, _type: string, content: unknown, txnId: string) =>
      new Promise<{ event_id: string }>((resolve, reject) => {
        const echo = new MatrixEvent({ event_id: `~${ROOM_ID}:${txnId}`, room_id: ROOM_ID, sender: ME, type: 'm.room.message', origin_server_ts: 5000, content: content as Record<string, unknown> })
        echo.setTxnId(txnId)
        echo.setStatus(EventStatus.SENDING)
        echoes.push(echo)
        sends.push({ resolve, reject })
      }),
  )
  let txn = 0
  const client = {
    getRooms: () => [room],
    getRoom: () => room,
    getCrypto: () => ({}),
    getUserId: () => ME,
    getAccountData: () => undefined,
    fetchRelations,
    getEventMapper: () => (raw: Partial<IEvent>) => new MatrixEvent(raw),
    decryptEventIfNeeded: vi.fn(async () => {}),
    fetchRoomEvent: vi.fn(async () => cardRaw(block)),
    makeTxnId: () => `txn${++txn}`,
    sendEvent,
    cancelPendingEvent: vi.fn(),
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
    for (const h of handlers.get(name) ?? []) (h as (...a: unknown[]) => void)(...args)
  }
  const timeline = (ev: unknown): void => fire(RoomEvent.Timeline as string, ev, room, false, false, { liveEvent: true })
  return { gateway, events, timeline, card, onServer, sends, sendEvent }
}

const lastCard = (events: DomainEvent[]) =>
  events.flatMap((e) => ((e.t === 'message.received' || e.t === 'message.edited') && e.message.id === CARD && e.message.body.kind === 'approval' ? [e.message.body] : [])).at(-1)
const lastState = (events: DomainEvent[]): ApprovalState | undefined => lastCard(events)?.state

async function shown(h: ReturnType<typeof harness>): Promise<void> {
  h.timeline(h.card)
  await flush()
}

describe('the translation — the list on the card', () => {
  it('the card carries the list as opaque person ids; a card without one has none', async () => {
    const named = harness({ answerers: [BOB, ME] })
    await shown(named)
    expect(lastCard(named.events)).toMatchObject({ kind: 'approval', answerers: [BOB, ME] })
    const plain = harness({})
    await shown(plain)
    expect(lastCard(plain.events)).not.toHaveProperty('answerers')
  })
})

describe('answerApproval — a card that names who may answer', () => {
  it('refused for the viewer who is not named, on an open card, with the guard of a card that no longer takes the answer', async () => {
    const h = harness({ answerers: [BOB, CAROL] })
    await shown(h)
    expect(lastState(h.events)).toEqual({ kind: 'open' })
    await expect(h.gateway.answerApproval(CARD, 'approve')).rejects.toThrow('approval card not open')
    expect(h.sendEvent).not.toHaveBeenCalled()
  })

  it('refused for the viewer who is not named, on a card with needed', async () => {
    const h = harness({ answerers: [BOB, CAROL], needed: 2 })
    await shown(h)
    await expect(h.gateway.answerApproval(CARD, 'approve')).rejects.toThrow('approval card not open')
    expect(h.sendEvent).not.toHaveBeenCalled()
  })

  it('the named viewer answers; an answer from outside before it changed nothing', async () => {
    const h = harness({ answerers: [ME, BOB] })
    await shown(h)
    h.timeline(new MatrixEvent(answerRaw('$dave', DAVE, 'reject', 2000)))
    expect(lastState(h.events)).toEqual({ kind: 'open' })
    const done = h.gateway.answerApproval(CARD, 'approve')
    expect(h.sendEvent).toHaveBeenCalledTimes(1)
    h.onServer.push(answerRaw('$dave', DAVE, 'reject', 2000), answerRaw('$mine', ME, 'approve', 3000))
    h.sends[0]!.resolve({ event_id: '$mine' })
    await done
    await flush()
    expect(lastState(h.events)).toEqual({ kind: 'answered', by: ME, at: 3000, option: 'approve' })
  })

  it('without the list any person answers (unchanged)', async () => {
    const h = harness({})
    await shown(h)
    void h.gateway.answerApproval(CARD, 'approve')
    expect(h.sendEvent).toHaveBeenCalledTimes(1)
  })
})
