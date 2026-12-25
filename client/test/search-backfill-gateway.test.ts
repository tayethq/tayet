import { expect, it, vi } from 'vitest'
import { ClientEvent, MatrixEvent, MatrixEventEvent, RoomEvent, type IEvent } from 'matrix-js-sdk'
import { APPROVAL_BLOCK, APPROVAL_MSGTYPE, brandChannelId } from '@tayet/shared/internal'
import type { DomainEvent, PageCursor } from '../src/acl'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { SearchIndex } from '../src/acl/internal/search-index'
import { createMemorySearchStore } from '../src/acl/internal/search-store'

const roomId = '!search:tayet.local'
const channel = brandChannelId(roomId)
const sender = '@author:tayet.local'
type Raw = Partial<IEvent>

const message = (eventId: string, body: string, at = 1): Raw => ({
  room_id: roomId, event_id: eventId, type: 'm.room.message', sender,
  origin_server_ts: at, content: { msgtype: 'm.text', body },
})
const edit = (target: string, body: string, at = 2): Raw => ({
  ...message('$edit', body, at),
  content: {
    msgtype: 'm.text', body: `* ${body}`, 'm.new_content': { msgtype: 'm.text', body },
    'm.relates_to': { rel_type: 'm.replace', event_id: target },
  },
})
const bundle = (event: Raw, replacement: Raw): Raw => ({
  ...event, unsigned: { 'm.relations': { 'm.replace': replacement } } as IEvent['unsigned'],
})
const encrypt = (event: Raw): Raw => ({
  ...event, type: 'm.room.encrypted', content: { 'm.relates_to': event.content?.['m.relates_to'] },
})
const deletion = (id: string, content = {}): MatrixEvent =>
  new MatrixEvent({ ...message('$redaction', '', 100), type: 'm.room.redaction', redacts: id, content })

function harness(chunk: Raw[], window: MatrixEvent[] = []) {
  const copies = new Map<string, MatrixEvent>()
  const events: DomainEvent[] = []
  const handlers = new Map<string, ((...args: unknown[]) => void)[]>()
  const fire = (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((h) => h(...args))
  const room = {
    roomId, getCanonicalAlias: () => null, getMyMembership: () => 'join', getLastActiveTimestamp: () => 2,
    getLiveTimeline: () => ({ getEvents: () => window, getPaginationToken: () => 'older' }),
    findEventById: (id: string) => window.find((event) => event.getId() === id),
    getThread: () => undefined, hasEncryptionStateEvent: () => false,
    relations: { getChildEventsForEvent: () => undefined },
  }
  const client = {
    getRoom: () => room, getRooms: () => [room], getUserId: () => '@me:tayet.local',
    getAccountData: () => undefined, stopClient: () => {},
    on: (name: string, h: (...args: unknown[]) => void) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
    off: () => {},
    reEmitter: {
      reEmit: vi.fn((event: MatrixEvent) => {
        event.on(MatrixEventEvent.Decrypted, () => fire(MatrixEventEvent.Decrypted, event))
      }),
    },
    createMessagesRequest: vi.fn(async () => ({ chunk: structuredClone(chunk) })),
    fetchRoomEvent: vi.fn(async (_room: string, id: string) => structuredClone(chunk.find((raw) => raw.event_id === id)!)),
    decryptEventIfNeeded: async (event: MatrixEvent) => {
      copies.set(event.getId()!, event)
      if (event.isEncrypted()) vi.spyOn(event, 'isDecryptionFailure').mockReturnValue(true)
    },
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: { untranslated: () => {} }, serverUrl: 'http://x' })
  const store = createMemorySearchStore(`gateway-${Math.random()}`)
  const index = new SearchIndex(store)
  const bootMutations = new Map<string, MatrixEvent[]>()
  const g = gateway as unknown as {
    client?: typeof client
    search: SearchIndex
    live: boolean
    userIdleAt: number
    unavailableEmitted: Map<string, string>
    approvals: { stateFor: () => unknown }
    wireEvents(c: typeof client, mutations: typeof bootMutations): void
    startSearchBackfill(c: typeof client, mutations: typeof bootMutations): void
  }
  g.client = client
  g.search = index
  g.wireEvents(client, bootMutations)
  g.live = true
  gateway.subscribe((e) => events.push(e))
  return {
    gateway, g, index, store, events, client,
    boot: async () => {
      g.userIdleAt = 0
      g.startSearchBackfill(client, bootMutations)
      await vi.waitFor(() => expect(index.cursor(roomId)?.done).toBe(true))
    },
    page: () => gateway.getTimeline(channel, { cursor: 'older' as PageCursor }),
    redaction: (event: MatrixEvent) => fire(RoomEvent.Timeline, event, room, false, false, { liveEvent: true }),
    sync: (event: MatrixEvent) => fire(ClientEvent.Event, event),
    timeline: (event: MatrixEvent) => fire(RoomEvent.Timeline, event, room, false, false, { liveEvent: true }),
    key: async (raw: Raw, fail = false) => {
      const event = copies.get(raw.event_id!)!
      if (fail) {
        event.emit(MatrixEventEvent.Decrypted, event)
        return
      }
      vi.mocked(event.isDecryptionFailure).mockRestore()
      await event.attemptDecryption({
        decryptEvent: async () => ({ clearEvent: { type: raw.type, content: raw.content } }),
      } as never)
    },
  }
}

it.each([
  { inTimeline: false, done: true },
  { inTimeline: true, done: true },
  { inTimeline: false, done: false },
])('reconciles offline sync changes (in timeline=$inTimeline, done cursor=$done)', async ({ inTimeline, done }) => {
  const original = message('$target', 'original')
  const replacement = edit('$target', 'changed')
  const encrypted = new MatrixEvent(encrypt(replacement))
  const h = harness([], inTimeline ? [encrypted] : [])
  h.client.createMessagesRequest.mockResolvedValueOnce({ chunk: [original, message('$deleted', 'deleted')] })
  await h.page()
  const decrypt = vi.spyOn(h.client, 'decryptEventIfNeeded')
  if (done) h.index.setCursor({ roomId, done: true })
  h.g.live = false
  h.sync(encrypted)
  h.sync(deletion('$deleted'))
  h.g.live = true
  await h.boot()
  await vi.waitFor(() => expect(decrypt).toHaveBeenCalledWith(encrypted))
  await h.key(replacement, true)
  expect(h.index.get('$target')?.text).toBe('original')
  await h.key(replacement)
  expect(h.index.get('$target')?.text).toBe('changed')
  expect(h.index.get('$deleted')).toBeUndefined()
  expect((await h.store.load()).entries.map((entry) => entry.text)).toEqual(['changed'])
  expect(h.events.filter((e) => e.t.startsWith('message.'))).toEqual([])
  expect(h.client.createMessagesRequest).toHaveBeenCalledTimes(done ? 1 : 2)
})

it.each([false, true])('handles a live sync redaction once (timeline delivered=%s)', async (inTimeline) => {
  const h = harness([message('$target', 'original')])
  await h.page()
  const redaction = deletion('$target')
  if (inTimeline) h.redaction(redaction)
  h.sync(redaction)
  expect(h.events.filter((e) => e.t === 'message.removed')).toHaveLength(1)
  expect(h.index.get('$target')).toBeUndefined()
  expect((await h.store.load()).entries).toEqual([])
})

it.each(['plain', 'late key', 'other sender', 'other room', 'redacted target', 'own transaction', 'timeline first'] as const)(
  'routes a live edit outside the SDK window (%s)', async (variant) => {
    const target = message('$target', 'original')
    const h = harness([target])
    await h.page()
    const replacement = {
      ...edit('$target', 'changed'),
      sender: variant === 'other sender' ? '@other:tayet.local' : sender,
      unsigned: variant === 'own transaction' ? { transaction_id: 'own-edit' } : {},
    }
    if (variant === 'other room') {
      h.client.fetchRoomEvent.mockResolvedValueOnce({ ...target, room_id: '!other:tayet.local' })
    }
    if (variant === 'redacted target') {
      h.client.fetchRoomEvent.mockResolvedValueOnce({
        ...target, content: {}, unsigned: { redacted_because: deletion('$target').event as IEvent },
      })
    }
    const event = new MatrixEvent(variant === 'late key' ? encrypt(replacement) : replacement)
    if (variant === 'late key') h.client.reEmitter.reEmit(event)
    if (variant === 'timeline first') h.timeline(event)
    h.sync(event)
    if (variant === 'late key') {
      await h.key(replacement, true)
      expect(h.index.get('$target')?.text).toBe('original')
      await h.key(replacement)
    }
    if (variant === 'other sender' || variant === 'other room' || variant === 'redacted target' || variant === 'own transaction') {
      if (variant === 'own transaction') h.timeline(new MatrixEvent(replacement))
      expect(h.client.fetchRoomEvent).toHaveBeenCalledTimes(variant === 'own transaction' ? 0 : 1)
      await Promise.resolve()
      expect(h.index.get('$target')?.text).toBe('original')
      expect(h.events.filter((e) => e.t === 'message.edited')).toHaveLength(0)
      expect((await h.store.load()).entries.map((entry) => entry.text)).toEqual(['original'])
    } else {
      await vi.waitFor(() => expect(h.index.get('$target')?.text).toBe('changed'))
      h.timeline(new MatrixEvent(replacement))
      h.sync(new MatrixEvent(replacement))
      await Promise.resolve()
      expect(h.client.fetchRoomEvent).toHaveBeenCalledTimes(1)
      expect(h.events.filter((e) => e.t === 'message.edited')).toHaveLength(1)
      expect((await h.store.load()).entries.map((entry) => entry.text)).toEqual(['changed'])
    }
  },
)

it('backfills edited snapshots and reconciles an already completed room window on boot', async () => {
  const target = message('$target', 'first')
  const replacement = edit('$target', 'changed')
  const h = harness([message('~pending', 'pending'), replacement, bundle(target, replacement)])
  await h.boot()
  expect(h.index.get('$target')?.text).toBe('changed')
  expect(h.index.get('$edit')).toBeUndefined()
  expect(h.index.get('~pending')).toBeUndefined()
  const held = h.index.get('$target')!
  h.index.upsert([{ ...held, eventId: '$edit' }])
  await h.page()
  expect(h.index.get('$edit')).toBeUndefined()

  const restarted = harness([], [new MatrixEvent(message('$recent', 'recent')), deletion('$target')])
  restarted.index.upsert([held])
  restarted.index.setCursor({ roomId, done: true })
  await restarted.boot()
  await vi.waitFor(() => expect(restarted.index.get('$recent')?.text).toBe('recent'))
  expect(restarted.client.createMessagesRequest).not.toHaveBeenCalled()
  await restarted.page()
  expect(restarted.index.get('$target')).toBeUndefined()
  expect((await restarted.store.load()).entries.map((row) => row.eventId)).toEqual(['$recent'])
})

it.each([
  { closed: true, inWindow: true },
  { closed: false, inWindow: true },
  { closed: true, inWindow: false },
  { closed: false, inWindow: false },
])('ignores another sender’s request replacement in a strict page (close=$closed, in window=$inWindow)', async ({ closed, inWindow }) => {
  const requestText = 'request'
  const request = {
    ...message('$request', requestText),
    sender: '@a-abcdefgh2345:tayet.local',
    content: {
      msgtype: APPROVAL_MSGTYPE, body: requestText,
      [APPROVAL_BLOCK]: { options: [{ id: 'ok', label: 'Approve' }] },
    },
  }
  const body = closed ? requestText : 'changed request'
  const replacement = {
    ...edit('$request', body),
    content: {
      msgtype: APPROVAL_MSGTYPE, body: `* ${body}`,
      'm.new_content': {
        ...request.content, body,
        [APPROVAL_BLOCK]: { ...request.content[APPROVAL_BLOCK], closed },
      },
      'm.relates_to': { rel_type: 'm.replace', event_id: '$request' },
    },
  }
  const source = harness([request])
  await source.page()
  const held = source.index.get('$request')!
  expect(held.snapshot.body).toMatchObject({ kind: 'approval', text: requestText })

  const h = harness([replacement], inWindow ? [new MatrixEvent(request)] : [])
  h.index.upsert([held, { ...held, eventId: '$edit' }])

  expect((await h.page()).items).toEqual([])
  expect(h.index.get('$request')).toEqual(held)
  expect(h.index.get('$edit')).toBeUndefined()
  expect((await h.store.load()).entries).toEqual([held])
})

it.each([false, true])('holds a weak fallback without an edit date and upgrades it when readable (held=%s)', async (held) => {
  const original = message('$target', 'original')
  const replacement = edit('$target', 'latest', 30)
  const h = harness([bundle(original, encrypt(replacement))])
  if (held) {
    h.client.createMessagesRequest.mockResolvedValueOnce({ chunk: [bundle(original, edit('$target', 'held', 20))] })
    await h.page()
  }
  const stateFor = vi.spyOn(h.g.approvals, 'stateFor')
  await h.boot()
  expect(h.index.get('$target')?.text).toBe(held ? 'held' : 'original')
  expect(h.index.get('$target')?.snapshot.editedAt).toBe(held ? 20 : undefined)
  await h.key(replacement, true)
  expect(h.index.get('$target')?.text).toBe(held ? 'held' : 'original')
  await h.key(replacement)
  expect(h.index.get('$target')?.text).toBe('latest')
  expect(h.events.filter((e) => e.t.startsWith('message.'))).toEqual([])
  expect(stateFor).not.toHaveBeenCalled()
})

it.each([false, true])('backfill keys are isolated from the screen and respect removal (removed=%s)', async (removed) => {
  const original = message('$target', 'original')
  const h = harness([encrypt(original)])
  h.g.unavailableEmitted.set('$target', 'screen-copy')
  await h.boot()
  expect(h.index.get('$target')).toBeUndefined()
  if (removed) h.redaction(deletion('$target'))
  await h.key(original, true)
  expect(h.index.get('$target')).toBeUndefined()
  await h.key(original)
  expect(h.index.get('$target')?.text).toBe(removed ? undefined : 'original')
  expect((await h.store.load()).entries.map((entry) => entry.text)).toEqual(removed ? [] : ['original'])
  expect(h.client.reEmitter.reEmit).not.toHaveBeenCalled()
  expect(h.g.unavailableEmitted.get('$target')).toBe('screen-copy')
  expect(h.events.filter((e) => e.t === 'message.edited' || e.t === 'message.received')).toEqual([])
})

it('ignores raw backfill keys after the client changes', async () => {
  const original = message('$target', 'original')
  const h = harness([encrypt(original)])
  await h.boot()
  h.g.client = { ...h.client }
  await h.key(original)
  expect(h.index.get('$target')).toBeUndefined()
  expect((await h.store.load()).entries).toEqual([])
})

it.each([false, true])('screen keys upgrade in arrival order without refetching (edit first=%s)', async (editFirst) => {
  const original = message('$target', 'original')
  const replacement = edit('$target', 'latest')
  const h = harness([bundle(encrypt(original), encrypt(replacement))])
  expect((await h.page()).items[0]?.body.kind).toBe('unavailable')
  await h.key(original, true)
  for (const raw of editFirst ? [replacement, original] : [original, replacement]) await h.key(raw)
  const edits = h.events.flatMap((e) => e.t === 'message.edited' ? [e.message.body] : [])
  expect(edits).toEqual((editFirst ? ['latest'] : ['original', 'latest']).map((text) => ({ kind: 'text', text })))
  expect(h.index.get('$target')?.text).toBe('latest')
  expect(h.client.reEmitter.reEmit).toHaveBeenCalledTimes(1)
  expect(h.client.createMessagesRequest).toHaveBeenCalledTimes(1)
})

it.each(['original', 'edit'] as const)('a deleted screen copy with a late %s key stays out of both indexes', async (late) => {
  const original = message('$target', 'original')
  const replacement = edit('$target', 'latest')
  const h = harness([late === 'original' ? encrypt(original) : bundle(original, encrypt(replacement))])
  await h.page()
  h.redaction(deletion('$target'))
  await h.key(late === 'original' ? original : replacement)
  expect(h.index.get('$target')).toBeUndefined()
  expect((await h.store.load()).entries).toEqual([])
  expect(h.events.filter((e) => e.t === 'message.removed')).toHaveLength(1)
})

it('indexes a request from a raw page without reading approval state', async () => {
  const request: Raw = {
    ...message('$request', 'request'),
    sender: '@a-abcdefgh2345:tayet.local',
    content: {
      msgtype: APPROVAL_MSGTYPE, body: 'request',
      [APPROVAL_BLOCK]: { options: [{ id: 'ok', label: 'Approve' }] },
    },
  }
  const h = harness([request])
  const stateFor = vi.spyOn(h.g.approvals, 'stateFor')
  await h.boot()
  expect(h.index.approvals().map((item) => item.text)).toEqual(['request'])
  expect(stateFor).not.toHaveBeenCalled()
})

it.each([false, true])('reconciles original and edit keys in either order in the backfill (edit first=%s)', async (editFirst) => {
  const original = message('$target', 'original')
  const replacement = edit('$target', 'latest')
  const h = harness([bundle(encrypt(original), encrypt(replacement))])
  await h.boot()
  for (const raw of editFirst ? [replacement, original] : [original, replacement]) await h.key(raw)
  expect(h.index.get('$target')?.text).toBe('latest')
  expect((await h.store.load()).entries.map((entry) => entry.text)).toEqual(['latest'])
  expect(h.events.filter((e) => e.t.startsWith('message.'))).toEqual([])
})

it('does not apply an unreadable bundle sent by somebody else', async () => {
  const original = message('$target', 'original')
  const forged = { ...edit('$target', 'forged'), sender: '@other:tayet.local' }
  const h = harness([bundle(original, encrypt(forged)), encrypt(forged)])
  await h.boot()
  await h.key(forged)
  expect(h.index.get('$target')?.text).toBe('original')
  expect(h.index.get('$edit')).toBeUndefined()
})
