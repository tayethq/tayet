import { describe, expect, it, vi } from 'vitest'
import { ClientEvent, createClient, Direction, EventType, MatrixEvent, MatrixEventEvent, RelationType, RoomEvent, SyncState, type IEvent, type Room } from 'matrix-js-sdk'
import { approvalClosed, buildApprovalContent, buildApprovalEditContent } from '@tayet/shared/internal'
import { DecryptionFailureCode } from 'matrix-js-sdk/lib/crypto-api/index.js'
import { messageTs } from '../../src/api/ids'
import { CHAT_METHODS } from '../../src/api/slack/chat'
import { slackCodeOf, type SlackCtx } from '../../src/api/slack/router'
import { createAnchoredReader } from '../../src/core/anchored'
import { createApprovalCore, createCardReader, type ApprovalWatch } from '../../src/core/approvals'
import { createFetchedEvents } from '../../src/core/fetched-events'
import { createReadSide } from '../../src/core/read'
import { createWriteFacade, type WriteDeps } from '../../src/core/write'

const ROOM = '!room:example.test'
const ME = '@agent:example.test'
const TARGET = '$card'
const ROOT = '$thread'
const AT = 1000
const TARGET_TS = messageTs(AT, TARGET)
const ROOT_TS = messageTs(AT - 1, ROOT)
const target: Partial<IEvent> = { room_id: ROOM, event_id: TARGET, sender: ME, origin_server_ts: AT, type: EventType.RoomMessageEncrypted, content: {} }
const root: Partial<IEvent> = { room_id: ROOM, event_id: ROOT, sender: ME, origin_server_ts: AT - 1, type: EventType.RoomMessage, content: { msgtype: 'm.text', body: 'root' } }

function harness(encrypted = true) {
  const pending = new Set<MatrixEvent>()
  const room = {
    roomId: ROOM,
    getMyMembership: () => 'join',
    getMembers: () => [],
    getMember: () => null,
    getThread: () => undefined,
    findThreadForEvent: () => undefined,
    reEmitter: { reEmit: () => {} },
    findEventById: () => undefined,
    getPendingEvents: () => [],
    hasEncryptionStateEvent: () => encrypted,
    getLiveTimeline: () => ({ getEvents: () => [], getPaginationToken: () => 'older' }),
    relations: { getChildEventsForEvent: () => undefined },
  } as unknown as Room
  const client = createClient({ baseUrl: 'https://example.test', userId: ME })
  vi.spyOn(client, 'getRooms').mockReturnValue([room])
  vi.spyOn(client, 'getRoom').mockReturnValue(room)
  const fetchEvent = vi.spyOn(client, 'fetchRoomEvent').mockImplementation((_room, id) => Promise.resolve(id === ROOT ? root : target))
  vi.spyOn(client, 'timestampToEvent').mockImplementation((_room, ts) => Promise.resolve({ origin_server_ts: ts, event_id: ts === AT ? TARGET : ROOT }))
  const fetchHistory = vi.spyOn(client, 'createMessagesRequest').mockResolvedValue({ chunk: [target as IEvent], start: 'older' })
  const fetchRelations = vi.spyOn(client, 'fetchRelations').mockResolvedValue({ chunk: [target as IEvent] })
  const decrypt = vi.spyOn(client, 'decryptEventIfNeeded').mockImplementation((ev) => {
    if (ev.getId() !== TARGET || ev.isRedacted() || ev.getClearContent() !== null) return Promise.resolve()
    pending.add(ev)
    Object.assign(ev, {
      clearEvent: { type: EventType.RoomMessage, content: { msgtype: 'm.bad.encrypted' } },
      _decryptionFailureReason: DecryptionFailureCode.HISTORICAL_MESSAGE_NO_KEY_BACKUP,
    })
    return Promise.resolve()
  })
  const fetched = createFetchedEvents(client)
  const { facade: read, resolver } = createReadSide(client, () => {}, { fetched })
  const deps = { client, fetched, resolver, enqueue: () => Promise.reject(new Error('unexpected write')), log: () => {}, onRevoked: () => {} } satisfies WriteDeps
  const write = createWriteFacade(deps)
  const channel = resolver.tokenOfRoom(ROOM)
  const emitEdit = (index: number) => client.emit(RoomEvent.Timeline, new MatrixEvent({
    room_id: ROOM, event_id: '$edit' + index, sender: ME, origin_server_ts: AT + index,
    type: EventType.RoomMessage, content: { msgtype: 'm.text', 'm.new_content': { msgtype: 'm.text', body: 'edited' },
      'm.relates_to': { rel_type: 'm.replace', event_id: TARGET } },
  }), room, false, false, { liveEvent: true, timeline: room.getLiveTimeline() })
  return { client, room, fetched, read, write, pending, channel, emitEdit, deps, fetchEvent, fetchHistory, fetchRelations, decrypt }
}

describe('pending objects fetched from the server', () => {
  it('refuses ten Slack updates while retaining one object', async () => {
    const { read, write, pending, channel } = harness()
    const ctx = { read, write, approvals: {}, preflight: () => {}, cards: { load: () => Promise.resolve(), liveOf: (_channel: string, ts: string) => ts } } as unknown as SlackCtx
    for (let i = 0; i < 10; i++) {
      const result = await CHAT_METHODS['chat.update']!({
        channel, ts: TARGET_TS, blocks: [{ type: 'section', text: { type: 'plain_text', text: 'update' } }],
      }, ctx).catch(slackCodeOf)
      expect(result).toMatchObject({ code: 'cant_update_message' })
    }
    expect(pending.size).toBe(1)
  })

  it.each(['message', 'live edit', 'history', 'thread', 'pooled'])('%s retains one object for ten reads per path', async (mode) => {
    const { client, read, pending, channel, emitEdit } = harness()
    const edits = vi.fn()
    read.subscribe(edits)
    client.emit(ClientEvent.Sync, SyncState.Prepared, null)
    for (let i = 0; i < 10; i++) {
      if (mode === 'message' || mode === 'pooled') await read.message(channel, TARGET_TS)
      if (mode === 'live edit' || mode === 'pooled') emitEdit(i)
      if (mode === 'history' || mode === 'pooled') await read.messages(channel, {})
      if (mode === 'thread' || mode === 'pooled') await read.messages(channel, { thread: ROOT_TS })
    }
    if (mode === 'live edit' || mode === 'pooled') await vi.waitFor(() => expect(edits).toHaveBeenCalledTimes(10))
    expect(pending.size).toBe(1)
  })
})

const clear = (ev: MatrixEvent, type = EventType.RoomMessage, content = { msgtype: 'm.text', body: 'original' }) => {
  Object.assign(ev, { clearEvent: { type, content }, _decryptionFailureReason: null })
}

function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

describe('fetched event identity and fresh server data', () => {
  it('shares a pending answer between approval, message and anchored reads', async () => {
    const { client, fetched, pending, read, channel, fetchEvent, fetchRelations } = harness()
    const answer = { ...target, sender: '@person:example.test', content: { 'm.relates_to': { rel_type: 'io.tayet.response', event_id: ROOT } } }
    fetchEvent.mockResolvedValue(answer)
    fetchRelations.mockImplementation((_room, _id, relation) => Promise.resolve({
      chunk: relation === 'io.tayet.response' ? [answer as IEvent] : [],
    }))
    const cards = createCardReader(client, () => ({}), () => ME, undefined, fetched)
    const reading = await cards.read(ROOM, ROOT, [{ id: 'yes', label: 'Yes' }])
    expect(reading.pending).toBeDefined()
    await expect(read.message(channel, TARGET_TS)).rejects.toMatchObject({ code: 'message_not_found' })
    const anchored = createAnchoredReader(client, () => ME, 'io.tayet.panel', fetched)
    anchored.remember(ROOM, TARGET)
    await expect(anchored.find(ROOM)).resolves.toEqual({ eventId: TARGET, writtenAt: AT })
    expect([...pending]).toEqual([reading.pending])
  })

  it('shares the first attempt, rearms on failure, and evicts after success or a fresh redaction', async () => {
    const { fetched, decrypt } = harness()
    const pause = gate()
    const attempt = decrypt.getMockImplementation()!
    decrypt.mockImplementationOnce(async (ev) => {
      await pause.wait
      await attempt(ev)
    })
    const first = fetched.settle(target)
    const overlap = fetched.settle(target, { mapper: true })
    await vi.waitFor(() => expect(decrypt).toHaveBeenCalledTimes(1))
    pause.release()
    const kept = await first
    expect(await overlap).toBe(kept)
    for (let retry = 0; retry < 3; retry++) {
      kept.emit(MatrixEventEvent.Decrypted, kept, new Error('key missing'))
      expect(kept.listenerCount(MatrixEventEvent.Decrypted)).toBe(1)
      expect(await fetched.settle(target)).toBe(kept)
    }
    clear(kept)
    kept.emit(MatrixEventEvent.Decrypted, kept)
    expect(kept.listenerCount(MatrixEventEvent.Decrypted)).toBe(0)
    const next = await fetched.settle(target)
    expect(next).not.toBe(kept)
    const redacted = await fetched.settle({ ...target, unsigned: { redacted_because: {} as IEvent } })
    expect(redacted.isRedacted()).toBe(true)
    expect(redacted).not.toBe(next)
    expect(next.listenerCount(MatrixEventEvent.Decrypted)).toBe(0)
    expect(await fetched.settle(target)).not.toBe(next)
  })

  it.each(['first attempt', 'retry'])('releases an SDK trust refusal on the %s', async (when) => {
    const { fetched, decrypt } = harness()
    const refuse = (ev: MatrixEvent) => Object.assign(ev, { _decryptionFailureReason: DecryptionFailureCode.UNKNOWN_SENDER_DEVICE })
    if (when === 'first attempt') decrypt.mockImplementationOnce((ev) => { refuse(ev); return Promise.resolve() })
    const ev = await fetched.settle(target)
    if (when === 'retry') {
      refuse(ev)
      ev.emit(MatrixEventEvent.Decrypted, ev, new Error('unknown device'))
    }
    expect(ev.listenerCount(MatrixEventEvent.Decrypted)).toBe(0)
    expect(await fetched.settle(target)).not.toBe(ev)
  })

  it('uses each read’s fresh bundle without leaving a replacement on the shared object', async () => {
    const { read, channel, fetchEvent, decrypt } = harness()
    const pause = gate()
    const reply = { ...target, event_id: '$encrypted-edit', origin_server_ts: AT + 1 }
    const withBundle = (edit: Partial<IEvent>): Partial<IEvent> => ({ ...target, unsigned: { 'm.relations': { [RelationType.Replace]: edit } } })
    fetchEvent
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(withBundle(reply))
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(withBundle({ ...reply, sender: '@other:example.test' }))
      .mockResolvedValueOnce(withBundle({ ...reply, unsigned: { redacted_because: {} as IEvent } }))
    const originals: MatrixEvent[] = []
    decrypt.mockImplementation(async (ev) => {
      if (ev.isRedacted()) return
      if (ev.getId() === TARGET) {
        originals.push(ev)
        await pause.wait
        clear(ev)
      } else {
        Object.assign(ev, { clearEvent: { type: EventType.RoomMessage, content: { 'm.new_content': { msgtype: 'm.text', body: 'edited' } } } })
      }
    })
    const reads = Array.from({ length: 5 }, () => read.message(channel, TARGET_TS))
    await vi.waitFor(() => expect(fetchEvent).toHaveBeenCalledTimes(5))
    pause.release()
    const rows = await Promise.all(reads)
    expect(rows.map(({ text, editedAt }) => [text, editedAt])).toEqual([
      ['original', undefined], ['edited', AT + 1], ['original', undefined], ['original', undefined], ['original', undefined],
    ])
    expect(originals).toHaveLength(1)
    expect(originals[0]?.replacingEvent()).toBeNull()
  })

  it('passes the fetched approval bundle to the writer and preserves only the current close mark', async () => {
    const { client, deps, fetchEvent, fetchRelations, decrypt, channel, fetched } = harness()
    const options = [{ id: 'yes', label: 'Yes' }]
    const card = { ...target, type: EventType.RoomMessage, content: buildApprovalContent('request', undefined, options) }
    const edit = { ...target, room_id: undefined, event_id: '$close', origin_server_ts: AT + 1, content: {
      'm.relates_to': { rel_type: RelationType.Replace, event_id: TARGET },
    } }
    // Each edit reads the card, reads it again in its turn, and reads its own instant.
    const bundled = { ...card, unsigned: { 'm.relations': { [RelationType.Replace]: edit } } }
    for (const raw of [bundled, bundled, root, card, card, root, card, card, root]) fetchEvent.mockResolvedValueOnce(raw)
    fetchRelations.mockResolvedValue({ chunk: [] })
    decrypt.mockImplementation((ev) => {
      if (ev.getId() === '$close') {
        expect(ev.getRoomId()).toBe(ROOM)
        Object.assign(ev, { clearEvent: {
          type: EventType.RoomMessage, content: buildApprovalEditContent('request', undefined, options, true, TARGET),
        } })
      }
      return Promise.resolve()
    })
    const closed: boolean[] = []
    const enqueue: WriteDeps['enqueue'] = (job) => {
      if (job.kind === 'content') closed.push(approvalClosed(job.content['m.new_content'] as Record<string, unknown>))
      return Promise.resolve({ ok: true, messageId: '$sent' })
    }
    const reader = createCardReader(client, () => ({}), () => ME, undefined, fetched)
    const writer = () => createWriteFacade({ ...deps, enqueue, editCard: createApprovalCore({ ...deps, enqueue, reader, watch: {} as ApprovalWatch }).editCard })
    const write = writer()
    await write.edit(channel, TARGET_TS, 'first')
    // The same writer keeps the close it has just written, though this read of the server does not show it; a
    // writer that wrote nothing takes only what the server shows, and nothing stays on the shared object.
    await write.edit(channel, TARGET_TS, 'second')
    await writer().edit(channel, TARGET_TS, 'third')
    expect(closed).toEqual([true, true, false])
  })

  it('uses the fresh history envelope for an unavailable row already in the registry', async () => {
    const { read, pending, channel, fetchHistory } = harness()
    await read.message(channel, TARGET_TS)
    fetchHistory.mockResolvedValueOnce({
      start: 'older', chunk: [{ ...target, unsigned: { 'm.relations': { [RelationType.Thread]: { count: 3, latest_event: { origin_server_ts: AT + 1 } } } } } as IEvent],
    })
    expect((await read.messages(channel, {})).messages).toMatchObject([
      { unavailable: true, threadSummary: { replyCount: 3, latestReplyAt: AT + 1 } },
    ])
    expect((await read.message(channel, TARGET_TS)).threadSummary).toBeUndefined()
    expect(pending.size).toBe(1)
  })

  it.each([false, true])('matches SDK thread rows and the continuation in a room with encryption=%s', async (encrypted) => {
    const { client, read, channel, decrypt, fetchRelations, fetchEvent } = harness(encrypted)
    const text = { ...root, event_id: '$reply', origin_server_ts: AT + 2 }
    const nonMessage = { ...target, event_id: '$non-message', origin_server_ts: AT + 1 }
    const originalDecrypt = decrypt.getMockImplementation()!
    decrypt.mockImplementation(async (ev) => {
      if (ev.getId() === nonMessage.event_id) clear(ev, EventType.RoomTopic)
      else await originalDecrypt(ev)
    })
    const chunk = encrypted ? [text, nonMessage, target] : [text]
    fetchRelations.mockImplementation((_room, _id, _rel, _type, opts) => Promise.resolve(opts?.from === 'server/next'
      ? { chunk: [] }
      : { chunk: chunk as IEvent[], next_batch: 'server/next' }))
    const expected = await client.relations(ROOM, ROOT, RelationType.Thread, EventType.RoomMessage, { dir: Direction.Backward, limit: 50 })
    const page = await read.messages(channel, { thread: ROOT_TS, limit: expected.events.length })
    expect(page.messages.map((row) => row.id)).toEqual(expected.events.map((ev) => messageTs(ev.getTs(), ev.getId()!)))
    expect(page.messages.map((row) => Boolean(row.unavailable))).toEqual(encrypted ? [false, true] : [false])
    expect(page.next).toBeDefined()
    await expect(read.messages(channel, { cursor: page.next })).resolves.toEqual({ messages: [] })
    expect(fetchRelations).toHaveBeenLastCalledWith(ROOM, ROOT, RelationType.Thread,
      encrypted ? EventType.RoomMessageEncrypted : EventType.RoomMessage, { dir: Direction.Backward, from: expected.nextBatch, limit: 50 })
    fetchEvent.mockRejectedValue(new Error('missing root'))
    await expect(client.relations(ROOM, ROOT, RelationType.Thread, EventType.RoomMessage)).rejects.toThrow('missing root')
    await expect(read.messages(channel, { thread: ROOT_TS })).rejects.toThrow('missing root')
  })

  it('projects a fetched thread edit without replacing the timeline event', async () => {
    const { room, read, channel, fetchRelations } = harness(false)
    const raw = { ...root, event_id: '$local-reply', origin_server_ts: AT + 2 }
    const original = new MatrixEvent(raw)
    const edit = (event_id: string, body: string) => ({
      ...raw, event_id, content: { 'm.new_content': { msgtype: 'm.text', body } },
    })
    const localEdit = new MatrixEvent(edit('$local-edit', 'timeline'))
    original.makeReplaced(localEdit)
    const replaced = vi.fn()
    original.on(MatrixEventEvent.Replaced, replaced)
    vi.spyOn(room, 'findEventById').mockImplementation((id) => id === raw.event_id ? original : undefined)
    fetchRelations.mockResolvedValue({ chunk: [{
      ...raw, unsigned: { 'm.relations': { [RelationType.Replace]: edit('$remote-edit', 'fresh') } },
    } as IEvent] })
    expect((await read.messages(channel, { thread: ROOT_TS })).messages).toMatchObject([{ text: 'fresh' }])
    expect(original.replacingEvent()).toBe(localEdit)
    expect(replaced).not.toHaveBeenCalled()
  })

  it('reuses the encrypted reaction target and treats a target fetch failure as a lookup miss', async () => {
    const { room, write, pending, channel, fetchRelations, fetchEvent } = harness()
    const reaction = { ...root, event_id: '$reaction', type: EventType.Reaction, content: { 'm.relates_to': { rel_type: RelationType.Annotation, event_id: TARGET, key: '👍' } } }
    fetchRelations.mockResolvedValue({ chunk: [reaction as IEvent] })
    for (let i = 0; i < 10; i++) await expect(write.react(channel, TARGET_TS, '👍')).resolves.toBe(false)
    expect(pending.size).toBe(1)
    expect(fetchRelations).toHaveBeenLastCalledWith(ROOM, TARGET, RelationType.Annotation, EventType.Reaction, { limit: 100 })
    const local = [...pending][0]
    vi.spyOn(room, 'findEventById').mockReturnValueOnce(local)
    fetchEvent.mockRejectedValueOnce(new Error('missing target'))
    await expect(write.unreact(channel, TARGET_TS, '👍')).resolves.toBe(false)
  })
})
