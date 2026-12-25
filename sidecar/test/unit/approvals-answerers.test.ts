import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalWatch, CardListGoneError, createApprovalCore, createCardReader, type CardReader, type TrackedCard } from '../../src/core/approvals'
import { ReadError, type Resolver } from '../../src/core/read'
import type { SendResult } from '../../src/core/queue'
import type { WriteJob } from '../../src/core/send'
import { createWriteFacade } from '../../src/core/write'
import { personToken } from '../../src/api/ids'
import type { ApiEvent } from '../../src/api/contract'

// A card that names the only people whose answer counts, in the sidecar: the reader (an answer from
// anyone else is ignored like an agent's, by exact account id), the watch (no event and no seal for it; the
// file keeps only a mark; the list is read from the card's original content: a card whose list can never be
// read leaves the watch, one that cannot be read yet is tried again), and the facade (the request checked
// against the server's list of who is joined, never the sync's; mentions; state; close, PATCH and seal keep
// the list).

const ME = '@a-abcdefghijkl:test.local'
const OTHER_AGENT = '@a-zzzzzzzzzzzz:test.local'
const CUSTODY = '@cofre:test.local'
const SYSTEM = '@system:test.local'
const ROOM = '!room:test.local'
const CARD = '$card'
const CONV = 'CAAAAAAAAAA'
const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' as const },
  { id: 'reject', label: 'Rejeitar' },
]
const ACCOUNTS = { custodian: CUSTODY, systemAccount: SYSTEM }
const [A, B, C, D] = ['@ana:test.local', '@bia:test.local', '@caio:test.local', '@duda:test.local']
const t = personToken

// ── Fakes ─────────────────────────────────────────────────────────────────────────────────────────
interface Raw {
  id: string
  sender: string
  ts: number
  option?: string
}

class FakeEvent extends EventEmitter {
  constructor(public raw: Raw) {
    super()
  }
  getId = () => this.raw.id
  getSender = () => this.raw.sender
  getTs = () => this.raw.ts
  getType = () => 'm.room.message'
  isDecryptionFailure = () => false
  isEncrypted = () => true
  getClearContent = () => ({})
  isRedacted = () => false
  getContent = () => ({ msgtype: 'io.tayet.approval.response', 'io.tayet.approval.response': { option: this.raw.option } })
  getWireContent = () => ({ 'm.relates_to': { rel_type: 'io.tayet.response', event_id: CARD } })
}
const answer = (id: string, sender: string, ts: number, option: string) => new FakeEvent({ id, sender, ts, option })

// A real reader over a fake server whose answers can grow between reads. No table of people anywhere.
function serverReader(pages: FakeEvent[][]) {
  const client = {
    fetchRelations: vi.fn((_room: string, _card: string, relType: string, _type: unknown, opts: { from?: string }) => {
      const list = relType === 'm.replace' ? [[]] : pages
      const i = opts.from === undefined ? 0 : Number(opts.from)
      return Promise.resolve({ chunk: list[i] ?? [], ...(i + 1 < list.length && { next_batch: String(i + 1) }) })
    }),
    getEventMapper: () => (raw: unknown) => raw,
    decryptEventIfNeeded: () => Promise.resolve(),
  }
  return createCardReader(client as never, () => ACCOUNTS, () => ME)
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

// ── Reader ───────────────────────────────────────────────────────────────────────────────────────────
describe('card reader with a list of who may answer', () => {
  it('an answer from outside the list is ignored with its own reason; the named one decides the card', async () => {
    const r = serverReader([[answer('$a', A, 1, 'approve'), answer('$o', OTHER_AGENT, 2, 'approve'), answer('$b', B, 3, 'reject')]])
    const out = await r.read(ROOM, CARD, OPTIONS, { answerers: [B, C] })
    expect(out.state).toEqual({ kind: 'answered', by: B, at: 3, option: 'reject' })
    expect(out.decidedId).toBe('$b')
    expect(out.ignored).toEqual([
      { eventId: '$a', reason: 'not-an-answerer' },
      { eventId: '$o', reason: 'not-a-person' },
    ])
  })

  it('only answers from outside: open, each one a line', async () => {
    const out = await serverReader([[answer('$a', A, 1, 'approve'), answer('$d', D, 2, 'approve')]]).read(ROOM, CARD, OPTIONS, { answerers: [B] })
    expect(out.state).toEqual({ kind: 'open' })
    expect(out.ignored.map((i) => i.reason)).toEqual(['not-an-answerer', 'not-an-answerer'])
  })

  it('with needed: a quorum among the named; an answer from outside takes no place', async () => {
    const r = serverReader([[answer('$b', B, 1, 'approve'), answer('$a', A, 2, 'approve'), answer('$c', C, 3, 'reject')]])
    const out = await r.read(ROOM, CARD, OPTIONS, { needed: 2, answerers: [B, C] })
    expect(out.counted).toEqual([
      { eventId: '$b', by: B, at: 1, option: 'approve' },
      { eventId: '$c', by: C, at: 3, option: 'reject' },
    ])
    expect(out.ignored).toEqual([{ eventId: '$a', reason: 'not-an-answerer' }])
  })

  it('guard: a list of person tokens decides nothing — the named person’s own answer does not match its token', async () => {
    const out = await serverReader([[answer('$b', B, 1, 'approve')]]).read(ROOM, CARD, OPTIONS, { answerers: [t(B)] })
    expect(out.state).toEqual({ kind: 'open' })
    expect(out.ignored).toEqual([{ eventId: '$b', reason: 'not-an-answerer' }])
  })

  it('without a list the first person decides (unchanged)', async () => {
    const out = await serverReader([[answer('$a', A, 1, 'approve'), answer('$b', B, 3, 'reject')]]).read(ROOM, CARD, OPTIONS)
    expect(out.state).toEqual({ kind: 'answered', by: A, at: 1, option: 'approve' })
  })
})

// ── Watch ────────────────────────────────────────────────────────────────────────────────────────────
// `list`: what reading the card's original content gives (or throws), each time the watch asks.
async function watchWorld(pages: FakeEvent[][], opts: { reader?: CardReader; list?: () => Promise<string[]>; noList?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'approvals-answerers-'))
  const file = join(dir, 'approvals.json')
  const events: ApiEvent[] = []
  const logs: Array<Record<string, unknown>> = []
  const seals: string[] = []
  const order: string[] = []
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const listCalls: string[] = []
  const watch = new ApprovalWatch({
    file,
    reader: opts.reader ?? serverReader(pages),
    locate: () => Promise.resolve({ roomId: ROOM, eventId: CARD }),
    seal: (_room, eventId) => {
      seals.push(eventId)
      order.push('seal')
      return Promise.resolve()
    },
    ...(opts.noList !== true && {
      answerers: (_room: string, eventId: string) => {
        listCalls.push(eventId)
        order.push('list')
        return (opts.list ?? (() => Promise.resolve([B, C])))()
      },
    }),
    personToken: t,
    emit: (e) => {
      order.push('emit')
      events.push(e)
    },
    log: (l) => logs.push(l),
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
  })
  const touch = async (): Promise<void> => {
    watch.noteEvent({ getWireContent: () => ({ 'm.relates_to': { rel_type: 'io.tayet.response', event_id: CARD } }), getType: () => 'm.room.message' } as never)
    await flush()
  }
  const fire = async (): Promise<void> => {
    const live = timers.filter((x) => !x.cancelled)
    timers.length = 0
    for (const x of live) x.fn()
    await flush()
  }
  return {
    watch,
    events,
    logs,
    seals,
    order,
    timers,
    listCalls,
    file,
    dir,
    touch,
    fire,
    onDisk: async (): Promise<unknown> => {
      await watch.saved()
      return JSON.parse(await readFile(file, 'utf8'))
    },
    cleanup: async () => {
      await watch.saved()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const BASE: TrackedCard = { conversation: CONV, id: '1730900000.000001', options: OPTIONS }

describe('approval watch with a list of who may answer', () => {
  it('a card just sent: the ids it was sent with decide; the file says only that it has a list', async () => {
    const page: FakeEvent[] = [answer('$a', A, 10, 'approve')]
    const w = await watchWorld([page])
    await w.watch.track({ ...BASE, named: true, answererIds: [B, C] }, { roomId: ROOM, eventId: CARD })
    await flush()
    const disk = await w.onDisk()
    expect(disk).toEqual({ cards: [{ ...BASE, named: true }] })
    expect(JSON.stringify(disk)).not.toMatch(/@|U[A-Z2-7]{10}/)
    expect(w.listCalls).toEqual([])
    expect(w.events).toEqual([])
    expect(w.seals).toEqual([])
    expect(w.logs).toContainEqual({ evt: 'approval-answer-ignored', reason: 'not-an-answerer' })
    expect(JSON.stringify(w.logs)).not.toMatch(/[!$@]/)

    page.push(answer('$c', C, 20, 'reject'))
    await w.touch()
    expect(w.events).toEqual([{ type: 'approval.answered', conversation: CONV, id: BASE.id, option: 'reject', by: t(C), at: 20 }])
    expect(w.seals).toEqual([CARD])
    expect(await w.onDisk()).toEqual({ cards: [] })
    await w.cleanup()
  })

  it('guard: after the boot, someone not on the card’s original list — that person’s answer neither emits nor seals', async () => {
    const page: FakeEvent[] = [answer('$d', D, 10, 'approve')]
    const w = await watchWorld([page], { list: () => Promise.resolve([B]) })
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, named: true }] }))
    await w.watch.load()
    w.watch.recheckAll()
    await flush()
    expect(w.listCalls).toEqual([CARD])
    expect(w.events).toEqual([])
    expect(w.seals).toEqual([])
    page.push(answer('$b', B, 20, 'approve'))
    await w.touch()
    expect(w.events).toMatchObject([{ type: 'approval.answered', by: t(B), option: 'approve' }])
    expect(w.seals).toEqual([CARD])
    await w.cleanup()
  })

  it('the card cannot be read: nothing is judged, the read-failure line with its stage, a retry; once it reads, the named answer emits and seals', async () => {
    let fail = true
    const reads: unknown[] = []
    const real = serverReader([[answer('$a', A, 5, 'approve'), answer('$b', B, 10, 'approve')]])
    const reader: CardReader = {
      read: (r, c, o, opts) => {
        reads.push(opts?.answerers)
        return real.read(r, c, o, opts)
      },
    }
    const w = await watchWorld([], { reader, list: () => (fail ? Promise.reject(new Error('down')) : Promise.resolve([B])) })
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, named: true }] }))
    await w.watch.load()
    w.watch.recheckAll()
    await flush()
    expect(reads).toEqual([])
    expect(w.events).toEqual([])
    expect(w.seals).toEqual([])
    expect(w.logs).toContainEqual({ evt: 'approval-check-failed', stage: 'answerers' })
    expect(w.timers.filter((x) => !x.cancelled)).toHaveLength(1)
    fail = false
    await w.fire()
    expect(reads).toEqual([[B]])
    expect(w.events).toMatchObject([{ type: 'approval.answered', by: t(B), option: 'approve' }])
    expect(w.seals).toEqual([CARD])
    await w.cleanup()
  })

  it('without a way to read the card, a card with a list is never judged (never as one without a list)', async () => {
    const w = await watchWorld([[answer('$a', A, 5, 'approve')]], { noList: true })
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, named: true }] }))
    await w.watch.load()
    w.watch.recheckAll()
    await flush()
    expect(w.events).toEqual([])
    expect(w.logs).toContainEqual({ evt: 'approval-check-failed', stage: 'answerers' })
    await w.cleanup()
  })

  it('the boot with a partial card and a list: the card is read before what is missing goes out', async () => {
    const w = await watchWorld([[answer('$b', B, 10, 'approve'), answer('$a', A, 15, 'approve'), answer('$c', C, 20, 'reject')]])
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, needed: 2, emitted: [{ by: t(B), at: 10 }], named: true }] }))
    await w.watch.load()
    w.watch.recheckAll()
    await flush()
    expect(w.order).toEqual(['list', 'emit', 'seal'])
    expect(w.events).toEqual([{ type: 'approval.answered', conversation: CONV, id: BASE.id, option: 'reject', by: t(C), at: 20, count: 2, needed: 2 }])
    await w.cleanup()
  })

  it('the boot drops an entry whose list mark breaks the rule', async () => {
    const w = await watchWorld([], { reader: { read: () => Promise.resolve({ state: { kind: 'open' }, closedAt: undefined, ignored: [], answerIds: [] }) } })
    const bad = [
      { ...BASE, id: '1.000002', named: false },
      { ...BASE, id: '1.000003', named: 'yes' },
      { ...BASE, id: '1.000004', named: [t(B)] },
    ]
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, named: true }, ...bad] }))
    await w.watch.load()
    expect(w.watch.size).toBe(1)
    await w.cleanup()
  })

  it('an entry with the old key of person tokens and no mark: the key is ignored; the entry loads as a card without a list and the next write drops the key', async () => {
    const page: FakeEvent[] = [answer('$d', D, 10, 'approve')]
    const w = await watchWorld([page], { list: () => Promise.resolve([B]) })
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, answerers: [t(B)] }] }))
    await w.watch.load()
    expect(w.watch.size).toBe(1)
    w.watch.recheckAll()
    await flush()
    expect(w.listCalls).toEqual([])
    expect(w.events).toMatchObject([{ type: 'approval.answered', by: t(D), option: 'approve' }])
    expect(w.seals).toEqual([CARD])
    expect(await w.onDisk()).toEqual({ cards: [] })
    await w.cleanup()
  })

  it('an entry with the old key beside the mark: loads with the mark only; the list is read from the card', async () => {
    const page: FakeEvent[] = [answer('$d', D, 10, 'approve')]
    const w = await watchWorld([page], { list: () => Promise.resolve([B]) })
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, named: true, answerers: [t(D)] }] }))
    await w.watch.load()
    w.watch.recheckAll()
    await flush()
    expect(w.listCalls).toEqual([CARD])
    expect(w.events).toEqual([])
    expect(w.seals).toEqual([])
    await w.cleanup()
  })

  it('a card whose list can never be read (CardListGoneError): out of the watch on the first pass — no retry, no event, no seal, one line without ids', async () => {
    const w = await watchWorld([[answer('$a', A, 5, 'approve')]], { list: () => Promise.reject(new CardListGoneError()) })
    await writeFile(w.file, JSON.stringify({ cards: [{ ...BASE, named: true }] }))
    await w.watch.load()
    w.watch.recheckAll()
    await flush()
    expect(w.listCalls).toEqual([CARD])
    expect(w.watch.size).toBe(0)
    expect(w.timers.filter((x) => !x.cancelled)).toHaveLength(0)
    expect(w.events).toEqual([])
    expect(w.seals).toEqual([])
    expect(w.logs.filter((l) => l.evt !== 'approvals-loaded')).toEqual([{ evt: 'approval-card-gone', stage: 'answerers' }])
    expect(await w.onDisk()).toEqual({ cards: [] })
    await w.cleanup()
  })
})

// ── Facade ───────────────────────────────────────────────────────────────────────────────────────────
const cardContent = (block: Record<string, unknown> = {}) => ({ msgtype: 'io.tayet.approval', body: 'Publicar?', 'io.tayet.approval': { options: OPTIONS, ...block } })

// `cards`: in the local timeline. `server`: raw events only the server has; `unfetched`: ids whose fetch fails.
async function facadeWorld(
  opts: {
    joined?: string[]
    membersFail?: boolean
    token?: (userId: string) => string
    cards?: Array<{ id: string; original: Record<string, unknown>; shown?: Record<string, unknown>; utd?: boolean; undecrypted?: boolean; redacted?: boolean }>
    server?: Record<string, Record<string, unknown>>
    unfetched?: string[]
  } = {},
) {
  const local = new Map(
    (opts.cards ?? []).map((e) => [
      e.id,
      {
        getId: () => e.id,
        getSender: () => ME,
        getType: () => 'm.room.message',
        getTs: () => 1_000,
        getContent: () => e.shown ?? e.original,
        getOriginalContent: () => e.original,
        getWireContent: () => ({}),
        isRedacted: () => e.redacted === true,
        localRedactionEvent: () => null,
        isDecryptionFailure: () => e.utd === true,
        isEncrypted: () => true,
        getClearContent: () => (e.undecrypted === true ? null : e.original),
        replacingEvent: () => null,
        replacingEventId: () => undefined,
        status: null,
      },
    ]),
  )
  const room = { roomId: ROOM, getMyMembership: () => 'join', findEventById: (id: string) => local.get(id), getPendingEvents: () => [], relations: { getChildEventsForEvent: () => undefined } }
  // The table of people the sync built knows only A: anyone else named must come from the server's answer.
  const resolver: Resolver = {
    roomAnyOf: (tok) => {
      if (tok !== CONV) throw new ReadError('conversation_not_found')
      return room as never
    },
    userOf: (tok) => {
      if (tok === t(A)) return A
      throw new ReadError('user_not_found')
    },
    eventOf: (_r, ts) => (ts.startsWith('ts-') ? Promise.resolve(ts.slice(3)) : Promise.reject(new ReadError('message_not_found'))),
    tsOf: (_r, id) => `ts-${id}`,
    tsOfRelated: (_r, id) => Promise.resolve(`ts-${id}`),
    tokenOfRoom: () => CONV,
    tokenOfPerson: (u) => t(u),
    file: () => undefined,
    noteFile: () => 'F',
  }
  const jobs: WriteJob[] = []
  let n = 0
  const reads: unknown[] = []
  const cardReader: CardReader = {
    read: (_room, _card, _options, o = {}) => {
      reads.push(o.answerers)
      return Promise.resolve({ state: { kind: 'open' }, closedAt: undefined, ignored: [], answerIds: [] })
    },
  }
  const joined = opts.joined ?? [ME, A, B, C, OTHER_AGENT, CUSTODY, SYSTEM]
  const getJoinedRoomMembers = vi.fn(() =>
    opts.membersFail === true ? Promise.reject(new Error('down')) : Promise.resolve({ joined: Object.fromEntries(joined.map((u) => [u, { display_name: 'x' }])) }),
  )
  const logs: Array<Record<string, unknown>> = []
  const client = {
    getUserId: () => ME,
    getRoom: () => room,
    getJoinedRoomMembers,
    fetchRoomEvent: (_r: string, id: string) =>
      opts.unfetched?.includes(id) === true ? Promise.reject(new Error('down')) : Promise.resolve(opts.server?.[id] ?? { event_id: id, origin_server_ts: 2_000 }),
    decryptEventIfNeeded: () => Promise.resolve(),
    relations: () => Promise.resolve({ events: [] }),
  }
  const deps = {
    client: client as never,
    resolver,
    enqueue: (job: WriteJob): Promise<SendResult> => {
      jobs.push(job)
      return Promise.resolve({ ok: true, messageId: `$sent${++n}` })
    },
    onRevoked: () => {},
    log: (l: Record<string, unknown>) => logs.push(l),
  }
  const dir = await mkdtemp(join(tmpdir(), 'approvals-answerers-facade-'))
  let seal: (roomId: string, eventId: string) => Promise<void> = () => Promise.resolve()
  const watch = new ApprovalWatch({
    file: join(dir, 'approvals.json'),
    reader: cardReader,
    locate: () => Promise.resolve({ roomId: ROOM, eventId: CARD }),
    seal: (r, e) => seal(r, e),
    personToken: t,
    emit: () => {},
    log: () => {},
    setTimer: () => () => {},
  })
  const core = createApprovalCore({ ...deps, reader: cardReader, watch, ...(opts.token !== undefined && { personToken: opts.token }) })
  seal = core.seal
  const write = createWriteFacade({ ...deps, editCard: core.editCard })
  return {
    core,
    write,
    jobs,
    reads,
    logs,
    watch,
    dir,
    getJoinedRoomMembers,
    cleanup: async () => {
      await watch.saved()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const contentOf = (job: WriteJob | undefined): Record<string, unknown> => (job as { content?: Record<string, unknown> } | undefined)?.content ?? {}
const block = (job: WriteJob | undefined): unknown => {
  const content = contentOf(job)
  return ((content['m.new_content'] ?? content) as Record<string, unknown>)['io.tayet.approval']
}
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (err) {
    return (err as { code: string }).code
  }
}

describe('approval facade with a list of who may answer', () => {
  it('request: the list in the block, the named mentioned after the asked ones, kept by the watch as a mark only', async () => {
    const f = await facadeWorld()
    const out = await f.core.facade.request(CONV, { text: 'Publicar?', options: OPTIONS, mentions: [t(A)], answerers: [t(B), t(C)] })
    expect(f.getJoinedRoomMembers).toHaveBeenCalledTimes(1)
    expect(block(f.jobs[0])).toEqual({ options: OPTIONS, answerers: [B, C] })
    expect(contentOf(f.jobs[0])['m.mentions']).toEqual({ user_ids: [A, B, C] })
    expect(out.mentions).toEqual([t(A), t(B), t(C)])
    expect(out.approval).toEqual({ options: OPTIONS, state: 'open', answerers: [t(B), t(C)] })
    await f.watch.saved()
    const disk = JSON.parse(await readFile(join(f.dir, 'approvals.json'), 'utf8')) as unknown
    expect(disk).toEqual({ cards: [{ conversation: CONV, id: 'ts-$sent1', options: OPTIONS, named: true }] })
    expect(JSON.stringify(disk)).not.toMatch(/@|U[A-Z2-7]{10}/)
    // The rule gets the account ids the server returned, never the tokens.
    expect(f.reads[0]).toEqual([B, C])
    await f.cleanup()
  })

  it('a named person already mentioned is mentioned once; with needed, the list rides beside it', async () => {
    const f = await facadeWorld()
    await f.core.facade.request(CONV, { text: 'x', options: OPTIONS, mentions: [t(A)], answerers: [t(A), t(B)], needed: 2 })
    expect(block(f.jobs[0])).toEqual({ options: OPTIONS, needed: 2, answerers: [A, B] })
    expect(contentOf(f.jobs[0])['m.mentions']).toEqual({ user_ids: [A, B] })
    await f.cleanup()
  })

  it('a person on the server’s list whom the local table does not know yet is accepted', async () => {
    const f = await facadeWorld({ joined: [ME, A, D] })
    await f.core.facade.request(CONV, { text: 'x', options: OPTIONS, answerers: [t(D)] })
    expect(block(f.jobs[0])).toEqual({ options: OPTIONS, answerers: [D] })
    await f.cleanup()
  })

  it('each refusal: invalid_argument and nothing sent', async () => {
    const f = await facadeWorld({ joined: [ME, A, B, OTHER_AGENT, CUSTODY, SYSTEM] })
    const cases: Array<[string, unknown, number?]> = [
      ['empty', []],
      ['more than 25', Array.from({ length: 26 }, (_, i) => t(`@p${i}:test.local`))],
      ['repeated', [t(B), t(B)]],
      ['needed larger than the list', [t(A), t(B)], 3],
      ['not a token', [B]],
      ['not a list', t(B)],
      ['unknown token', ['UAAAAAAAAAA']],
      ['an agent', [t(OTHER_AGENT)]],
      ['the custody account', [t(CUSTODY)]],
      ['system', [t(SYSTEM)]],
      ['the agent itself', [t(ME)]],
      ['a person who left (not on the server’s list)', [t(C)]],
      ['one good, one outside', [t(A), t(C)]],
    ]
    for (const [label, answerers, needed] of cases) {
      const req = { text: 'x', options: OPTIONS, answerers: answerers as string[], ...(needed !== undefined && { needed }) }
      expect(await code(f.core.facade.request(CONV, req)), label).toBe('invalid_argument')
    }
    expect(f.jobs).toEqual([])
    expect(f.watch.size).toBe(0)
    await f.cleanup()
  })

  it('the server’s list cannot be read: upstream_failed, nothing sent, no fallback to the local list', async () => {
    const f = await facadeWorld({ membersFail: true })
    // A is in the local table; the request still fails.
    expect(await code(f.core.facade.request(CONV, { text: 'x', options: OPTIONS, answerers: [t(A)] }))).toBe('upstream_failed')
    expect(f.jobs).toEqual([])
    expect(f.logs).toContainEqual({ evt: 'approval-members-unavailable' })
    await f.cleanup()
  })

  it('a request without the list does not ask the server', async () => {
    const f = await facadeWorld()
    await f.core.facade.request(CONV, { text: 'x', options: OPTIONS, mentions: [t(A)] })
    expect(f.getJoinedRoomMembers).not.toHaveBeenCalled()
    expect(block(f.jobs[0])).toEqual({ options: OPTIONS })
    await f.cleanup()
  })

  it('state of an own card: the list shown as person tokens, and the reader is handed the account ids', async () => {
    const f = await facadeWorld({ cards: [{ id: '$c', original: cardContent({ answerers: [B, C] }) }] })
    const out = await f.core.facade.state(CONV, 'ts-$c')
    expect(out.approval).toEqual({ options: OPTIONS, state: 'open', answerers: [t(B), t(C)] })
    expect(f.reads).toEqual([[B, C]])
    // Another agent's card: the options and the list, no state.
    expect(await f.core.approvalOf(ROOM, '$x', OPTIONS, false, undefined, [B])).toEqual({ options: OPTIONS, answerers: [t(B)] })
    await f.cleanup()
  })

  it('a list on the card that breaks the rule: not_approval, no write', async () => {
    const f = await facadeWorld({
      cards: [
        { id: '$empty', original: cardContent({ answerers: [] }) },
        { id: '$short', original: cardContent({ needed: 3, answerers: [B, C] }) },
      ],
    })
    expect(await code(f.core.facade.state(CONV, 'ts-$empty'))).toBe('not_approval')
    expect(await code(f.core.facade.close(CONV, 'ts-$short'))).toBe('not_approval')
    expect(f.jobs).toEqual([])
    await f.cleanup()
  })

  it('close, PATCH and seal carry the original list', async () => {
    const f = await facadeWorld({
      cards: [
        { id: '$close', original: cardContent({ answerers: [B] }) },
        { id: '$open', original: cardContent({ answerers: [B] }) },
        { id: '$seal', original: cardContent({ answerers: [B] }) },
      ],
    })
    const closed = await f.core.facade.close(CONV, 'ts-$close')
    expect(block(f.jobs[0])).toEqual({ options: OPTIONS, answerers: [B], closed: true })
    expect(closed.approval).toMatchObject({ answerers: [t(B)] })
    await f.write.edit(CONV, 'ts-$open', 'Novo pedido')
    expect(block(f.jobs[1])).toEqual({ options: OPTIONS, answerers: [B] })
    await f.core.seal(ROOM, '$seal')
    expect(block(f.jobs[2])).toEqual({ options: OPTIONS, answerers: [B], closed: true })
    await f.cleanup()
  })

  it('the watch’s read of a card: the account ids of the ORIGINAL content, not of a later edit; removed or read without a valid list → CardListGoneError; not fetched or not decrypted → another error', async () => {
    const f = await facadeWorld({
      cards: [
        { id: '$edited', original: cardContent({ answerers: [B, C] }), shown: cardContent({ answerers: [D] }) },
        { id: '$plain', original: cardContent() },
        { id: '$utd', original: cardContent({ answerers: [B] }), utd: true },
        { id: '$undecrypted', original: cardContent({ answerers: [B] }), undecrypted: true },
        { id: '$gone', original: cardContent({ answerers: [B] }), redacted: true },
        { id: '$bad', original: cardContent({ answerers: [B, B] }) },
      ],
      // As the server serves a removed event: pruned, with the removal under unsigned.
      server: {
        $serverGone: { event_id: '$serverGone', type: 'm.room.encrypted', sender: ME, room_id: ROOM, origin_server_ts: 2_000, content: {}, unsigned: { redacted_because: { type: 'm.room.redaction', event_id: '$r', sender: ME, redacts: '$serverGone', content: {} } } },
        $serverPlain: { event_id: '$serverPlain', type: 'm.room.message', sender: ME, room_id: ROOM, origin_server_ts: 2_000, content: { msgtype: 'm.text', body: 'oi' } },
      },
      unfetched: ['$unfetched'],
    })
    expect(await f.core.answerersOf(ROOM, '$edited')).toEqual([B, C])
    const kind = async (id: string): Promise<string> => {
      try {
        await f.core.answerersOf(ROOM, id)
        return 'ok'
      } catch (err) {
        return err instanceof CardListGoneError ? 'gone' : 'transient'
      }
    }
    for (const id of ['$plain', '$gone', '$bad', '$serverGone', '$serverPlain']) expect(await kind(id), id).toBe('gone')
    for (const id of ['$utd', '$undecrypted', '$unfetched']) expect(await kind(id), id).toBe('transient')
    await f.cleanup()
  })

  it('the watch over the real read of the card: removed, or read with no list → out on the first pass; not fetched or not decrypted → retry; never judged without the list', async () => {
    const f = await facadeWorld({
      cards: [
        { id: '$gone', original: cardContent({ answerers: [B] }), redacted: true },
        { id: '$plain', original: cardContent() },
        { id: '$utd', original: cardContent({ answerers: [B] }), utd: true },
        { id: '$undecrypted', original: cardContent({ answerers: [B] }), undecrypted: true },
      ],
      unfetched: ['$unfetched'],
    })
    for (const [eventId, out] of [['$gone', 'gone'], ['$plain', 'gone'], ['$utd', 'retry'], ['$undecrypted', 'retry'], ['$unfetched', 'retry']] as const) {
      const reads: unknown[] = []
      const timers: unknown[] = []
      const logs: Array<Record<string, unknown>> = []
      const events: ApiEvent[] = []
      const seals: string[] = []
      const dir = await mkdtemp(join(tmpdir(), 'approvals-answerers-gone-'))
      const watch = new ApprovalWatch({
        file: join(dir, 'approvals.json'),
        reader: { read: (_r, _c, _o, o) => (reads.push(o), Promise.resolve({ state: { kind: 'open' }, closedAt: undefined, ignored: [], answerIds: [] })) },
        locate: () => Promise.resolve({ roomId: ROOM, eventId }),
        seal: (_r, e) => (seals.push(e), Promise.resolve()),
        answerers: (r, e) => f.core.answerersOf(r, e),
        personToken: t,
        emit: (e) => events.push(e),
        log: (l) => logs.push(l),
        setTimer: (fn) => (timers.push(fn), () => {}),
      })
      await writeFile(join(dir, 'approvals.json'), JSON.stringify({ cards: [{ ...BASE, named: true }] }))
      await watch.load()
      watch.recheckAll()
      await flush()
      expect(reads, eventId).toEqual([])
      expect(events, eventId).toEqual([])
      expect(seals, eventId).toEqual([])
      if (out === 'gone') {
        expect(watch.size, eventId).toBe(0)
        expect(timers, eventId).toHaveLength(0)
        expect(logs.filter((l) => l.evt !== 'approvals-loaded'), eventId).toEqual([{ evt: 'approval-card-gone', stage: 'answerers' }])
      } else {
        expect(watch.size, eventId).toBe(1)
        expect(timers, eventId).toHaveLength(1)
        expect(logs.filter((l) => l.evt !== 'approvals-loaded'), eventId).toEqual([{ evt: 'approval-check-failed', stage: 'answerers' }])
      }
      await watch.saved()
      await rm(dir, { recursive: true, force: true })
    }
    await f.cleanup()
  })

  it('a requested token that matches two joined people: invalid_argument and nothing sent', async () => {
    // A token function that gives B and C the same token, to make the match ambiguous.
    const token = (u: string): string => (u === C ? t(B) : t(u))
    const f = await facadeWorld({ token })
    expect(await code(f.core.facade.request(CONV, { text: 'x', options: OPTIONS, answerers: [t(B)] }))).toBe('invalid_argument')
    expect(f.jobs).toEqual([])
    // The same request without the clash goes out.
    const g = await facadeWorld({ token, joined: [ME, A, B] })
    await g.core.facade.request(CONV, { text: 'x', options: OPTIONS, answerers: [t(B)] })
    expect(block(g.jobs[0])).toEqual({ options: OPTIONS, answerers: [B] })
    await f.cleanup()
    await g.cleanup()
  })

  it('prepare: every check of the request, against the server, and nothing is sent; the send looks at nobody again', async () => {
    const f = await facadeWorld({ joined: [ME, A, B, D, OTHER_AGENT, CUSTODY, SYSTEM] })
    const prepare = (g: typeof f, answerers: string[], over: Record<string, unknown> = {}, conversation = CONV) =>
      g.core.facade.prepare(conversation, { text: 'x', options: OPTIONS, answerers, ...over })
    // Accepted: people joined now, the local table knowing them or not.
    const ready = await prepare(f, [t(A), t(D)])
    expect(f.getJoinedRoomMembers).toHaveBeenCalledTimes(1)
    expect(f.jobs).toEqual([])
    // What was checked is what goes, also when the members can no longer be read.
    f.getJoinedRoomMembers.mockImplementation(() => Promise.reject(new Error('down')))
    const sent = await ready.send()
    expect(f.getJoinedRoomMembers).toHaveBeenCalledTimes(1)
    expect(sent.approval?.answerers).toEqual([t(A), t(D)])
    expect(block(f.jobs[0])).toEqual({ options: OPTIONS, answerers: [A, D] })
    f.jobs.length = 0
    f.getJoinedRoomMembers.mockImplementation(() => Promise.resolve({ joined: Object.fromEntries([ME, A, B, D, OTHER_AGENT, CUSTODY, SYSTEM].map((u) => [u, { display_name: 'x' }])) }))
    const refused: Array<[string, string[]]> = [
      ['empty', []],
      ['repeated', [t(B), t(B)]],
      ['not a token', [B]],
      ['more than 25', Array.from({ length: 26 }, (_, i) => t(`@p${i}:test.local`))],
      ['an agent', [t(OTHER_AGENT)]],
      ['the custody account', [t(CUSTODY)]],
      ['system', [t(SYSTEM)]],
      ['the agent itself', [t(ME)]],
      ['a person who left', [t(C)]],
    ]
    for (const [label, answerers] of refused) expect(await code(prepare(f, answerers)), label).toBe('invalid_argument')
    // The options, the mentions, the size and the thread are checked too.
    expect(await code(prepare(f, [t(A)], { options: [] }))).toBe('invalid_argument')
    expect(await code(prepare(f, [t(A)], { mentions: [t(A), t(A)] }))).toBe('invalid_argument')
    expect(await code(prepare(f, [t(A)], { mentions: [t(B)] }))).toBe('user_not_found')
    await expect(prepare(f, [t(A)], { blocks: [{ kind: 'section', text: { text: 'x'.repeat(3001) } }] })).rejects.toMatchObject({ problem: { code: 'invalid' } })
    expect(await code(prepare(f, [t(A)], { thread: 'nope' }))).toBe('message_not_found')
    expect(await code(prepare(f, [t(A)], {}, 'CNOPEAAAAAA'))).toBe('conversation_not_found')
    expect(f.jobs).toEqual([])
    expect(f.watch.size).toBe(1)
    const g = await facadeWorld({ membersFail: true })
    expect(await code(prepare(g, [t(A)]))).toBe('upstream_failed')
    expect(g.jobs).toEqual([])
    await f.cleanup()
    await g.cleanup()
  })
})
