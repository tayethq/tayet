import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IPushRule } from 'matrix-js-sdk'
import {
  PushRuleKeeper,
  RULE_DEADLINE_MS,
  decide,
  markOf,
  muteActions,
  readRule,
  type ConversationTag,
  type PushRulesClient,
  type RoomFacts,
  type RoomRule,
} from '../src/acl/internal/push-rules'

// The room rules: the marked rule of each direct conversation and group, and the mute
// rule. The background decision is pure (decide); the keeper reads the server's rule before each background write,
// runs one request at a time, lets a gesture go ahead of the waiting rooms, stops at a 429 until the next connection,
// and signals a failure without any id.

const PUSH = (value: unknown) => ['notify', { set_tweak: 'io.tayet.push', value }]
const MUTE = [{ set_tweak: 'io.tayet.mute', value: true }]
const joined = (tag?: ConversationTag): RoomFacts => ({ joined: true, tag })
const notJoined: RoomFacts = { joined: false, tag: undefined }
const R = {
  none: { kind: 'none' } as RoomRule,
  mute: { kind: 'mute' } as RoomRule,
  foreign: { kind: 'foreign' } as RoomRule,
  push: (value: unknown): RoomRule => ({ kind: 'push', value }),
}
const put = (roomId: string, actions: unknown) => ({ op: 'put', roomId, actions })

afterEach(() => vi.useRealTimers())

describe('the rules', () => {
  it('the mute rule is exactly the one tweak, with no notify and no push marker', () => {
    expect(muteActions()).toEqual([{ set_tweak: 'io.tayet.mute', value: true }])
  })

  it('markOf of a mute rule is undefined, so a keeper that knows only the push marker leaves it alone', () => {
    expect(markOf({ actions: MUTE as never })).toBeUndefined()
    expect(markOf({ actions: PUSH('direct') as never })).toEqual({ marked: true, value: 'direct' })
  })

  it('reads mute, push, foreign and none', () => {
    expect(readRule({ actions: MUTE as never })).toEqual(R.mute)
    expect(readRule({ actions: PUSH('group') as never })).toEqual(R.push('group'))
    expect(readRule({ actions: ['dont_notify'] as never })).toEqual(R.foreign)
    expect(readRule(undefined)).toEqual(R.none)
  })
})

describe('decide (the table of the background write)', () => {
  it('joined, any kind, mute: none', () => {
    expect(decide('!a', joined('direct'), R.mute)).toBeUndefined()
    expect(decide('!a', joined(), R.mute)).toBeUndefined()
  })
  it('joined or not, foreign: none', () => {
    expect(decide('!a', joined('group'), R.foreign)).toBeUndefined()
    expect(decide('!a', notJoined, R.foreign)).toBeUndefined()
  })
  it('joined, direct or group, none or push with another value: the marked rule', () => {
    expect(decide('!a', joined('direct'), R.none)).toEqual(put('!a', PUSH('direct')))
    expect(decide('!a', joined('group'), R.push('direct'))).toEqual(put('!a', PUSH('group')))
  })
  it("joined, direct or group, push with the conversation's kind: none", () => {
    expect(decide('!a', joined('group'), R.push('group'))).toBeUndefined()
  })
  it('joined channel, push: delete', () => {
    expect(decide('!a', joined(), R.push('direct'))).toEqual({ op: 'delete', roomId: '!a' })
  })
  it('joined channel, none: none', () => {
    expect(decide('!a', joined(), R.none)).toBeUndefined()
  })
  it('not joined, push or mute: delete', () => {
    expect(decide('!a', notJoined, R.push('direct'))).toEqual({ op: 'delete', roomId: '!a' })
    expect(decide('!a', notJoined, R.mute)).toEqual({ op: 'delete', roomId: '!a' })
  })
  it('not joined, none: none', () => {
    expect(decide('!a', notJoined, R.none)).toBeUndefined()
  })
})

type Call = { method: string; roomId: string; body?: unknown }

function rule(roomId: string, actions: unknown[]): IPushRule {
  return { rule_id: roomId, default: false, enabled: true, actions } as unknown as IPushRule
}

const err = (httpStatus: number) => Object.assign(new Error(`status ${httpStatus}`), { httpStatus, ...(httpStatus === 429 && { errcode: 'M_LIMIT_EXCEEDED' }) })

// A fake server of room rules behind authedRequest, and the SDK's cache apart from it (the cache changes only when
// the test says so, as the sync would).
function harness(
  opts: {
    server?: Record<string, unknown[]>
    cache?: Record<string, unknown[]>
    facts?: Record<string, RoomFacts>
  } = {},
) {
  const server = new Map(Object.entries(opts.server ?? {}))
  const cache = { global: { room: Object.entries(opts.cache ?? {}).map(([id, a]) => rule(id, a)) } }
  const facts = new Map(Object.entries(opts.facts ?? {}))
  const calls: Call[] = []
  let inFlight = 0
  let maxInFlight = 0
  let gate: ((c: Call) => Promise<void>) | undefined
  const fail = new Map<string, unknown>() // 'GET' or `${method} ${roomId}` → error, once
  const authedRequest = vi.fn(async (method: string, path: string, _q: unknown, body: unknown, o: { abortSignal?: AbortSignal }) => {
    // The read is the account's rule set; the writes name their room.
    if (method === 'GET' && path !== '/pushrules/global/') throw new Error(`unexpected read ${path}`)
    const roomId = method === 'GET' ? '' : decodeURIComponent(path.replace('/pushrules/global/room/', ''))
    const call: Call = { method, roomId, ...(body !== undefined && { body }) }
    calls.push(call)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    try {
      if (gate) await gate(call)
      if (o?.abortSignal?.aborted) throw new Error('aborted')
      const key = roomId ? `${method} ${roomId}` : method
      if (fail.has(key)) {
        const e = fail.get(key)
        fail.delete(key)
        throw e
      }
      if (method === 'GET') return { override: [], content: [], room: [...server].map(([id, a]) => rule(id, a)), sender: [], underride: [] }
      if (method === 'PUT') server.set(roomId, (body as { actions: unknown[] }).actions)
      else if (method === 'DELETE') {
        if (!server.delete(roomId)) throw err(404)
      }
      return {}
    } finally {
      inFlight -= 1
    }
  })
  const client = { pushRules: cache, http: { authedRequest } }
  const untranslated = vi.fn()
  const written = vi.fn()
  const inflight: Promise<unknown>[] = []
  let live: typeof client | undefined = client
  const desired = () => {
    const out = new Map<string, ConversationTag>()
    for (const [id, f] of facts) if (f.joined && f.tag) out.set(id, f.tag)
    return out
  }
  const keeper = new PushRuleKeeper({
    client: () => live as unknown as PushRulesClient | undefined,
    desired,
    facts: (roomId) => facts.get(roomId) ?? notJoined,
    written,
    telemetry: { untranslated },
    detach: (w) => void inflight.push(w),
  })
  const settle = async () => {
    for (let i = 0; i < inflight.length; i++) await inflight[i]
  }
  // The sync echo: the cache takes what the server has now.
  const echo = () => {
    cache.global.room = [...server].map(([id, a]) => rule(id, a))
  }
  return {
    keeper,
    server,
    cache,
    facts,
    calls,
    untranslated,
    written,
    settle,
    echo,
    fail,
    maxInFlight: () => maxInFlight,
    setGate: (g: typeof gate) => (gate = g),
    end: () => (live = undefined),
  }
}

const ops = (calls: Call[]) => calls.map((c) => (c.roomId ? `${c.method} ${c.roomId}` : c.method))

// A gate that holds each request until released, one at a time.
function holder() {
  const waiting: Array<{ call: Call; release: () => void }> = []
  const gate = (call: Call) => new Promise<void>((release) => waiting.push({ call, release }))
  return { gate, waiting, next: () => waiting.shift()!.release() }
}

describe('PushRuleKeeper: background writes', () => {
  it('the read is one request for the account\'s rule set; a room absent from its list has no rule', async () => {
    const h = harness({ server: { '!other': PUSH('group') }, cache: { '!other': PUSH('group') }, facts: { '!dm': joined('direct') } })
    h.keeper.check('!dm')
    await h.settle()
    expect(h.calls.filter((c) => c.method === 'GET')).toHaveLength(1)
    expect(ops(h.calls)).toEqual(['GET', 'PUT !dm'])
    expect(h.server.get('!other')).toEqual(PUSH('group'))
  })

  it("the read's answer leaves the SDK's cached rules as they were", async () => {
    const h = harness({ server: { '!a': MUTE, '!b': PUSH('direct') }, cache: { '!x': PUSH('group') }, facts: { '!a': joined('direct') } })
    const before = h.cache.global.room
    const snapshot = JSON.stringify(h.cache)
    h.keeper.check('!a')
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET'])
    expect(h.cache.global.room).toBe(before)
    expect(JSON.stringify(h.cache)).toBe(snapshot)
  })

  it('the sweep reads each room before writing and writes the exact body', async () => {
    const h = harness({
      server: { '!grp': PUSH('direct'), '!channel': PUSH('group'), '!theirs': ['notify'] },
      cache: { '!grp': PUSH('direct'), '!channel': PUSH('group'), '!theirs': ['notify'] },
      facts: { '!dm': joined('direct'), '!grp': joined('group'), '!channel': joined(), '!theirs': joined('direct') },
    })
    h.keeper.sweep()
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'PUT !dm', 'GET', 'PUT !grp', 'GET', 'DELETE !channel'])
    expect(h.calls[1]!.body).toEqual({ actions: ['notify', { set_tweak: 'io.tayet.push', value: 'direct' }] })
    expect(h.calls[3]!.body).toEqual({ actions: ['notify', { set_tweak: 'io.tayet.push', value: 'group' }] })
    expect(h.untranslated).not.toHaveBeenCalled()
  })

  it('there is no ledger: a second check before the echo reads the server and writes nothing', async () => {
    const h = harness({ facts: { '!dm': joined('direct') } })
    h.keeper.check('!dm')
    await h.settle()
    h.keeper.check('!dm')
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'PUT !dm', 'GET'])
  })

  it("membership and kind are read at the room's turn: a kind that changed while it waited decides", async () => {
    const h = harness({ facts: { '!a': joined('direct'), '!b': joined('direct') } })
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.check('!a')
    h.keeper.check('!b')
    await vi.waitFor(() => expect(hold.waiting).toHaveLength(1))
    h.facts.set('!b', joined('group'))
    h.setGate(undefined)
    hold.next()
    await h.settle()
    expect(h.calls.find((c) => c.method === 'PUT' && c.roomId === '!b')!.body).toEqual({ actions: PUSH('group') })
  })

  it('a rule without any marker is never touched, and nothing is written when the rule is in place', async () => {
    const h = harness({
      server: { '!theirs': ['dont_notify'], '!ok': PUSH('group'), '!muted': MUTE },
      cache: { '!theirs': ['dont_notify'], '!ok': PUSH('group'), '!muted': MUTE },
      facts: { '!theirs': joined('direct'), '!ok': joined('group'), '!muted': joined('direct') },
    })
    h.keeper.sweep()
    h.keeper.check('!theirs')
    h.keeper.check('!ok')
    h.keeper.check('!muted')
    await h.settle()
    expect(h.calls.filter((c) => c.method !== 'GET')).toEqual([])
  })

  it('a failed read writes nothing and is signalled', async () => {
    const h = harness({ facts: { '!secret-room:x': joined('direct'), '!b': joined('group') } })
    h.fail.set('GET', err(500))
    h.keeper.check('!secret-room:x')
    h.keeper.check('!b')
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'GET', 'PUT !b'])
    expect(h.untranslated).toHaveBeenCalledTimes(1)
    expect(h.untranslated).toHaveBeenCalledWith({ conceptKind: 'protocol-event', shape: { eventType: 'push-rules-unwritten' } })
    expect(JSON.stringify(h.untranslated.mock.calls)).not.toContain('secret-room')
  })

  it('a 429 on the read stops the background writes until the reset', async () => {
    const h = harness({ facts: { '!a': joined('direct'), '!b': joined('group') } })
    h.fail.set('GET', err(429))
    h.keeper.check('!a')
    h.keeper.check('!b')
    await h.settle()
    h.keeper.check('!b')
    h.keeper.sweep()
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET'])
    h.keeper.reset()
    h.keeper.sweep()
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'GET', 'PUT !a', 'GET', 'PUT !b'])
  })

  it('a 429 on a write stops the background writes too', async () => {
    const h = harness({ facts: { '!a': joined('direct'), '!b': joined('group') } })
    h.fail.set('PUT !a', err(429))
    h.keeper.sweep()
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'PUT !a'])
    expect(h.untranslated).toHaveBeenCalledTimes(1)
  })

  it("the read's deadline is a failure, and nothing is written", async () => {
    vi.useFakeTimers()
    const h = harness({ facts: { '!a': joined('direct') } })
    h.setGate(() => new Promise<void>(() => {}))
    h.keeper.check('!a')
    await vi.advanceTimersByTimeAsync(RULE_DEADLINE_MS)
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET'])
    expect(h.untranslated).toHaveBeenCalledTimes(1)
  })

  it('never two requests in flight', async () => {
    const h = harness({ facts: { '!a': joined('direct'), '!b': joined('group'), '!c': joined('direct') } })
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.sweep()
    void h.keeper.gesture('!c', true)
    // The read for !a, the gesture's PUT, then !b (read, write), !c (read only: it is muted now) and !a again.
    for (let i = 0; i < 7; i++) {
      await vi.waitFor(() => expect(hold.waiting).toHaveLength(1))
      await new Promise((r) => setTimeout(r, 5))
      expect(hold.waiting).toHaveLength(1)
      hold.next()
    }
    await h.settle()
    expect(h.calls).toHaveLength(7)
    expect(h.maxInFlight()).toBe(1)
  })

  it('a left room enters the queue with nothing in the cache, and the mute rule the server holds is deleted', async () => {
    // Muted, then left before the echo: the cache never saw the mute rule.
    const h = harness({ server: { '!a': MUTE }, facts: { '!a': notJoined } })
    h.keeper.check('!a')
    await h.settle()
    expect(h.calls).toEqual([])
    h.keeper.check('!a', { left: true })
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'DELETE !a'])
  })

  it('a reset with a read in flight: the late answer launches no write', async () => {
    const h = harness({ facts: { '!a': joined('direct') } })
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.check('!a')
    await vi.waitFor(() => expect(hold.waiting).toHaveLength(1))
    h.keeper.reset()
    h.setGate(undefined)
    hold.next()
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET'])
  })

  it('the end of the session stops the queue; a delete of a rule already gone counts as done', async () => {
    const h = harness({ cache: { '!gone': PUSH('direct'), '!next': PUSH('group') } })
    h.keeper.check('!gone')
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET'])
    expect(h.untranslated).not.toHaveBeenCalled()
    h.end()
    h.keeper.check('!next')
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET'])
  })
})

describe('PushRuleKeeper: gestures', () => {
  it('mute writes one PUT of the mute rule over a push rule, over a foreign rule and over none', async () => {
    const h = harness({ server: { '!p': PUSH('direct'), '!f': ['dont_notify'] }, cache: { '!p': PUSH('direct'), '!f': ['dont_notify'] } })
    await h.keeper.gesture('!p', true)
    await h.keeper.gesture('!f', true)
    await h.keeper.gesture('!n', true)
    expect(h.calls).toEqual([
      { method: 'PUT', roomId: '!p', body: { actions: MUTE } },
      { method: 'PUT', roomId: '!f', body: { actions: MUTE } },
      { method: 'PUT', roomId: '!n', body: { actions: MUTE } },
    ])
    expect(h.written).toHaveBeenCalledTimes(3)
  })

  it('unmute writes the marked rule with the kind read at the turn, and deletes a channel rule (404 counts)', async () => {
    const h = harness({
      server: { '!dm': MUTE, '!grp': MUTE },
      cache: { '!dm': MUTE, '!grp': MUTE, '!ch': MUTE, '!gone': MUTE },
      facts: { '!dm': joined('direct'), '!grp': joined('direct'), '!ch': joined(), '!gone': joined() },
    })
    h.facts.set('!grp', joined('group'))
    await h.keeper.gesture('!dm', false)
    await h.keeper.gesture('!grp', false)
    h.server.set('!ch', MUTE)
    await h.keeper.gesture('!ch', false)
    await h.keeper.gesture('!gone', false)
    expect(h.calls).toEqual([
      { method: 'PUT', roomId: '!dm', body: { actions: PUSH('direct') } },
      { method: 'PUT', roomId: '!grp', body: { actions: PUSH('group') } },
      { method: 'DELETE', roomId: '!ch' },
      { method: 'DELETE', roomId: '!gone' },
    ])
  })

  it('a conversation already in the asked state resolves with no request', async () => {
    const h = harness({ cache: { '!m': MUTE } })
    await h.keeper.gesture('!m', true)
    await h.keeper.gesture('!plain', false)
    expect(h.calls).toEqual([])
  })

  it('runs ahead of the waiting background rooms and waits only for the request in flight', async () => {
    const h = harness({ facts: { '!a': joined('direct'), '!b': joined('direct'), '!c': joined('direct') } })
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.check('!a')
    h.keeper.check('!b')
    h.keeper.check('!c')
    await vi.waitFor(() => expect(hold.waiting).toHaveLength(1))
    const done = h.keeper.gesture('!m', true)
    h.setGate(undefined)
    hold.next()
    await done
    await h.settle()
    // The room whose read the gesture interrupted is read again at the end of the queue.
    expect(ops(h.calls)).toEqual(['GET', 'PUT !m', 'GET', 'PUT !b', 'GET', 'PUT !c', 'GET', 'PUT !a'])
  })

  it('a gesture during a background read: the write is not sent, the gesture goes next, the room is read again', async () => {
    const h = harness({ facts: { '!dm': joined('direct') } })
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.check('!dm')
    await vi.waitFor(() => expect(hold.waiting).toHaveLength(1))
    const done = h.keeper.gesture('!dm', true)
    h.setGate(undefined)
    hold.next()
    await done
    await h.settle()
    expect(ops(h.calls)).toEqual(['GET', 'PUT !dm', 'GET'])
    expect(h.calls[1]!.body).toEqual({ actions: MUTE })
    expect(h.server.get('!dm')).toEqual(MUTE)
  })

  it('the deadline counts from the call: it rejects while waiting behind a held request, and then sends nothing', async () => {
    vi.useFakeTimers()
    const h = harness({ facts: { '!a': joined('direct') } })
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.check('!a')
    await vi.advanceTimersByTimeAsync(0)
    const done = h.keeper.gesture('!m', true)
    const seen = done.catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(RULE_DEADLINE_MS)
    expect(await seen).toBeInstanceOf(Error)
    h.setGate(undefined)
    while (hold.waiting.length) hold.next()
    await vi.advanceTimersByTimeAsync(RULE_DEADLINE_MS)
    await h.settle()
    expect(h.calls.some((c) => c.roomId === '!m')).toBe(false)
    expect(h.keeper.isMuted('!m')).toBe(false)
  })

  it('a gesture that starts late gets only what is left of the 15 s, aborts then and releases the runner', async () => {
    vi.useFakeTimers()
    const h = harness({ facts: { '!a': joined('direct'), '!b': joined('direct') } })
    let releaseFirst!: () => void
    let n = 0
    h.setGate(() => {
      n += 1
      if (n === 1) return new Promise<void>((r) => (releaseFirst = r))
      if (n === 2) return new Promise<void>(() => {}) // the gesture's PUT never answers
      return Promise.resolve()
    })
    h.keeper.check('!a')
    h.keeper.check('!b')
    await vi.advanceTimersByTimeAsync(0)
    const seen = h.keeper.gesture('!m', true).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(10_000)
    releaseFirst()
    await vi.advanceTimersByTimeAsync(0)
    expect(ops(h.calls)).toEqual(['GET', 'PUT !m'])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await seen).toBeInstanceOf(Error)
    await vi.advanceTimersByTimeAsync(0)
    await h.settle()
    expect(ops(h.calls).slice(2)).toEqual(['GET', 'PUT !b', 'GET', 'PUT !a'])
  })

  it('is tried after the 429 stop of the background writes', async () => {
    const h = harness({ facts: { '!a': joined('direct') } })
    h.fail.set('GET', err(429))
    h.keeper.check('!a')
    await h.settle()
    await h.keeper.gesture('!m', true)
    expect(ops(h.calls)).toEqual(['GET', 'PUT !m'])
  })

  it('a 429 on a gesture rejects it, keeps the stop, and starts it when it was not on', async () => {
    const h = harness({ facts: { '!a': joined('direct') } })
    h.fail.set('PUT !m', err(429))
    await expect(h.keeper.gesture('!m', true)).rejects.toBeInstanceOf(Error)
    h.keeper.check('!a')
    h.keeper.sweep()
    await h.settle()
    expect(ops(h.calls)).toEqual(['PUT !m'])
    expect(h.keeper.isMuted('!m')).toBe(false)
  })

  it('a failure rejects and leaves the state', async () => {
    const h = harness()
    h.fail.set('PUT !m', err(500))
    await expect(h.keeper.gesture('!m', true)).rejects.toBeInstanceOf(Error)
    expect(h.keeper.isMuted('!m')).toBe(false)
    expect(h.written).not.toHaveBeenCalled()
  })

  it('what a gesture wrote stands until the next push-rules event, whatever that event carries', async () => {
    const h = harness()
    await h.keeper.gesture('!m', true)
    expect(h.keeper.isMuted('!m')).toBe(true)
    // An event that does not carry the change yet: from now on the cache is the state.
    h.keeper.rulesChanged()
    expect(h.keeper.isMuted('!m')).toBe(false)
    h.echo()
    expect(h.keeper.isMuted('!m')).toBe(true)
  })

  it('a reset rejects the gestures that wait and drops what the gestures wrote', async () => {
    const h = harness({ facts: { '!a': joined('direct') } })
    await h.keeper.gesture('!m', true)
    const hold = holder()
    h.setGate(hold.gate)
    h.keeper.check('!a')
    await vi.waitFor(() => expect(hold.waiting).toHaveLength(1))
    const waiting = h.keeper.gesture('!n', true)
    h.keeper.reset()
    await expect(waiting).rejects.toBeInstanceOf(Error)
    expect(h.keeper.isMuted('!m')).toBe(false)
    h.setGate(undefined)
    hold.next()
    await h.settle()
    expect(h.calls.some((c) => c.roomId === '!n')).toBe(false)
  })
})
