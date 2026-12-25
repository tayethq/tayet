import { vi } from 'vitest'
import { MatrixEvent, type Room } from 'matrix-js-sdk'
import { buildCardContent } from '@tayet/shared/internal'
import { createAnchoredScheduler } from '../../src/core/anchored'
import { createCardCore, type CardWrite } from '../../src/core/cards'
import type { Resolver } from '../../src/core/read'
import type { SendResult } from '../../src/core/queue'
import type { WriteJob } from '../../src/core/send'
import { createWriteFacade, type WriteClient } from '../../src/core/write'

export const CONV = 'CAAAAAAAAAA'
export const ROOM = '!room:tayet.local'
export const ME = '@a-aaaaaaaaaaaa:tayet.local'
export const USER = '@alice:tayet.local'
export const card = (text: string): CardWrite => ({ text, blocks: [{ kind: 'header', text }] })
export const original = buildCardContent('Build', card('Build').blocks)

export function cardWorld(send?: (job: WriteJob) => Promise<SendResult>, queueIdle = () => true) {
  const events = new Map<string, MatrixEvent>()
  const pending: MatrixEvent[] = []
  const add = (id: string, content: Record<string, unknown> = original, sender = ME) =>
    events.set(id, new MatrixEvent({ event_id: id, sender, room_id: ROOM, type: 'm.room.message', origin_server_ts: 1000, content }))
  add('$first')
  add('$second')
  const room = {
    roomId: ROOM,
    getMyMembership: () => 'join',
    findEventById: (id: string) => events.get(id),
    getPendingEvents: () => pending,
  } as unknown as Room
  const eventOf = vi.fn((_room: Room, ts: string) => Promise.resolve('$' + ts))
  const resolver = {
    roomAnyOf: () => room,
    eventOf,
    userOf: () => USER,
    tokenOfPerson: (id: string) => id === ME ? 'UAAAAAAAAAA' : 'UBBBBBBBBBB',
    tokenOfRoom: () => CONV,
    tsOfRelated: (_room: Room, id: string) => Promise.resolve(id.slice(1)),
    tsOf: (_room: string, id: string) => id.slice(1),
  } as unknown as Resolver
  const fetchRoomEvent = vi.fn((_room: string, id: string): Promise<MatrixEvent['event']> => {
    if (id === '$accepted') return Promise.resolve({ origin_server_ts: 1000 })
    return Promise.reject(new Error('not found'))
  })
  const client = { getUserId: () => ME, getRoom: () => room, fetchRoomEvent } as unknown as WriteClient & { getRoom(id: string): Room }
  const jobs: WriteJob[] = []
  const logs: Record<string, unknown>[] = []
  const enqueue = async (job: WriteJob): Promise<SendResult> => {
    jobs.push(job)
    return send ? send(job) : { ok: true, messageId: '$accepted' }
  }
  const scheduler = createAnchoredScheduler(['panel', 'commands', 'card'], { queueIdle, log: (line) => logs.push(line) })
  const readMessage = vi.fn((conversation: string, id: string) => Promise.resolve({
    conversation, id, author: 'UAAAAAAAAAA', text: 'Build', mentionsMe: false, reactions: [],
  }))
  const deps = { client, resolver, enqueue, onRevoked: () => {}, log: (line: Record<string, unknown>) => logs.push(line) }
  const core = createCardCore({ ...deps, read: { message: readMessage }, scheduler })
  const facade = core.facade
  const write = createWriteFacade({ ...deps, onRemoved: core.dropFor })
  return { add, events, eventOf, facade, fetchRoomEvent, jobs, logs, pending, scheduler, write }
}
