import { describe, it, expect } from 'vitest'
import { MatrixEvent, RoomEvent, type IEvent } from 'matrix-js-sdk'
import { EDIT_REDACTION_FIELD, type Ctx } from '@tayet/shared/internal'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { SearchIndex } from '../src/acl/internal/search-index'
import { createMemorySearchStore } from '../src/acl/internal/search-store'
import type { AclTelemetry, DomainEvent } from '../src/acl'

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const roomId = '!room:tayet.local'
const ctx: Ctx = { mode: 'strict', telemetry: noopTelemetry, isDm: () => false, myUserId: '@me:tayet.local' }

const message = new MatrixEvent({
  room_id: roomId, event_id: '$target', type: 'm.room.message', sender: '@other:tayet.local',
  origin_server_ts: 1, content: { msgtype: 'm.text', body: 'original' },
})
const rawRedaction = (target: string, content = {}): IEvent => ({
  room_id: roomId, event_id: '$redaction', type: 'm.room.redaction',
  sender: '@other:tayet.local', origin_server_ts: 2, redacts: target, content, unsigned: {},
})
const redaction = (target: string, content = {}) => new MatrixEvent(rawRedaction(target, content))

async function harness(window: MatrixEvent[] = []) {
  const room = {
    roomId, findEventById: (id: string) => window.find((event) => event.getId() === id),
    getLiveTimeline: () => ({ getEvents: () => window }),
    relations: { getChildEventsForEvent: () => undefined },
  }
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const client = {
    getRoom: () => room, getUserId: () => ctx.myUserId,
    on: (name: string, handler: (...args: unknown[]) => void) => handlers.set(name, handler),
    off: (name: string) => handlers.delete(name),
  }
  const events: DomainEvent[] = []
  const store = createMemorySearchStore('delete-search')
  const index = new SearchIndex(store)
  await index.ready
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  const internal = gateway as unknown as {
    client: typeof client
    search: SearchIndex
    live: boolean
    reactionTargets: Map<string, string>
    wireEvents(sdkClient: typeof client): void
    translateAll(events: MatrixEvent[], ctx: Ctx): unknown[]
  }
  internal.client = client
  internal.search = index
  internal.live = true
  internal.wireEvents(client)
  gateway.subscribe((event) => events.push(event))
  const page = (...pageEvents: MatrixEvent[]) => internal.translateAll(pageEvents, ctx)
  page(message)
  expect(index.get('$target')?.text).toBe('original')
  return {
    index, store, page, events, reactionTargets: internal.reactionTargets,
    timeline: (event: MatrixEvent) => handlers.get(RoomEvent.Timeline)!(event, room, false, false, { liveEvent: true }),
    sdk: (event: MatrixEvent) => handlers.get(RoomEvent.Redaction)!(event, room),
  }
}

describe('search index removal (ADR-075)', () => {
  it.each(['redacted event', 'redaction'] as const)('removes the entry when a page brings a %s', async (kind) => {
    const h = await harness()
    const removed = kind === 'redacted event'
      ? new MatrixEvent({ ...message.event, content: {}, unsigned: { redacted_because: rawRedaction('$target') } })
      : redaction('$target')
    expect(h.page(removed)).toEqual([])
    h.page(message)
    expect(h.index.get('$target')).toBeUndefined()
    expect((await h.store.load()).entries).toEqual([])
  })

  it.each([false, true])('removes a live target once (held by the SDK=%s)', async (held) => {
    const h = await harness(held ? [message] : [])
    const removed = redaction('$target')
    h.timeline(removed)
    if (held) {
      expect(h.events).toEqual([])
      expect(h.index.get('$target')?.text).toBe('original')
      h.sdk(removed)
    }
    expect(h.events.filter((event) => event.t === 'message.removed')).toHaveLength(1)
    expect(h.index.get('$target')).toBeUndefined()
    expect((await h.store.load()).entries).toEqual([])
  })

  it('does not emit a removal for the own-edit marker', async () => {
    const h = await harness()
    h.timeline(redaction('$edit', { [EDIT_REDACTION_FIELD]: true }))
    expect(h.events).toEqual([])
    expect(h.index.get('$target')?.text).toBe('original')
  })

  it('routes a reaction redaction without removing a message', async () => {
    const h = await harness([message])
    h.reactionTargets.set('$reaction', '$target')
    h.timeline(redaction('$reaction'))
    expect(h.events.map((event) => event.t)).toEqual(['reaction.changed'])
    expect(h.reactionTargets.has('$reaction')).toBe(false)
    expect(h.index.get('$target')?.text).toBe('original')
  })
})
