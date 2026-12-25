import { describe, it, expect, vi } from 'vitest'
import { ClientEvent, MatrixEvent, RoomEvent, type IEvent } from 'matrix-js-sdk'
import { createReadSide, type ReadClient, type ReadFacade } from '../../src/core/read'
import { conversationToken, personToken } from '../../src/api/ids'
import { buildCardContent, buildCardEditContent, CARD_BLOCK, editToMessage, eventToMessage, type Ctx } from '@tayet/shared/internal'
import { approvalBlocksOf } from '../../src/core/cards'
import { approvalCoreWorld } from '../support/approval-core'
import { fakeStructured } from '../support/slack-structured'
import { call, createWorld, startSlack } from '../support/slack-world'
import { withholdMessages } from '../../src/api/edge'
import { dropInternal, isFallbackText } from '../../src/api/internal'
import { CONVERSATION_METHODS } from '../../src/api/slack/conversations'
import type { SlackCtx } from '../../src/api/slack/router'
import { richToMrkdwn } from '../../src/api/slack/mrkdwn'
import { slackEventsOf } from '../../src/api/slack/events'
import { slackMessage } from '../../src/api/slack/translate'
import type { ApiEvent, ApiMessage } from '../../src/api/contract'

// ADR-091 (A3-3): the read side's projection of an approval card — the request in `text`/`rich`, the
// options always; the state and the answer only on the agent's own card (through the bound view). An
// answer never becomes a line. `announce` reaches the listeners, held until the first one subscribes.
// No stack: a fake client over real SDK events.

const ME = '@a-aaaaaaaaaaaa:tayet.local'
const OTHER = '@a-bbbbbbbbbbbb:tayet.local'
const ALICE = '@alice:tayet.local'
const ROOM_ID = '!room:tayet.local'
const CONVERSATION = conversationToken(ROOM_ID, false)
const OPTIONS = [{ id: 'verify', label: 'Verificar', style: 'primary' }, { id: 'no', label: 'Não' }]

let n = 0
const card = (sender: string): Partial<IEvent> => {
  n += 1
  return {
    event_id: `$card${n}:tayet.local`,
    room_id: ROOM_ID,
    sender,
    type: 'm.room.message',
    origin_server_ts: 1000 + n,
    content: { msgtype: 'io.tayet.approval', body: 'Publicar?', format: 'org.matrix.custom.html', formatted_body: '<p><strong>Publicar?</strong></p>', 'io.tayet.approval': { options: OPTIONS } },
  }
}

function harness(chunk: Partial<IEvent>[] = [], replies: Partial<IEvent>[] = []) {
  const local = new Map(chunk.map((raw) => [raw.event_id, new MatrixEvent(raw)]))
  const room = {
    roomId: ROOM_ID,
    getMyMembership: () => 'join',
    getMembers: () => [],
    getMember: () => null,
    findEventById: (id: string) => local.get(id),
    hasEncryptionStateEvent: () => false,
    getThread: () => null,
    getLiveTimeline: () => ({ getEvents: () => [], getPaginationToken: () => 'older' }),
    relations: { getChildEventsForEvent: () => undefined },
    currentState: { getStateEvents: () => null },
  }
  const handlers = new Map<string, Array<(...a: unknown[]) => void>>()
  const client = {
    getUserId: () => ME,
    getRooms: () => [room],
    getRoom: () => room,
    getAccountData: () => undefined,
    getProfileInfo: () => Promise.resolve({}),
    decryptEventIfNeeded: async () => {},
    createMessagesRequest: () => Promise.resolve({ chunk, end: undefined }),
    relations: () => Promise.resolve({ events: [], nextBatch: null }),
    fetchRoomEvent: (_room: string, id: string) => {
      const ev = local.get(id)
      return ev === undefined ? Promise.reject(new Error('M_NOT_FOUND')) : Promise.resolve(ev.event)
    },
    fetchRelations: () => Promise.resolve({ chunk: replies }),
    timestampToEvent: () => Promise.reject(new Error('M_NOT_FOUND')),
    http: { authedRequest: () => Promise.resolve({}) },
    on: (name: string, h: (...a: unknown[]) => void) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
    off: () => {},
  } as unknown as ReadClient
  const side = createReadSide(client, () => {})
  const view = vi.fn((_room: string, _event: string, options: readonly { id: string; label: string }[], own: boolean) =>
    Promise.resolve(own ? { options: [...options], state: 'answered' as const, answer: { option: 'verify', by: personToken(ALICE), at: 7 } } : { options: [...options] }),
  )
  side.bindApprovals(view)
  const fire = (name: string, ...args: unknown[]): void => {
    for (const h of handlers.get(name) ?? []) h(...args)
  }
  fire(ClientEvent.Sync, 'PREPARED')
  const timeline = (ev: MatrixEvent): void => fire(RoomEvent.Timeline, ev, room, false, false, { liveEvent: true })
  return { side, view, timeline }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0))
}

describe('read side — approval cards (A3-3)', () => {
  it('another agent’s card: the request in text/rich and the options, no state; the view is asked with own=false', async () => {
    const { side, view, timeline } = harness()
    const events: ApiEvent[] = []
    side.facade.subscribe((e) => events.push(e))
    timeline(new MatrixEvent(card(OTHER)))
    await settle()
    expect(events).toHaveLength(1)
    const e = events[0]
    if (e?.type !== 'message.received') throw new Error('expected message.received')
    expect(e.message.text).toBe('Publicar?')
    expect(e.message.rich).toEqual([{ t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'Publicar?' }] }] }])
    expect(e.message.approval).toEqual({ options: OPTIONS })
    expect(view.mock.calls[0]?.[3]).toBe(false)
  })

  it('the agent’s own card in a listing carries the state and the answer (person as a token)', async () => {
    const { side } = harness([card(ME)])
    const page = await side.facade.messages(CONVERSATION, {})
    expect(page.messages[0]?.approval).toEqual({ options: OPTIONS, state: 'answered', answer: { option: 'verify', by: personToken(ALICE), at: 7 } })
    expect(JSON.stringify(page)).not.toMatch(/@alice|\$card/)
  })

  it('an answer to a card is no line, read or not', async () => {
    const { side, timeline } = harness()
    const events: ApiEvent[] = []
    side.facade.subscribe((e) => events.push(e))
    timeline(
      new MatrixEvent({
        event_id: '$ans:tayet.local',
        room_id: ROOM_ID,
        sender: ALICE,
        type: 'm.room.message',
        origin_server_ts: 5000,
        content: { msgtype: 'io.tayet.approval.response', body: 'Verificar', 'io.tayet.approval.response': { option: 'verify' }, 'm.relates_to': { rel_type: 'io.tayet.response', event_id: '$card1:tayet.local' } },
      }),
    )
    await settle()
    expect(events).toEqual([])
  })

  it('announce: held until the first listener, then delivered in order; later ones go straight through', () => {
    const { side } = harness()
    const a: ApiEvent = { type: 'approval.answered', conversation: CONVERSATION, id: '1.000001', option: 'verify', by: 'UAAAAAAAAAA', at: 1 }
    const b: ApiEvent = { ...a, id: '1.000002' }
    side.announce(a)
    side.announce(b)
    const seen: ApiEvent[] = []
    side.facade.subscribe((e) => seen.push(e))
    side.announce({ ...a, id: '1.000003' })
    expect(seen.map((e) => (e.type === 'approval.answered' ? e.id : ''))).toEqual(['1.000001', '1.000002', '1.000003'])
  })
})

// ADR-104 (Aprovadores 2): a card that declares `needed` — the read side hands it to the view, and with no
// state readable the options come with `needed` alone (I3).
describe('read side — a card that asks for several answers (ADR-104)', () => {
  const multiCard = (sender: string, needed: unknown = 3): Partial<IEvent> => {
    n += 1
    return {
      event_id: `$multi${n}:tayet.local`,
      room_id: ROOM_ID,
      sender,
      type: 'm.room.message',
      origin_server_ts: 2000 + n,
      content: { msgtype: 'io.tayet.approval', body: 'Publicar?', 'io.tayet.approval': { options: OPTIONS, needed } },
    }
  }

  it('the own card: `needed` reaches the view, and its projection (answers, state) comes out with the person as a token', async () => {
    const { side, view } = harness([multiCard(ME)])
    const projected = { options: OPTIONS, needed: 3, answers: [{ option: 'verify', by: personToken(ALICE), at: 7 }, { by: personToken(ALICE), at: 8 }], state: 'open' as const }
    view.mockImplementationOnce(() => Promise.resolve(projected as never))
    const page = await side.facade.messages(CONVERSATION, {})
    expect(view.mock.calls[0]?.[3]).toBe(true)
    expect((view.mock.calls[0] as unknown[] | undefined)?.[4]).toBe(3)
    expect(page.messages[0]?.approval).toEqual(projected)
    expect(JSON.stringify(page)).not.toMatch(/@alice|\$multi/)
  })

  it('another agent’s card: the view is asked with own=false and `needed`; a state that cannot be read leaves options and `needed`', async () => {
    const { side, view } = harness([multiCard(OTHER)])
    view.mockImplementationOnce(() => Promise.reject(new Error('down')))
    const page = await side.facade.messages(CONVERSATION, {})
    expect(view.mock.calls[0]?.[3]).toBe(false)
    expect((view.mock.calls[0] as unknown[] | undefined)?.[4]).toBe(3)
    expect(page.messages[0]?.approval).toEqual({ options: OPTIONS, needed: 3 })
  })

  it('a card without the declaration: the view gets no `needed` (unchanged)', async () => {
    const { side, view } = harness([card(ME)])
    await side.facade.messages(CONVERSATION, {})
    expect((view.mock.calls[0] as unknown[] | undefined)?.[4]).toBeUndefined()
  })
})

// A card that names who may answer it: the read side hands the list to the view (account ids in), and with
// no state readable the options come with the list as person tokens.
describe('read side — a card that names who may answer', () => {
  const namedCard = (sender: string, answerers: unknown): Partial<IEvent> => {
    n += 1
    return {
      event_id: `$named${n}:tayet.local`,
      room_id: ROOM_ID,
      sender,
      type: 'm.room.message',
      origin_server_ts: 3000 + n,
      content: { msgtype: 'io.tayet.approval', body: 'Publicar?', 'io.tayet.approval': { options: OPTIONS, answerers } },
    }
  }

  it('the own card: the list reaches the view', async () => {
    const { side, view } = harness([namedCard(ME, [ALICE])])
    await side.facade.messages(CONVERSATION, {})
    expect((view.mock.calls[0] as unknown[] | undefined)?.[5]).toEqual([ALICE])
  })

  it('a state that cannot be read leaves the options and the list as person tokens, no account id', async () => {
    const { side, view } = harness([namedCard(OTHER, [ALICE])])
    view.mockImplementationOnce(() => Promise.reject(new Error('down')))
    const page = await side.facade.messages(CONVERSATION, {})
    expect(page.messages[0]?.approval).toEqual({ options: OPTIONS, answerers: [personToken(ALICE)] })
    expect(JSON.stringify(page)).not.toMatch(/@alice/)
  })

  it('a card without the list: the view gets none (unchanged)', async () => {
    const { side, view } = harness([card(ME)])
    await side.facade.messages(CONVERSATION, {})
    expect((view.mock.calls[0] as unknown[] | undefined)?.[5]).toBeUndefined()
  })
})

describe('messages with structured blocks', () => {
  const structured = (text: string, heading: string) => buildCardContent(text, [{ kind: 'header', text: heading }])
  const root = () => ({ ...card(OTHER), content: structured('Build', 'Summary') })
  const history = (read: ReadFacade) =>
    CONVERSATION_METHODS['conversations.history']!({ channel: CONVERSATION }, {
      read, me: () => read.me(), listing: <T>(page: T) => withholdMessages(page).body, baseUrl: () => null,
    } as unknown as SlackCtx)
  const view = { me: personToken(ME), text: (m: ApiMessage) => richToMrkdwn(m.text, m.rich, [], { person: () => undefined }), reaction: (emoji: string) => emoji, base: null }

  it('lists card and thread blocks and gives an invalid card only its fallback', async () => {
    const top = root()
    const invalid = { ...card(OTHER), content: { ...structured('Fallback', 'Broken'), [CARD_BLOCK]: { blocks: [{ type: 'unknown' }] } } }
    const reply = { ...card(OTHER), content: { ...structured('Details', 'Logs'), 'm.relates_to': { rel_type: 'm.thread', event_id: top.event_id } } }
    const { side } = harness([top, invalid], [reply])
    const page = await side.facade.messages(CONVERSATION, {})
    const topMessage = page.messages.find((m) => m.text === 'Build')!
    expect(topMessage.blocks).toEqual([{ type: 'header', text: 'Summary' }])
    expect(page.messages.find((m) => m.text === 'Fallback')).not.toHaveProperty('blocks')
    const thread = await side.facade.messages(CONVERSATION, { thread: topMessage.id })
    expect(thread.messages).toMatchObject([{ text: 'Details', thread: topMessage.id, blocks: [{ type: 'header', text: 'Logs' }] }])
  })

  it('includes blocks in received and edited events; Slack history and events add them and change nothing else', async () => {
    const initial = root()
    const { side, timeline } = harness([initial])
    const events: ApiEvent[] = []
    side.facade.subscribe((event) => events.push(event))
    timeline(new MatrixEvent(initial))
    timeline(new MatrixEvent({ ...card(OTHER), content: buildCardEditContent('Done', [{ kind: 'header', text: 'Result' }], initial.event_id!) }))
    await settle()
    expect(events).toMatchObject([
      { type: 'message.received', message: { blocks: [{ type: 'header', text: 'Summary' }] } },
      { type: 'message.edited', message: { blocks: [{ type: 'header', text: 'Result' }] } },
    ])
    const read = { ...side.facade, conversation: () => ({ id: CONVERSATION, name: 'Build', kind: 'public' as const, memberCount: 2 }) }
    const plain = {
      ...read,
      messages: async () => {
        const page = await read.messages(CONVERSATION, {})
        return { messages: page.messages.map((m) => ({ ...m, blocks: undefined })) }
      },
    }
    const slackHeader = (text: string) => [{ type: 'header', text: { type: 'plain_text', text } }]
    const listed = (await history(plain)).messages as Record<string, unknown>[]
    expect(listed[0]).not.toHaveProperty('blocks')
    expect((await history(read)).messages).toEqual([{ ...listed[0], blocks: slackHeader('Summary') }])
    const me = await read.me()
    for (const [i, event] of events.entries()) {
      if (event.type !== 'message.received' && event.type !== 'message.edited') throw new Error('expected a message')
      const { blocks, ...withoutBlocks } = event.message
      expect(blocks).toBeDefined()
      const expected = slackHeader(i === 0 ? 'Summary' : 'Result')
      expect(slackMessage(event.message, view)).toEqual({ ...slackMessage(withoutBlocks, view), blocks: expected })
      const entry = { id: '1', seq: 1, at: 1000, event }
      const [got] = slackEventsOf(entry, me, read.bot(), view, read) as unknown as Record<string, unknown>[]
      const [bare] = slackEventsOf({ ...entry, event: { ...event, message: withoutBlocks } }, me, read.bot(), view, read) as unknown as Record<string, unknown>[]
      expect(got).toEqual(i === 0 ? { ...bare, blocks: expected } : { ...bare, message: { ...(bare?.message as object), blocks: expected } })
    }
  })

  it('marks a card and a request whose stored blocks cannot be read, and only them; the mark never leaves the API', async () => {
    const broken = { blocks: [{ type: 'unknown' }] }
    const request = (block: Record<string, unknown>) => ({ ...card(OTHER), content: { msgtype: 'io.tayet.approval', body: 'Publicar?', 'io.tayet.approval': { options: OPTIONS, ...block } } })
    const { side } = harness([{ ...card(OTHER), content: { ...structured('Fallback', 'x'), [CARD_BLOCK]: broken } }, request(broken), request({}), root()])
    const { messages } = await side.facade.messages(CONVERSATION, {})
    const marks = messages.map((m) => [m.text, 'blocksUnread' in m, isFallbackText(m)])
    expect(marks).toHaveLength(4)
    expect(marks).toEqual(expect.arrayContaining([['Fallback', true, true], ['Publicar?', true, true], ['Publicar?', false, false], ['Build', false, true]]))
    expect(JSON.stringify(dropInternal(messages))).not.toContain('blocksUnread')
    expect(JSON.stringify(await history(side.facade))).not.toContain('blocksUnread')
  })

  it('withholds the Slack history fallback when a finding is confined to blocks', async () => {
    const { side } = harness([{ ...card(OTHER), content: structured('Build', '@alice:tayet.local') }])
    const result = await history(side.facade)
    expect(result.messages).toMatchObject([{ text: '' }])
  })

  it('a request with blocks as the sidecar writes it: the closed request’s message.edited carries them; the changed mark follows an edit of the blocks only, not a close', async () => {
    const DEPLOY = approvalBlocksOf([{ type: 'header', text: 'Deploy 42' }], false)
    const NEXT = approvalBlocksOf([{ type: 'header', text: 'Deploy 43' }], false)
    const created = await approvalCoreWorld()
    await created.core.facade.request(created.conversation, { text: 'Publicar?', options: OPTIONS as never, blocks: DEPLOY })
    const original = (created.jobs[0] as { content: Record<string, unknown> }).content
    await created.cleanup()
    const initial = { ...card(ME), content: original }
    const id = initial.event_id as string
    const w = await approvalCoreWorld({ events: [{ id, original }] })
    // The same text with new blocks: only the blocks change.
    await w.core.facade.edit(w.conversation, w.tsOf(id), { text: 'Publicar?', blocks: NEXT })
    await w.core.facade.close(w.conversation, w.tsOf(id))
    await w.cleanup()
    const [edited, closed] = w.jobs.map((job, i) => new MatrixEvent({
      event_id: `$e${i}:tayet.local`, room_id: ROOM_ID, sender: ME, type: 'm.room.message', origin_server_ts: 5000 + i,
      content: (job as { content: Record<string, unknown> }).content,
    })) as [MatrixEvent, MatrixEvent]
    // The domain body: the mark after the edit of the blocks only (the text stays), none after the close.
    const ctx: Ctx = { mode: 'strict', isDm: () => false, telemetry: { untranslated: () => {} } }
    const target = (replacement: MatrixEvent): MatrixEvent => {
      const ev = new MatrixEvent({ ...initial, unsigned: { 'm.relations': { 'm.replace': replacement.event } } })
      ev.makeReplaced(replacement)
      return ev
    }
    expect(edited.getContent()['m.new_content']).toMatchObject({ body: 'Publicar?' })
    expect(eventToMessage(target(edited), { ...ctx, editsFor: () => [edited] })?.body).toMatchObject({ kind: 'approval', changedAt: 5000 })
    expect(editToMessage(edited, id, ctx, target(edited)).body).toMatchObject({ changedAt: 5000 })
    expect(eventToMessage(target(closed), { ...ctx, editsFor: () => [edited, closed] })?.body).not.toHaveProperty('changedAt')
    expect(editToMessage(closed, id, ctx, target(closed)).body).not.toHaveProperty('changedAt')
    // The projection: the message.edited of the close carries the blocks the close repeated, and no rich.
    const { side, timeline } = harness([initial])
    const events: ApiEvent[] = []
    side.facade.subscribe((e) => events.push(e))
    timeline(closed)
    await settle()
    const e = events.find((x) => x.type === 'message.edited')
    if (e?.type !== 'message.edited') throw new Error('expected message.edited')
    expect(e.message).toMatchObject({ text: 'Publicar?', blocks: [{ type: 'header', text: 'Deploy 43' }], approval: { options: OPTIONS } })
    expect(e.message).not.toHaveProperty('rich')
  })

  it('a request with blocks posted on the Slack layer: two people of one name and who may answer come first in the text, on the answer and on the read; the blocks have names only', async () => {
    const [ANA, OTHER_ANA, BOB] = ['@ana:tayet.local', '@ana2:tayet.local', '@bob:tayet.local']
    const tokens = [ANA, OTHER_ANA, BOB].map(personToken)
    const world = createWorld()
    world.read.person = (id) => ({ id, name: id === tokens[2] ? 'Bob' : 'Ana', kind: 'member' })
    const w = await approvalCoreWorld({ conversation: CONVERSATION, joined: [ANA, OTHER_ANA, BOB], tokenOf: personToken })
    const slack = await startSlack({ world, approvals: w.core.facade, cards: fakeStructured(world) })
    try {
      const res = await call(slack.client(), 'chat.postMessage', {
        channel: CONVERSATION,
        text: `<@${tokens[0]}>, fale com @Ana`,
        blocks: [
          { type: 'section', fields: [{ type: 'mrkdwn', text: `<@${tokens[1]}>` }] },
          { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Sim' }, action_id: 'sim' }] },
        ],
        metadata: { event_type: 'approval', event_payload: { approvers: [tokens[2]] } },
      })
      const expected = {
        text: `<@${tokens[0]}> <@${tokens[1]}> <@${tokens[2]}> @Ana, fale com @Ana`,
        blocks: [{ type: 'section', fields: [{ type: 'mrkdwn', text: '@Ana' }] }],
      }
      expect(res.message).toMatchObject(expected)
      // What was sent, as the read side projects it.
      const { content } = w.jobs[0] as { content: Record<string, unknown> }
      const { side } = harness([{ ...card(ME), content }])
      expect((await history(side.facade)).messages).toMatchObject([expected])
    } finally {
      await slack.close()
      await w.cleanup()
    }
  })

  it('uses the plain fallback in Slack for an approval with blocks', async () => {
    const approval = card(OTHER)
    const withBlocks = { ...approval, content: { ...approval.content, 'io.tayet.approval': {
      options: OPTIONS, blocks: [{ type: 'header', text: 'Summary' }],
    } } }
    const { side } = harness([withBlocks])
    const m = (await side.facade.messages(CONVERSATION, {})).messages[0]!
    expect(m).toMatchObject({ text: 'Publicar?', blocks: [{ type: 'header', text: 'Summary' }], approval: { options: OPTIONS } })
    expect(m).not.toHaveProperty('rich')
    expect((await history(side.facade)).messages).toMatchObject([{ text: 'Publicar?' }])
  })
})
