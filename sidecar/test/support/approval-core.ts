// The real approval core over a small timeline (no SDK client, no stack): a card is an event of the agent
// in the room; a write the queue takes lands in it (a new message is added, an edit becomes what its target
// shows), so a request created by one surface is closed, edited or sealed by another as the server would see
// it. The reader of answers is faked (open, unless the readings say otherwise). Messages have numeric ts.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalWatch, createApprovalCore, type CardReader, type CardReading } from '../../src/core/approvals'
import { ReadError, type Resolver } from '../../src/core/read'
import type { SendResult } from '../../src/core/queue'
import type { WriteJob } from '../../src/core/send'
import { createWriteFacade } from '../../src/core/write'

export const CORE_ME = '@a-abcdefghijkl:test.local'
export const CORE_ROOM = '!room:test.local'
const OPEN: CardReading = { state: { kind: 'open' }, closedAt: undefined, ignored: [], answerIds: [] }

export interface CoreEvent {
  id: string
  original: Record<string, unknown>
  // What the event shows now (the author's latest edit); absent → the original.
  shown?: Record<string, unknown>
  sender?: string
  // The first message of the thread it is a reply in.
  thread?: string
}

export interface CoreWorldOptions {
  conversation?: string
  // The agent's person token, as the surface under test knows it.
  meToken?: string
  events?: CoreEvent[]
  // Raw events only the server has (the seal reads them with their bundled edit).
  server?: Record<string, Record<string, unknown>>
  readings?: CardReading[]
  // Account ids joined to the room, besides the agent; their tokens are `tokenOf`'s.
  joined?: string[]
  tokenOf?: (userId: string) => string
  // Awaited before each read of the answers (a test pauses the answer check with it).
  beforeRead?: () => Promise<void>
  // The timeline shows an accepted edit only after `sync()`.
  lag?: boolean
  // Awaited before a write is accepted, with its position (from 1): a failure it returns is the queue's.
  beforeAccept?: (n: number) => Promise<SendResult | void>
}

export async function approvalCoreWorld(opts: CoreWorldOptions = {}) {
  const conversation = opts.conversation ?? 'CAAAAAAAAAA'
  const meToken = opts.meToken ?? 'UME00000000'
  const tokenOf = opts.tokenOf ?? ((u: string) => (u === CORE_ME ? meToken : 'U' + u.slice(1, 11).toUpperCase().replace(/[^A-Z2-7]/g, 'A').padEnd(10, 'A')))
  const events = new Map<string, CoreEvent>()
  const tsOfId = new Map<string, string>()
  const idOfTs = new Map<string, string>()
  let clock = 0
  const tsOf = (id: string): string => {
    let ts = tsOfId.get(id)
    if (ts === undefined) {
      ts = `1730000500.${String(++clock).padStart(6, '0')}`
      tsOfId.set(id, ts)
      idOfTs.set(ts, id)
    }
    return ts
  }
  const eventOf = (e: CoreEvent) => ({
    getId: () => e.id,
    getSender: () => e.sender ?? CORE_ME,
    getType: () => 'm.room.message',
    getTs: () => 1_000,
    getContent: () => e.shown ?? e.original,
    getOriginalContent: () => e.original,
    getWireContent: () => (e.thread !== undefined ? { 'm.relates_to': { rel_type: 'm.thread', event_id: e.thread } } : {}),
    getUnsigned: () => ({}),
    isRedacted: () => false,
    localRedactionEvent: () => null,
    isDecryptionFailure: () => false,
    isEncrypted: () => false,
    getClearContent: () => null,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
    status: null,
  })
  const add = (e: CoreEvent): void => {
    events.set(e.id, e)
    tsOf(e.id)
  }
  for (const e of opts.events ?? []) add(e)
  for (const id of Object.keys(opts.server ?? {})) tsOf(id)
  const room = {
    roomId: CORE_ROOM,
    getMyMembership: () => 'join',
    findEventById: (id: string) => {
      const e = events.get(id)
      return e === undefined ? undefined : eventOf(e)
    },
    getPendingEvents: () => [],
    relations: { getChildEventsForEvent: () => undefined },
  }
  // Changes with the test: someone may leave between two lookups.
  const joined = [CORE_ME, ...(opts.joined ?? [])]
  const resolver: Resolver = {
    roomAnyOf: (t) => {
      if (t !== conversation) throw new ReadError('conversation_not_found')
      return room as never
    },
    userOf: (t) => {
      const user = joined.find((u) => tokenOf(u) === t)
      if (user === undefined) throw new ReadError('user_not_found')
      return user
    },
    eventOf: (_r, ts) => {
      const id = idOfTs.get(ts)
      return id !== undefined ? Promise.resolve(id) : Promise.reject(new ReadError('message_not_found'))
    },
    tsOf: (_r, id) => tsOf(id),
    tsOfRelated: (_r, id) => Promise.resolve(tsOf(id)),
    tokenOfRoom: () => conversation,
    tokenOfPerson: (u) => tokenOf(u),
    file: () => undefined,
    noteFile: () => 'F',
  }
  const jobs: WriteJob[] = []
  const unseen: Array<() => void> = []
  let n = 0
  const readings = [...(opts.readings ?? [])]
  let last = OPEN
  const reader: CardReader = {
    read: async () => {
      await opts.beforeRead?.()
      last = readings.shift() ?? last
      return last
    },
  }
  const client = {
    getUserId: () => CORE_ME,
    getRoom: () => room,
    getJoinedRoomMembers: () => Promise.resolve({ joined: Object.fromEntries(joined.map((u) => [u, {}])) }),
    fetchRoomEvent: (_r: string, id: string) => Promise.resolve(opts.server?.[id] ?? { event_id: id, origin_server_ts: 2_000 }),
    decryptEventIfNeeded: () => Promise.resolve(),
    relations: () => Promise.resolve({ events: [] }),
    uploadContent: () => Promise.reject(new Error('no')),
    getMediaConfig: () => Promise.resolve({}),
    http: { authedRequest: () => Promise.reject(new Error('no')) },
  }
  const deps = {
    client: client as never,
    resolver,
    enqueue: async (job: WriteJob): Promise<SendResult> => {
      jobs.push(job)
      const at = ++n
      const id = `$sent${at}`
      const refused = await opts.beforeAccept?.(at)
      if (refused !== undefined) return refused
      if (job.kind === 'content') {
        const content = job.content
        const rel = content['m.relates_to'] as { rel_type?: string; event_id?: string } | undefined
        const target = rel?.rel_type === 'm.replace' && rel.event_id !== undefined ? events.get(rel.event_id) : undefined
        const show = (): void => {
          if (target !== undefined) target.shown = content['m.new_content'] as Record<string, unknown>
        }
        if (target !== undefined && opts.lag === true) unseen.push(show)
        else if (target !== undefined) show()
        else if (rel?.rel_type !== 'm.replace') add({ id, original: content })
      }
      return { ok: true, messageId: id }
    },
    onRevoked: () => {},
    log: () => {},
  }
  const dir = await mkdtemp(join(tmpdir(), 'approval-core-'))
  let seal: (roomId: string, eventId: string) => Promise<void> = () => Promise.resolve()
  const watch = new ApprovalWatch({
    file: join(dir, 'approvals.json'),
    reader,
    locate: () => Promise.resolve(null),
    seal: (r, e) => seal(r, e),
    personToken: tokenOf,
    emit: () => {},
    log: () => {},
    setTimer: () => () => {},
  })
  const core = createApprovalCore({ ...deps, reader, watch, personToken: tokenOf })
  seal = core.seal
  const write = createWriteFacade({ ...deps, editCard: core.editCard })
  return {
    conversation,
    core,
    write,
    jobs,
    events,
    joined,
    watch,
    sync: () => unseen.splice(0).forEach((show) => show()),
    // The ts of an event, and the event of a ts.
    tsOf,
    idOf: (ts: string) => idOfTs.get(ts),
    cleanup: async () => {
      await watch.saved()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

// The new content of a queued edit (or the content of a new message).
export const contentOf = (job: WriteJob | undefined): Record<string, unknown> => {
  const content = ((job as { content?: Record<string, unknown> } | undefined)?.content ?? {})
  return (content['m.new_content'] ?? content) as Record<string, unknown>
}
