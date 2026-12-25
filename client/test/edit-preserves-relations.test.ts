import { Feature, ServerSupport } from 'matrix-js-sdk/lib/feature.js'
import { createClient, EventType, FeatureSupport, MatrixEvent, MemoryStore, RelationType, Room, RoomEvent, Thread, type IEvent } from 'matrix-js-sdk'
import { describe, it, expect, vi } from 'vitest'
import { editToMessage, type Ctx } from '@tayet/shared/internal'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import type { AclTelemetry, DomainEvent, MessageId } from '../src/acl'

// Regression for the pre-existing fresta fixed in this slice (PLANO-FASE-1-REPLY §0.6): editToMessage
// hardcoded threadParent: undefined, so the SYNCED m.replace path (onTimeline → editToMessage)
// zeroed the target's relation — and with Message.replyTo entering, it would zero TWO relations.
// The fix derives both from the TARGET event's ORIGINAL content (getContent() of an already-
// replaced event returns the edit's m.new_content, which carries no relation), keeping the synced
// path symmetric with the optimistic edit echo.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@me:tayet.local'
const ROOM_ID = '!room:tayet.local'
const ROOT_ID = '$root:tayet.local'
const REPLY_TARGET_ID = '$target:tayet.local'

const ctx: Ctx = {
  mode: 'strict',
  telemetry: noopTelemetry,
  isDm: () => false,
  myUserId: ME,
}

type EditArgs = Parameters<typeof editToMessage>

function fakeEdit(newText: string, targetEventId: string): EditArgs[0] {
  return {
    getContent: () => ({
      msgtype: 'm.text',
      body: `* ${newText}`,
      'm.new_content': { msgtype: 'm.text', body: newText },
      'm.relates_to': { rel_type: 'm.replace', event_id: targetEventId },
    }),
    getSender: () => ME,
    getRoomId: () => ROOM_ID,
    getTs: () => 2000,
  } as unknown as EditArgs[0]
}

// A target event whose ORIGINAL content carries a relation; `replaced` simulates a previously
// edited target (getContent returns the prior edit's m.new_content — relation absent).
function fakeTarget(
  relates: Record<string, unknown> | undefined,
  opts?: { replaced?: boolean },
): NonNullable<EditArgs[3]> {
  const original: Record<string, unknown> = { msgtype: 'm.text', body: 'original' }
  if (relates) original['m.relates_to'] = relates
  const current = opts?.replaced ? { msgtype: 'm.text', body: 'first edit' } : original
  return {
    getContent: () => current,
    getOriginalContent: () => original,
    getId: () => '$edited:tayet.local',
    getTxnId: () => undefined,
    getTs: () => 1000,
    getServerAggregatedRelation: () => undefined,
  } as unknown as NonNullable<EditArgs[3]>
}

describe('editToMessage preserves the TARGET relations (synced m.replace path)', () => {
  it('a synced edit of a THREAD REPLY keeps threadParent', () => {
    const target = fakeTarget({ rel_type: 'm.thread', event_id: ROOT_ID, is_falling_back: true })
    const msg = editToMessage(fakeEdit('new text', '$edited:tayet.local'), '$edited:tayet.local', ctx, target)
    expect(msg.threadParent).toBe(ROOT_ID)
    expect(msg.replyTo).toBeUndefined() // the thread fallback in_reply_to never mints a replyTo
    expect(msg.body).toEqual({ kind: 'text', text: 'new text' })
    expect(msg.sentAt).toBe(1000) // original timestamp stays truthful
    expect(msg.editedAt).toBe(2000)
  })

  it('a synced edit of a REPLY keeps replyTo', () => {
    const target = fakeTarget({ 'm.in_reply_to': { event_id: REPLY_TARGET_ID } })
    const msg = editToMessage(fakeEdit('new text', '$edited:tayet.local'), '$edited:tayet.local', ctx, target)
    expect(msg.replyTo).toBe(REPLY_TARGET_ID)
    expect(msg.threadParent).toBeUndefined()
  })

  it('a SECOND edit still keeps the relation (read off the ORIGINAL content, not the replaced one)', () => {
    const target = fakeTarget({ 'm.in_reply_to': { event_id: REPLY_TARGET_ID } }, { replaced: true })
    expect((target.getContent() as Record<string, unknown>)['m.relates_to']).toBeUndefined() // the trap
    const msg = editToMessage(fakeEdit('second edit', '$edited:tayet.local'), '$edited:tayet.local', ctx, target)
    expect(msg.replyTo).toBe(REPLY_TARGET_ID)
  })

  it('without the original in hand, relations stay absent (never invented)', () => {
    const msg = editToMessage(fakeEdit('new text', '$gone:tayet.local'), '$gone:tayet.local', ctx, undefined)
    expect(msg.threadParent).toBeUndefined()
    expect(msg.replyTo).toBeUndefined()
  })
})

// The OPTIMISTIC edit echo (gateway) must stay symmetric with the synced path above.
describe('optimistic edit echo preserves the TARGET relations', () => {
  it("editing one's own reply emits message.edited still carrying replyTo", async () => {
    const REAL_ID = '$mine:tayet.local'
    const fakeEvent = {
      getType: () => 'm.room.message',
      isRedacted: () => false,
      isDecryptionFailure: () => false,
      getContent: () => ({
        msgtype: 'm.text',
        body: 'before',
        'm.relates_to': { 'm.in_reply_to': { event_id: REPLY_TARGET_ID } },
      }),
      getOriginalContent: () => ({
        msgtype: 'm.text',
        body: 'before',
        'm.relates_to': { 'm.in_reply_to': { event_id: REPLY_TARGET_ID } },
      }),
      getId: () => REAL_ID,
      getTxnId: () => undefined,
      getSender: () => ME,
      getRoomId: () => ROOM_ID,
      getTs: () => 1000,
      replacingEventDate: () => undefined,
      getServerAggregatedRelation: () => undefined,
      status: null,
    }
    const fakeRoom = {
      getMyMembership: () => 'join',
      // PLANO-AGENTES §0.3.11: the translator asks kindOf for every author; the gateway looks for the
      // organization channel by alias — this room is not it.
      getCanonicalAlias: () => null,
      roomId: ROOM_ID,
      findEventById: (id: string) => (id === REAL_ID ? fakeEvent : undefined),
      getThread: () => undefined,
      getLiveTimeline: () => ({ getEvents: () => [fakeEvent] }),
      relations: { getChildEventsForEvent: () => undefined },
    }
    const fakeClient = {
      getRooms: () => [fakeRoom],
      getRoom: () => fakeRoom,
      getUserId: () => ME,
      getAccountData: () => undefined,
      makeTxnId: () => 'txn-1',
      sendMessage: async () => ({ event_id: '$edit:tayet.local' }),
    }
    const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
    ;(gateway as unknown as { client: unknown }).client = fakeClient

    const events: DomainEvent[] = []
    gateway.subscribe((e) => events.push(e))
    await gateway.editMessage(REAL_ID as MessageId, { kind: 'text', text: 'after' })

    const edited = events.find((e) => e.t === 'message.edited')
    expect(edited).toBeTruthy()
    if (edited?.t === 'message.edited') {
      expect(edited.message.replyTo).toBe(REPLY_TARGET_ID)
      expect(edited.message.threadParent).toBeUndefined()
      if (edited.message.body.kind === 'text') expect(edited.message.body.text).toBe('after')
    }
  })
})

const targetId = '$target'
const liveEvent = (id: string, ts: number, content: IEvent['content']): MatrixEvent =>
  new MatrixEvent({ event_id: id, room_id: ROOM_ID, sender: ME, origin_server_ts: ts, type: 'm.room.message', content })
const liveEdit = (id: string, ts: number): MatrixEvent =>
  liveEvent(id, ts, {
    msgtype: 'm.text', body: '* ' + id, 'm.new_content': { msgtype: 'm.text', body: id },
    'm.relates_to': { rel_type: 'm.replace', event_id: targetId },
  })

function liveHarness({ fetched = false } = {}) {
  const target = liveEvent(targetId, 1000, {
    msgtype: 'm.text', body: 'original', 'm.relates_to': { rel_type: 'm.thread', event_id: ROOT_ID },
  })
  const edits: MatrixEvent[] = []
  const room = {
    roomId: ROOM_ID,
    getMyMembership: () => 'join',
    getCanonicalAlias: () => null,
    getLiveTimeline: () => ({ getEvents: () => [] }),
    getThread: () => undefined,
    findEventById: (id: string) => !fetched && id === targetId ? target : undefined,
    relations: {
      getChildEventsForEvent: (id: string, relation: string, type: string) =>
        id === targetId && relation === 'm.replace' && type === 'm.room.message'
          ? { getRelations: () => edits }
          : undefined,
    },
  }
  const fetchRoomEvent = vi.fn(async () => target.event)
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const client = {
    getUserId: () => ME, getRoom: () => room, getRooms: () => [room], getAccountData: () => undefined,
    fetchRoomEvent, on: (name: string, handler: (...args: unknown[]) => void) => handlers.set(name, handler),
  }
  const { upsert, texts } = wireGateway(client)
  const deliver = (edit: MatrixEvent) => handlers.get(RoomEvent.Timeline)!(edit, room, false, false, { liveEvent: true })
  return { target, edits, fetchRoomEvent, upsert, deliver, texts }
}

function wireGateway(client: unknown) {
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  const internals = gateway as unknown as { client: unknown; wireEvents(client: unknown): void; search: unknown }
  internals.client = client
  const upsert = vi.fn()
  internals.search = { upsert }
  internals.wireEvents(client)
  const events: DomainEvent[] = []
  gateway.subscribe((event) => events.push(event))
  const texts = () => events.flatMap((event) => event.t === 'message.edited' && event.message.body.kind === 'text' ? [event.message.body.text] : [])
  return { upsert, texts }
}

describe('live edit ordering', () => {
  it.each([
    { ids: ['$z', '$a'], times: [3000, 2000], expected: ['$z'] },
    { ids: ['$a', '$z'], times: [2000, 3000], expected: ['$a', '$z'] },
    { ids: ['$z', '$a'], times: [2000, 2000], expected: ['$z'] },
    { ids: ['$a', '$z'], times: [2000, 2000], expected: ['$a', '$z'] },
  ])('emits and indexes $expected for $ids at $times', ({ ids, times, expected }) => {
    const h = liveHarness()
    for (const [index, id] of ids.entries()) {
      const edit = liveEdit(id, times[index]!)
      h.deliver(edit)
      h.edits.push(edit)
    }
    expect(h.texts()).toEqual(expected)
    expect(h.upsert.mock.calls.map(([entries]) => entries[0].snapshot.body.text)).toEqual(expected)
  })

  it('keeps a newer applied bundle when the room has no aggregated replacements', () => {
    const h = liveHarness()
    h.target.makeReplaced(liveEdit('$z', 3000))
    h.deliver(liveEdit('$a', 2000))
    expect(h.texts()).toEqual([])
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('checks the room relations after fetching an absent target', async () => {
    const h = liveHarness({ fetched: true })
    h.edits.push(liveEdit('$z', 3000))
    h.deliver(liveEdit('$a', 2000))
    h.deliver(liveEdit('$new', 4000))
    await vi.waitFor(() => expect(h.texts()).toEqual(['$new']))
    expect(h.fetchRoomEvent).toHaveBeenCalledWith(ROOM_ID, targetId)
  })
})

it('first SDK replay delivery of a thread replacement already has the room relation', async () => {
  const sdk = createClient({ baseUrl: 'http://x', userId: ME, store: new MemoryStore() })
  vi.spyOn(sdk, 'supportsThreads').mockReturnValue(true)
  sdk.canSupport.set(Feature.RelationsRecursion, ServerSupport.Stable)
  const room = new Room(ROOM_ID, sdk, ME)
  sdk.store.storeRoom(room)
  sdk.reEmitter.reEmit(room, [RoomEvent.Timeline])
  const { texts } = wireGateway(sdk)
  const target = liveEvent(targetId, 1000, {
    msgtype: 'm.text', body: 'original', 'm.relates_to': { rel_type: 'm.thread', event_id: ROOT_ID },
  })
  const root = liveEvent(ROOT_ID, 500, { msgtype: 'm.text', body: 'root' })
  root.setUnsigned({ 'm.relations': { 'm.thread': { count: 1, latest_event: target.event } } })
  vi.spyOn(sdk, 'fetchRoomEvent').mockResolvedValue(root.event as IEvent)
  let thread: Thread
  let finishPagination!: () => void
  const paginate = vi.spyOn(sdk, 'paginateEventTimeline').mockImplementation(async () => {
    await new Promise<void>((resolve) => { finishPagination = resolve })
    thread.addEvent(target, true)
    return false
  })
  const previousSupport = Thread.hasServerSideSupport
  Thread.hasServerSideSupport = FeatureSupport.Stable
  try {
    const threadAtReplay: Array<{ live: boolean | undefined; edits: MatrixEvent[] }> = []
    const edit = liveEdit('$replayed', 2000)
    sdk.on(RoomEvent.Timeline, (event, _room, _start, _removed, data) => {
      if (event !== edit) return
      const edits = room.relations.getChildEventsForEvent(targetId, RelationType.Replace, EventType.RoomMessage)?.getRelations() ?? []
      threadAtReplay.push({ live: data?.liveEvent, edits })
    })
    thread = room.createThread(ROOT_ID, root, [], false)
    // Pagination inserts the first-order reply before the SDK replays its edit.
    await vi.waitFor(() => expect(paginate).toHaveBeenCalled())
    thread.addEvent(edit, false)
    expect(thread.replayEvents).toContain(edit)
    expect(threadAtReplay).toEqual([])
    expect(room.relations.getChildEventsForEvent(targetId, RelationType.Replace, EventType.RoomMessage)).toBeUndefined()
    finishPagination()
    await vi.waitFor(() => expect(threadAtReplay).toEqual([{ live: true, edits: [edit] }]))
    expect(texts()).toEqual(['$replayed'])
  } finally {
    Thread.hasServerSideSupport = previousSupport
  }
})
