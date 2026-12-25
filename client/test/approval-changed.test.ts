import { MatrixEvent, MatrixEventEvent, RoomEvent, type IEvent } from 'matrix-js-sdk'
import { expect, it, vi } from 'vitest'
import { APPROVAL_BLOCK, APPROVAL_MSGTYPE, type Ctx } from '@tayet/shared/internal'
import type { ChannelId, DomainEvent, Message, PageCursor } from '../src/acl'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import type { UnreadableEdits } from '../src/acl/internal/unreadable-edits'

const ROOM = '!room:tayet.local'
const OTHER_ROOM = '!other:tayet.local'
const CARD = '$card'
const AGENT = '@a-abcdefghijkm:tayet.local'
const OPTIONS = [{ id: 'ok', label: 'OK' }]
const request = (body = 'Original', closed = false) => ({
  msgtype: APPROVAL_MSGTYPE, body, [APPROVAL_BLOCK]: { options: OPTIONS, ...(closed && { closed }) },
})

function edit(id = '$edit', ts = 2000, sender = AGENT, roomId = ROOM) {
  return new MatrixEvent({
    type: 'm.room.encrypted', sender, room_id: roomId, event_id: id, origin_server_ts: ts,
    content: { 'm.relates_to': { rel_type: 'm.replace', event_id: CARD }, session_id: 'a' },
  })
}

function harness({ bundle, cached = false, plain = false }: { bundle?: MatrixEvent; cached?: boolean; plain?: boolean } = {}) {
  const card = new MatrixEvent({
    type: 'm.room.message', sender: AGENT, room_id: ROOM, event_id: CARD, origin_server_ts: 1000,
    content: plain ? { msgtype: 'm.text', body: 'Original' } : request(),
    ...(bundle && { unsigned: { 'm.relations': { 'm.replace': bundle.event } } }),
  })
  if (bundle) card.makeReplaced(bundle)
  const related: MatrixEvent[] = []
  const room = {
    roomId: ROOM, getCanonicalAlias: () => null, getMyMembership: () => 'join',
    findEventById: (id: string) => !cached && id === CARD ? card : undefined,
    getThread: () => undefined,
    getLiveTimeline: () => ({ getEvents: () => cached ? [] : [card], getPaginationToken: () => null }),
    relations: { getChildEventsForEvent: (_id: string, type: string) => type === 'm.replace' ? { getRelations: () => related } : undefined },
    hasEncryptionStateEvent: () => true,
  }
  const otherRoom = { ...room, roomId: OTHER_ROOM, findEventById: () => undefined }
  let pageCopy: MatrixEvent | undefined
  const handlers = new Map<string, Array<(...args: never[]) => void>>()
  const client = {
    getRooms: () => [room, otherRoom], getRoom: (id: string) => [room, otherRoom].find((r) => r.roomId === id),
    getUserId: () => '@me:tayet.local', getAccountData: () => undefined,
    getEventMapper: () => (raw: Partial<IEvent>) => new MatrixEvent(raw),
    fetchRelations: async () => ({ chunk: [] }),
    createMessagesRequest: async () => ({
      chunk: [{
        ...card.event,
        room_id: undefined,
        ...(bundle && { unsigned: { 'm.relations': { 'm.replace': { ...bundle.event, room_id: undefined } } } }),
      }],
    }),
    decryptEventIfNeeded: async (event: MatrixEvent) => {
      if (!event.isEncrypted()) return
      pageCopy = event
      Object.assign(event, { clearEvent: { type: 'm.room.message', content: { msgtype: 'm.bad.encrypted' } } })
      vi.spyOn(event, 'isDecryptionFailure').mockReturnValue(true)
    },
    reEmitter: {
      reEmit: (event: MatrixEvent) => event.on(MatrixEventEvent.Decrypted, () => fire(MatrixEventEvent.Decrypted, event)),
    },
    on: (name: string, h: (...args: never[]) => void) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
    off: () => {},
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: { untranslated: () => {} }, serverUrl: 'http://x' })
  const g = gateway as unknown as {
    client: unknown; live: boolean; wireEvents(c: unknown): void
    ctx(r: unknown): Ctx; translateAll(events: MatrixEvent[], ctx: Ctx): Message[]
    unreadableEdits: UnreadableEdits
  }
  g.client = client
  g.wireEvents(client)
  g.live = true
  const events: DomainEvent[] = []
  gateway.subscribe((event) => events.push(event))
  const fire = (name: string, ...args: unknown[]) => {
    for (const h of handlers.get(name) ?? []) (h as (...args: unknown[]) => void)(...args)
  }
  return {
    card, related, events, unreadableEdits: g.unreadableEdits,
    page: () => g.translateAll([card], g.ctx(room))[0]?.body,
    older: () => gateway.getTimeline(ROOM as unknown as ChannelId, { cursor: 'page' as PageCursor }),
    pageCopy: () => pageCopy!,
    timeline: (event: MatrixEvent, from = room) => fire(RoomEvent.Timeline, event, from, false, false, { liveEvent: true }),
    decrypted: (event: MatrixEvent) => fire(MatrixEventEvent.Decrypted, event),
    edits: () => events.flatMap((event) => event.t === 'message.edited' ? [event.message.body] : []),
    redact: (target: string, from = room) => fire(RoomEvent.Timeline, new MatrixEvent({
      type: 'm.room.redaction', event_id: '$deletion', room_id: from.roomId, sender: AGENT, redacts: target, content: {},
    }), from, false, false, { liveEvent: true }),
    otherRoom,
  }
}

const loaded = async (h: ReturnType<typeof harness>) => {
  const body = h.page()
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.events.length = 0
  return body
}

function fail(h: ReturnType<typeof harness>, event: MatrixEvent) {
  Object.assign(event, { clearEvent: { type: 'm.room.message', content: { msgtype: 'm.bad.encrypted' } } })
  vi.spyOn(event, 'isDecryptionFailure').mockReturnValue(true)
  h.decrypted(event)
}

function settle(h: ReturnType<typeof harness>, event: MatrixEvent, body = 'Edited', closed = false) {
  vi.spyOn(event, 'isDecryptionFailure').mockReturnValue(false)
  Object.assign(event, { clearEvent: { type: 'm.room.message', content: {
    'm.new_content': request(body, closed), 'm.relates_to': event.getWireContent()['m.relates_to'],
  } } })
  h.decrypted(event)
}

it.each([false, true])('refreshes a cached card at failure and exactly once at success (close: %s)', async (closed) => {
  const h = harness({ cached: true })
  await loaded(h)
  const live = edit()
  h.timeline(live)
  fail(h, live)
  expect(h.edits()).toHaveLength(1)
  expect(h.edits()[0]).toMatchObject({ text: 'Original', changedAt: 2000, state: { kind: 'open' } })
  settle(h, live, closed ? 'Closing' : 'Edited', closed)
  h.decrypted(live)
  expect(h.edits()).toHaveLength(2)
  const last = h.edits().at(-1)
  if (closed) {
    expect(last).toMatchObject({ text: 'Closing', state: { kind: 'closed' } })
    expect(last).not.toHaveProperty('changedAt')
  } else expect(last).toMatchObject({ text: 'Edited', changedAt: 2000 })
  expect(h.page()).toEqual(last)
})

it.each([false, true])('accepts both successful copies of a bundled edit (bundle first: %s)', async (bundleFirst) => {
  const bundle = edit()
  const relations = edit()
  const h = harness({ bundle, cached: true })
  expect(await loaded(h)).toMatchObject({ text: 'Original', changedAt: 2000 })
  fail(h, bundle)
  h.events.length = 0
  const copies = bundleFirst ? [bundle, relations] : [relations, bundle]
  for (const copy of copies) settle(h, copy)
  expect(h.edits()).toHaveLength(2)
  for (const body of h.edits()) expect(body).toMatchObject({ text: 'Edited', changedAt: 2000 })
})

it.each([false, true])('keeps a readable no-op over a failure from the other copy (failure first: %s)', async (failureFirst) => {
  const bundle = edit()
  const relations = edit()
  const h = harness({ bundle, cached: true })
  await loaded(h)
  if (failureFirst) fail(h, bundle)
  settle(h, relations, 'Original')
  if (!failureFirst) fail(h, bundle)
  expect(h.edits()).toHaveLength(1)
  expect(h.edits().at(-1)).toMatchObject({ text: 'Original' })
  expect(h.edits().at(-1)).not.toHaveProperty('changedAt')
  expect(h.page()).not.toHaveProperty('changedAt')
})

it('does not roll back to an older edit when its key arrives later', async () => {
  const h = harness()
  await loaded(h)
  const old = edit('$old', 2000)
  fail(h, old)
  const newer = edit('$new', 3000)
  settle(h, newer, 'Newest')
  h.related.push(newer)
  h.card.makeReplaced(newer)
  settle(h, old, 'Older')
  expect(h.edits().at(-1)).toMatchObject({ text: 'Newest', changedAt: 3000 })
})

it.each([false, true])('clears the mark when the unreadable edit is deleted (attached bundle: %s)', async (bundled) => {
  const unread = edit()
  const h = harness({ bundle: bundled ? unread : undefined, cached: true })
  const initial = await loaded(h)
  const failure = bundled ? edit() : unread
  fail(h, failure)
  expect(bundled ? initial : h.edits().at(-1)).toMatchObject({ changedAt: 2000 })
  h.events.length = 0
  h.redact('$edit')
  expect(h.edits()).toHaveLength(1)
  expect(h.edits().at(-1)).toMatchObject({ text: 'Original' })
  expect(h.edits().at(-1)).not.toHaveProperty('changedAt')
})

it.each([false, true])('scopes an edit deletion to its room (attached bundle: %s)', async (bundled) => {
  const unread = edit()
  const h = harness({ bundle: bundled ? unread : undefined, cached: true })
  await loaded(h)
  fail(h, bundled ? edit() : unread)
  h.events.length = 0

  h.redact('$edit', h.otherRoom)

  expect(h.edits()).toHaveLength(0)
  expect(unread.isRedacted()).toBe(false)
  expect(h.page()).toMatchObject({ text: 'Original', changedAt: 2000 })

  h.redact('$edit')
  expect(h.edits()).toHaveLength(1)
  expect(h.edits()[0]).not.toHaveProperty('changedAt')
})

it('keeps a cached approval unchanged when its author edits from another room', async () => {
  const h = harness({ cached: true })
  const original = await loaded(h)
  const remember = vi.spyOn(h.unreadableEdits, 'decrypted')
  const otherEdit = edit('$otherEdit', 2000, AGENT, OTHER_ROOM)
  h.timeline(otherEdit, h.otherRoom)
  settle(h, otherEdit)

  expect(remember.mock.calls.length).toBe(0)
  expect(h.edits()).toEqual([])
  const retranslated = h.page()
  expect(retranslated).toEqual(original)
  expect(retranslated).toMatchObject({ text: 'Original' })
  expect(retranslated).not.toHaveProperty('changedAt')
})

it('ignores a foreign applied replacement even when it carries a close', async () => {
  const foreign = edit('$edit', 2000, '@other:tayet.local')
  const h = harness({ bundle: foreign, cached: true })
  await loaded(h)
  fail(h, foreign)
  settle(h, foreign, 'Forged', true)
  expect(h.edits()).toEqual([])
  expect(h.page()).toMatchObject({ text: 'Original', state: { kind: 'open' } })
})

it('does not refresh a plain message for a failed edit', async () => {
  const h = harness({ plain: true })
  await loaded(h)
  fail(h, edit())
  expect(h.edits()).toEqual([])
})

it('shows an unreadable bundle on a scrollback page and forwards its later decrypt', async () => {
  const h = harness({ bundle: edit(), cached: true })
  const page = await h.older()
  expect(page.items[0]?.body).toMatchObject({ text: 'Original', changedAt: 2000 })
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.events.length = 0

  const copy = h.pageCopy()
  vi.spyOn(copy, 'isDecryptionFailure').mockReturnValue(false)
  Object.assign(copy, { clearEvent: { type: 'm.room.message', content: {
    'm.new_content': request('From scrollback'), 'm.relates_to': copy.getWireContent()['m.relates_to'],
  } } })
  copy.emit(MatrixEventEvent.Decrypted, copy)
  expect(h.edits()).toHaveLength(1)
  expect(h.edits().at(-1)).toMatchObject({ text: 'From scrollback', changedAt: 2000 })
})
