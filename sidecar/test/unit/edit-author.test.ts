import { describe, it, expect, vi } from 'vitest'
import { ClientEvent, MatrixEvent, RoomEvent, type IEvent } from 'matrix-js-sdk'
import { createReadFacade, type ReadClient } from '../../src/core/read'
import { conversationToken, messageTs } from '../../src/api/ids'
import type { ApiEvent } from '../../src/api/contract'

// An edit applies only when it comes from the author of the message it targets (§0 da A3, blocker
// 0.2): the live path emits no `message.edited` for another member's edit (and logs it without any
// protocol id), and the two reads — a listing page and one message — show the original when the
// server bundles a forged edit. No stack: a fake client over real SDK events.

const ME = '@a-aaaaaaaaaaaa:tayet.local'
const ALICE = '@alice:tayet.local'
const MALLORY = '@mallory:tayet.local'
const ROOM_ID = '!room:tayet.local'
const TARGET_ID = '$target:tayet.local'
const CONVERSATION = conversationToken(ROOM_ID, false)

let n = 0
function raw(content: object, extra: Partial<IEvent> = {}): Partial<IEvent> {
  n += 1
  return { event_id: `$e${n}:tayet.local`, room_id: ROOM_ID, sender: ALICE, type: 'm.room.message', origin_server_ts: 1000 + n, content, ...extra }
}
const targetRaw = (): Partial<IEvent> => raw({ msgtype: 'm.text', body: 'original' }, { event_id: TARGET_ID, origin_server_ts: 500 })
const editRaw = (sender: string, body: string, target = TARGET_ID): Partial<IEvent> =>
  raw(
    { msgtype: 'm.text', body: `* ${body}`, 'm.new_content': { msgtype: 'm.text', body }, 'm.relates_to': { rel_type: 'm.replace', event_id: target } },
    { sender },
  )

type Handler = (...args: unknown[]) => void

function harness(opts: { roomHoldsTarget?: boolean; chunk?: Partial<IEvent>[]; fetched?: Partial<IEvent>; reaction?: MatrixEvent; target?: Partial<IEvent> } = {}) {
  const target = new MatrixEvent(opts.target ?? targetRaw())
  const holds = opts.roomHoldsTarget ?? true
  const reaction = opts.reaction
  const edits = new Map<string, MatrixEvent[]>()
  const room = {
    roomId: ROOM_ID,
    getMyMembership: () => 'join',
    getMembers: () => [],
    getMember: () => null,
    findEventById: (id: string) => (holds && id === TARGET_ID ? target : undefined),
    getThread: () => null,
    getLiveTimeline: () => ({ getEvents: () => [], getPaginationToken: () => 'older' }),
    relations: {
      getChildEventsForEvent: (id: string, relationType: string, eventType: string) => {
        if (relationType === 'm.replace' && eventType === 'm.room.message') {
          return { getRelations: () => edits.get(id) ?? [] }
        }
        if (id === TARGET_ID && relationType === 'm.annotation' && eventType === 'm.reaction' && reaction) {
          return { getSortedAnnotationsByKey: () => [['👍', new Set([reaction])]] }
        }
        return undefined
      },
    },
    currentState: { getStateEvents: () => null },
  }
  const handlers = new Map<string, Handler[]>()
  const fetched = opts.fetched ?? target.event
  const client = {
    getUserId: () => ME,
    getRooms: () => [room],
    getRoom: () => room,
    getAccountData: () => undefined,
    getProfileInfo: () => Promise.resolve({}),
    decryptEventIfNeeded: async () => {},
    createMessagesRequest: () => Promise.resolve({ chunk: opts.chunk ?? [], end: undefined }),
    relations: () => Promise.resolve({ events: [], nextBatch: null }),
    fetchRoomEvent: vi.fn(async (_roomId: string, id: string) => (id === fetched.event_id ? fetched : Promise.reject(new Error('M_NOT_FOUND')))),
    timestampToEvent: () => Promise.resolve({ event_id: fetched.event_id as string, origin_server_ts: fetched.origin_server_ts as number }),
    http: { authedRequest: () => Promise.resolve({}) },
    on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
    off: () => {},
  } as unknown as ReadClient
  const logs: Record<string, unknown>[] = []
  const facade = createReadFacade(client, (line) => logs.push(line))
  const fire = (name: string, ...args: unknown[]): void => {
    for (const h of handlers.get(name) ?? []) h(...args)
  }
  fire(ClientEvent.Sync, 'PREPARED')
  const events: ApiEvent[] = []
  facade.subscribe((e) => events.push(e))
  const timeline = (ev: MatrixEvent): void => fire(RoomEvent.Timeline, ev, room, false, false, { liveEvent: true })
  return { facade, events, logs, timeline, client, target, edits }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0))
}

describe('sidecar live edit — only the author edits', () => {
  it('another member’s edit emits no message.edited and logs it without ids; the author’s edit applies', async () => {
    const { events, logs, timeline } = harness()
    timeline(new MatrixEvent(editRaw(MALLORY, 'forged')))
    await settle()
    expect(events).toEqual([])
    expect(logs).toContainEqual({ evt: 'edit-ignored', reason: 'not-author' })
    expect(JSON.stringify(logs)).not.toMatch(/[$!@]/)

    timeline(new MatrixEvent(editRaw(ALICE, 'fixed')))
    await settle()
    expect(events.map((e) => e.type)).toEqual(['message.edited'])
    const e = events[0]
    if (e?.type === 'message.edited') expect([e.message.id, e.message.text]).toEqual([messageTs(500, TARGET_ID), 'fixed'])
  })

  it('projects the target’s existing reaction in message.edited', async () => {
    const reaction = new MatrixEvent(raw(
      { 'm.relates_to': { rel_type: 'm.annotation', event_id: TARGET_ID, key: '👍' } },
      { type: 'm.reaction', sender: ME },
    ))
    const { events, timeline } = harness({ reaction })

    timeline(new MatrixEvent(editRaw(ALICE, 'fixed')))
    await settle()

    expect(events.flatMap((e) => e.type === 'message.edited' ? [e.message.reactions] : [])).toEqual([
      [{ emoji: '👍', count: 1, mine: true }],
    ])
  })

  it('a target the room does not hold: its sender is read from the server before the edit applies', async () => {
    const { events, logs, timeline, client } = harness({ roomHoldsTarget: false })
    timeline(new MatrixEvent(editRaw(MALLORY, 'forged')))
    await settle()
    expect(events).toEqual([])
    expect(logs).toContainEqual({ evt: 'edit-ignored', reason: 'not-author' })

    timeline(new MatrixEvent(editRaw(ALICE, 'fixed')))
    await settle()
    expect(events.map((e) => e.type)).toEqual(['message.edited'])
    expect(client.fetchRoomEvent).toHaveBeenCalledWith(ROOM_ID, TARGET_ID)
  })
})

describe('sidecar reads — the server-bundled edit is checked too', () => {
  it('listing page: a forged bundled edit leaves the original; the author’s bundled edit shows', async () => {
    const forgedTarget = raw({ msgtype: 'm.text', body: 'kept' })
    forgedTarget.unsigned = { 'm.relations': { 'm.replace': editRaw(MALLORY, 'forged', forgedTarget.event_id) } }
    const legitTarget = raw({ msgtype: 'm.text', body: 'old' })
    legitTarget.unsigned = { 'm.relations': { 'm.replace': editRaw(ALICE, 'new', legitTarget.event_id) } }
    const { facade } = harness({ chunk: [legitTarget, forgedTarget] })

    const page = await facade.messages(CONVERSATION, {})

    expect(page.messages.map((m) => [m.text, m.editedAt !== undefined])).toEqual([
      ['new', true],
      ['kept', false],
    ])
  })

  it('one message: a forged bundled edit leaves the original', async () => {
    const fetched = targetRaw()
    fetched.unsigned = { 'm.relations': { 'm.replace': editRaw(MALLORY, 'forged') } }
    const { facade } = harness({ roomHoldsTarget: false, fetched })

    const m = await facade.message(CONVERSATION, messageTs(500, TARGET_ID))

    expect([m.text, m.editedAt]).toEqual(['original', undefined])
  })

  it('one message: the author’s bundled edit shows', async () => {
    const fetched = targetRaw()
    fetched.unsigned = { 'm.relations': { 'm.replace': editRaw(ALICE, 'fixed') } }
    const { facade } = harness({ roomHoldsTarget: false, fetched })

    const m = await facade.message(CONVERSATION, messageTs(500, TARGET_ID))

    expect([m.text, m.editedAt !== undefined]).toEqual(['fixed', true])
  })
})

const liveEdit = (id: string, ts: number): MatrixEvent =>
  new MatrixEvent({ ...editRaw(ALICE, id), event_id: id, origin_server_ts: ts })

const editedTexts = (events: ApiEvent[]) =>
  events.flatMap((e) => e.type === 'message.edited' ? [e.message.text] : [])

describe('sidecar edit ordering', () => {
  it.each([
    { ids: ['$z', '$a'], times: [3000, 2000], expected: ['$z'] },
    { ids: ['$a', '$z'], times: [2000, 3000], expected: ['$a', '$z'] },
    { ids: ['$z', '$a'], times: [2000, 2000], expected: ['$z'] },
    { ids: ['$a', '$z'], times: [2000, 2000], expected: ['$a', '$z'] },
  ])('streams $expected for $ids at $times', async ({ ids, times, expected }) => {
    const h = harness()
    const edits: MatrixEvent[] = []
    h.edits.set(TARGET_ID, edits)
    for (const [index, id] of ids.entries()) {
      const edit = liveEdit(id, times[index]!)
      h.timeline(edit)
      await settle()
      edits.push(edit)
    }
    expect(editedTexts(h.events)).toEqual(expected)
    expect(h.logs.filter((line) => line.evt === 'edit-ignored')).toEqual(
      expected.length === 1 ? [{ evt: 'edit-ignored', reason: 'older' }] : [],
    )
  })

  it('compares an applied bundle even when it is absent from the room relations', async () => {
    const h = harness()
    h.target.makeReplaced(liveEdit('$z', 3000))
    h.timeline(liveEdit('$a', 2000))
    await settle()
    expect(h.events).toEqual([])
    expect(h.logs.filter((line) => line.evt === 'edit-ignored')).toEqual([{ evt: 'edit-ignored', reason: 'older' }])
  })

  it.each([2000, 4000])('retries a failed encrypted replacement dated %i through the same gate', async (ts) => {
    const h = harness()
    const rawEdit = { ...editRaw(ALICE, 'late'), origin_server_ts: ts }
    const edit = new MatrixEvent({
      ...rawEdit, type: 'm.room.encrypted', content: { 'm.relates_to': rawEdit.content!['m.relates_to'] },
    })
    const decryptEvent = vi.fn()
      .mockRejectedValueOnce(new Error('missing key'))
      .mockRejectedValueOnce(new Error('still missing key'))
      .mockResolvedValueOnce({ clearEvent: rawEdit })
    const crypto = { decryptEvent } as unknown as Parameters<MatrixEvent['attemptDecryption']>[0]
    await edit.attemptDecryption(crypto)
    h.timeline(edit)
    await settle()
    expect(h.events).toEqual([])

    const clear = liveEdit('$readable', 3000)
    h.timeline(clear)
    await settle()
    h.edits.set(TARGET_ID, [clear])
    await edit.attemptDecryption(crypto)
    await settle()
    expect(editedTexts(h.events)).toEqual(['$readable'])

    await edit.attemptDecryption(crypto)
    await settle()
    expect(editedTexts(h.events)).toEqual(ts > 3000 ? ['$readable', 'late'] : ['$readable'])
    expect(h.logs.filter((line) => line.evt === 'edit-ignored')).toEqual(
      ts > 3000 ? [] : [{ evt: 'edit-ignored', reason: 'older' }],
    )
  })

  it('uses room replacements for in-memory messages and the server bundle for raw history', async () => {
    const bundled = { ...editRaw(ALICE, 'bundled'), origin_server_ts: 2000 }
    const row = { ...targetRaw(), unsigned: { 'm.relations': { 'm.replace': bundled } } }
    const h = harness({ chunk: [row] })
    h.target.makeReplaced(new MatrixEvent(bundled))
    h.edits.set(TARGET_ID, [liveEdit('$room', 3000)])

    const local = await h.facade.message(CONVERSATION, messageTs(500, TARGET_ID))
    expect([local.text, local.editedAt]).toEqual(['$room', 3000])
    const page = await h.facade.messages(CONVERSATION, {})
    expect(page.messages.map((message) => [message.text, message.editedAt])).toEqual([['bundled', 2000]])
  })
})

const agent = '@a-abcdefgh2345:tayet.local'
const cardType = 'io.tayet.card'

it.each([
  [cardType, 'm.text'],
  ['m.text', cardType],
  [cardType, 'io.tayet.approval'],
])('logs kind and drops a live change from %s to %s for both local and fetched targets', async (before, after) => {
  for (const roomHoldsTarget of [true, false]) {
    const target = { ...targetRaw(), sender: agent, content: { msgtype: before, body: 'Original' } }
    const { timeline, logs, events } = harness({ roomHoldsTarget, target })
    const edit = editRaw(agent, 'Rejected')
    timeline(new MatrixEvent({ ...edit, content: { ...edit.content, 'm.new_content': { msgtype: after, body: 'Rejected' } } }))
    await settle()
    expect(events).toEqual([])
    expect(logs).toContainEqual({ evt: 'edit-ignored', reason: 'kind' })
  }
})

it('projects a card fallback and accepts an eligible edit for a target outside the room window', async () => {
  const target = { ...targetRaw(), sender: agent, content: { msgtype: cardType, body: 'Original' } }
  const { timeline, events } = harness({ roomHoldsTarget: false, target })
  timeline(new MatrixEvent(target))
  const edit = editRaw(agent, 'Updated')
  timeline(new MatrixEvent({ ...edit, content: { ...edit.content, 'm.new_content': { msgtype: cardType, body: 'Updated' } } }))
  await settle()
  expect(events.flatMap((ev) => ev.type === 'message.received' || ev.type === 'message.edited'
    ? [{ type: ev.type, text: ev.message.text, unsupported: ev.message.unsupported }]
    : [])).toEqual([
    { type: 'message.received', text: 'Original', unsupported: undefined },
    { type: 'message.edited', text: 'Updated', unsupported: undefined },
  ])
})

it.each([
  [cardType, 'm.text'],
  ['m.text', cardType],
  [cardType, 'io.tayet.approval'],
])('reads past an ineligible applied or bundled replacement from %s to %s', async (before, after) => {
  const target = { ...targetRaw(), sender: agent, content: { msgtype: before, body: 'Original' } }
  const edit = editRaw(agent, 'Rejected')
  const replacement = { ...edit, content: { ...edit.content, 'm.new_content': { msgtype: after, body: 'Rejected' } } }
  const bundled = { ...target, unsigned: { 'm.relations': { 'm.replace': replacement } } }
  const h = harness({ target, chunk: [bundled] })
  h.target.makeReplaced(new MatrixEvent(replacement))

  const [local, history] = await Promise.all([
    h.facade.message(CONVERSATION, messageTs(500, TARGET_ID)),
    h.facade.messages(CONVERSATION, {}),
  ])
  for (const message of [local, ...history.messages]) {
    expect([message.text, message.editedAt]).toEqual(['Original', undefined])
  }
  expect(history.messages).toHaveLength(1)
})

it('accepts a live card edit when the cached original failed to decrypt', async () => {
  const rawTarget = { ...targetRaw(), sender: agent, type: 'm.room.encrypted', content: { ciphertext: 'stub' } }
  const h = harness({ target: rawTarget })
  await h.target.attemptDecryption({ decryptEvent: () => Promise.reject(new Error('missing key')) } as never)
  expect(h.target.isDecryptionFailure()).toBe(true)
  const edit = editRaw(agent, 'Updated')
  h.timeline(new MatrixEvent({ ...edit, content: { ...edit.content, 'm.new_content': { msgtype: cardType, body: 'Updated' } } }))
  await settle()
  expect(editedTexts(h.events)).toEqual(['Updated'])
  expect(h.logs).not.toContainEqual({ evt: 'edit-ignored', reason: 'kind' })
})
