import { describe, it, expect, afterEach } from 'vitest'
import { parseCompose } from '@tayet/shared'
import { buildApprovalEditContent, CARD_FALLBACK_MAX_BYTES, CARD_MAX_BYTES } from '@tayet/shared/internal'
import { approvalBlocksOf, CARD_EDIT_TARGET } from '../../src/core/cards'
import { EventBus } from '../../src/api/bus'
import { createWaits, type SetTimer } from '../../src/api/mcp/wait'
import type { ApiApprovalStatus, ApiMessage } from '../../src/api/contract'
import { ReadError } from '../../src/core/read'
import { WriteError } from '../../src/core/write'
import type { ApprovalFacade, ApprovalRequest } from '../../src/core/approvals'
import { ALICE, GENERAL, ME, TOKEN, message } from '../support/slack-world'
import { approvalCoreWorld, contentOf } from '../support/approval-core'
import { callTool, idShapeLeaks, startMcp, type Era, type McpHarness, type ToolAnswer } from '../support/mcp-world'

// The approval card tools (A3-3b; ADR-091, Proposto; PLANO-AGENTES §0.3.16 item 13): request_approval,
// wait_for_approval (long-poll on the bus, as wait_for_mention) and close_approval, over a fake facade —
// the shapes, the native rules and errors, and the wait answered by an answer, a close or the timeout.

const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' as const },
  { id: 'reject', label: 'Rejeitar', style: 'danger' as const },
]
const CARD = '1730000400.000400'

interface Timer {
  ms: number
  fire: () => void
  cancelled: boolean
}
function fakeClock(): { timers: Timer[]; setTimer: SetTimer } {
  const timers: Timer[] = []
  return {
    timers,
    setTimer: (fn, ms) => {
      const t: Timer = { ms, fire: fn, cancelled: false }
      timers.push(t)
      return () => {
        t.cancelled = true
      }
    },
  }
}

const status = (approval: ApiApprovalStatus['approval']): ApiApprovalStatus => ({ conversation: GENERAL.id, id: CARD, approval })
const OPEN = status({ options: OPTIONS, state: 'open' })
const ANSWERED = status({ options: OPTIONS, state: 'answered', answer: { option: 'reject', by: ALICE.id, at: 1730000500000 } })
const CLOSED = status({ options: OPTIONS, state: 'closed' })

function fakeApprovals(initial: ApiApprovalStatus = OPEN) {
  const calls: unknown[] = []
  let current = initial
  let failState: Error | undefined
  const card = (over: Partial<ApiMessage> = {}): ApiMessage => message({ id: CARD, author: ME.id, text: 'Publicar?', approval: { options: OPTIONS, state: 'open' }, ...over })
  const approvals: ApprovalFacade = {
    prepare: () => Promise.reject(new Error('unused')),
    request: (c, r: ApprovalRequest) => {
      calls.push(['request', c, r])
      return Promise.resolve(card({ conversation: c, text: r.text }))
    },
    close: (c, ts, text, rich) => {
      calls.push(['close', c, ts, text, rich])
      if (current.approval.state === 'open') current = CLOSED
      return Promise.resolve(card({ id: ts, approval: current.approval }))
    },
    edit: () => Promise.reject(new Error('unused')),
    state: (c, ts) => {
      calls.push(['state', c, ts])
      if (failState !== undefined) return Promise.reject(failState)
      return Promise.resolve({ ...current, conversation: c, id: ts })
    },
  }
  return {
    approvals,
    calls,
    set: (s: ApiApprovalStatus) => (current = s),
    failWith: (e: Error) => (failState = e),
  }
}

let h: McpHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const ok = (a: ToolAnswer): Record<string, unknown> => {
  expect(a.isError).not.toBe(true)
  expect(JSON.parse(a.content[0]?.text ?? 'null')).toEqual(a.structuredContent)
  expect(idShapeLeaks(a.structuredContent)).toEqual([])
  return a.structuredContent as Record<string, unknown>
}
const refused = (a: ToolAnswer): string => {
  expect(a.isError).toBe(true)
  return a.content[0]?.text ?? ''
}

describe.each<Era>(['legacy', 'modern'])('approval card tools (%s era)', (era) => {
  it('request_approval: the card back; Markdown by default; thread and mentions pass; markdown: false is literal', async () => {
    const f = fakeApprovals()
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const m = ok(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar **agora**?', options: OPTIONS, thread: '1730000100.000100', mentions: [ALICE.id] }))
    expect(m).toMatchObject({ id: CARD, conversation: GENERAL.id, author: ME.id, approval: { options: OPTIONS, state: 'open' } })
    ok(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: '**cru**', options: [{ id: 'ok', label: 'Ok' }], markdown: false }))
    expect(f.calls).toEqual([
      [
        'request',
        GENERAL.id,
        {
          text: 'Publicar **agora**?',
          options: OPTIONS,
          rich: [{ t: 'p', children: [{ t: 'text', text: 'Publicar ' }, { t: 'strong', children: [{ t: 'text', text: 'agora' }] }, { t: 'text', text: '?' }] }],
          thread: '1730000100.000100',
          mentions: [ALICE.id],
        },
      ],
      ['request', GENERAL.id, { text: '**cru**', options: [{ id: 'ok', label: 'Ok' }] }],
    ])
  })

  it('request_approval: the native option rules → invalid_argument, before the facade', async () => {
    const f = fakeApprovals()
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const bad: unknown[] = [
      [{ id: 'a', label: 'A', style: 'primary' }, { id: 'b', label: 'B', style: 'primary' }],
      [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }],
      [{ id: 'Não', label: 'A' }],
      [{ id: 'a', label: 'x'.repeat(76) }],
      [{ id: 'a', label: '  ' }],
    ]
    for (const options of bad) expect(refused(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options }))).toBe('invalid_argument')
    // 26 options: refused by the tool's input schema, before the handler.
    const many = Array.from({ length: 26 }, (_, n) => ({ id: `o${n}`, label: `O${n}` }))
    expect(refused(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: many }))).toMatch(/options: Too big/)
    expect(refused(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: '  ', options: OPTIONS }))).toBe('invalid_argument')
    expect(f.calls).toEqual([])
  })

  it('request_approval: 25 options pass to the facade', async () => {
    const f = fakeApprovals()
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const options = Array.from({ length: 25 }, (_, n) => ({ id: `o${n}`, label: `O${n}` }))
    ok(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Qual?', options }))
    expect(f.calls).toHaveLength(1)
  })

  it('request_approval: a protocol id in a label is refused before any effect (content_refused, leak line)', async () => {
    const f = fakeApprovals()
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const answer = await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: [{ id: 'a', label: '@bob:tayet.local' }] })
    expect(refused(answer)).toBe('content_refused')
    expect(answer.structuredContent).toEqual({ code: 'content_refused', refused: [{ field: 'approval.options[0].label', pattern: 'user_id' }] })
    expect(JSON.stringify(answer)).not.toContain('bob')
    expect(h.logs.some((l) => l.evt === 'leak-blocked' && l.where === 'mcp:request_approval')).toBe(true)
    expect(JSON.stringify(h.logs)).not.toContain('bob')
    expect(f.calls).toEqual([])
  })

  it('close_approval: an id shape in the new text → content_refused before the close', async () => {
    const f = fakeApprovals()
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const answer = await callTool(c, 'close_approval', { conversation: GENERAL.id, id: CARD, text: 'ver mxc://tayet.local/m' })
    expect(refused(answer)).toBe('content_refused')
    expect(answer.structuredContent).toEqual({ code: 'content_refused', refused: [{ field: 'text', pattern: 'media_address' }] })
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'mcp:close_approval', path: '$.text', pattern: 'mxc-uri' })
    expect(f.calls).toEqual([])
  })

  it('the facade’s errors come back with their native code; no facade → unavailable', async () => {
    const f = fakeApprovals()
    f.approvals.request = () => Promise.reject(new WriteError('not_member'))
    f.approvals.close = () => Promise.reject(new WriteError('not_approval'))
    f.failWith(new ReadError('message_not_found'))
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    expect(refused(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS }))).toBe('not_member')
    expect(refused(await callTool(c, 'close_approval', { conversation: GENERAL.id, id: CARD }))).toBe('not_approval')
    expect(refused(await callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD, timeout_s: 1 }))).toBe('message_not_found')
    await h.close()
    h = await startMcp()
    const c2 = await h.client(era)
    expect(refused(await callTool(c2, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS }))).toBe('unavailable')
    expect(refused(await callTool(c2, 'wait_for_approval', { conversation: GENERAL.id, id: CARD }))).toBe('unavailable')
    expect(refused(await callTool(c2, 'close_approval', { conversation: GENERAL.id, id: CARD }))).toBe('unavailable')
  })

  it('close_approval: the final state — closed, or answered when a person answered first; text is Markdown by default', async () => {
    const f = fakeApprovals()
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    expect(ok(await callTool(c, 'close_approval', { conversation: GENERAL.id, id: CARD, text: 'Cancelado *hoje*' }))).toEqual(CLOSED)
    expect(f.calls).toEqual([['close', GENERAL.id, CARD, 'Cancelado *hoje*', [{ t: 'p', children: [{ t: 'text', text: 'Cancelado ' }, { t: 'em', children: [{ t: 'text', text: 'hoje' }] }] }]]])
    f.set(ANSWERED)
    expect(ok(await callTool(c, 'close_approval', { conversation: GENERAL.id, id: CARD }))).toEqual(ANSWERED)
  })

  it('wait_for_approval: a card already answered or closed answers at once', async () => {
    const f = fakeApprovals(ANSWERED)
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    expect(ok(await callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD }))).toEqual(ANSWERED)
    f.set(CLOSED)
    expect(ok(await callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD }))).toEqual(CLOSED)
  })

  it('wait_for_approval: the card’s approval.answered on the bus answers the wait (a real client, a real bus)', async () => {
    const f = fakeApprovals()
    const clock = fakeClock()
    h = await startMcp({ approvals: f.approvals, setTimer: clock.setTimer })
    const c = await h.client(era)
    const p = callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD })
    await until(() => clock.timers.length === 1 && f.calls.length === 1)
    expect(clock.timers[0]?.ms).toBe(25_000)
    // Another card's answer does not end it.
    h.world.emit({ type: 'approval.answered', conversation: GENERAL.id, id: '1.000001', option: 'approve', by: ALICE.id, at: 1 })
    h.world.emit({ type: 'approval.answered', conversation: GENERAL.id, id: CARD, option: 'reject', by: ALICE.id, at: 1730000500000 })
    expect(ok(await p)).toEqual(ANSWERED)
  })

  it('wait_for_approval: the timeout (cut to 50 s) → timedOut, still open', async () => {
    const f = fakeApprovals()
    const clock = fakeClock()
    h = await startMcp({ approvals: f.approvals, setTimer: clock.setTimer })
    const c = await h.client(era)
    const p = callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD, timeout_s: 600 })
    await until(() => clock.timers.length === 1)
    expect(clock.timers[0]?.ms).toBe(50_000)
    clock.timers[0]!.fire()
    expect(ok(await p)).toEqual({ conversation: GENERAL.id, id: CARD, timedOut: true })
  })
})

const until = async (pred: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('the card wait (bus only)', () => {
  const card = { conversation: GENERAL.id, id: CARD }
  const edited = { type: 'message.edited' as const, conversation: GENERAL.id, message: message({ id: CARD, author: ME.id }) }

  it('subscribes before it reads: an answer published during the first read is not lost', async () => {
    const bus = new EventBus({ epoch: 'e1' })
    const waits = createWaits(bus, fakeClock().setTimer)
    let reads = 0
    const read = (): Promise<ApiApprovalStatus> => {
      reads += 1
      if (reads === 1) bus.publish({ type: 'approval.answered', conversation: GENERAL.id, id: CARD, option: 'reject', by: ALICE.id, at: 1730000500000 })
      return Promise.resolve(reads === 1 ? OPEN : ANSWERED)
    }
    expect(await waits.approval(card, read, 25_000)).toEqual({ kind: 'settled', status: ANSWERED })
  })

  it('an edit of the card (the agent’s close) is read again: closed → answers; still open → waits', async () => {
    const bus = new EventBus({ epoch: 'e1' })
    const clock = fakeClock()
    const waits = createWaits(bus, clock.setTimer)
    let now = OPEN
    const p = waits.approval(card, () => Promise.resolve(now), 25_000)
    await until(() => clock.timers.length === 1)
    bus.publish(edited)
    await new Promise((r) => setTimeout(r, 10))
    now = CLOSED
    bus.publish(edited)
    expect(await p).toEqual({ kind: 'settled', status: CLOSED })
    expect(clock.timers[0]?.cancelled).toBe(true)
    expect((bus as unknown as { listeners: Set<unknown> }).listeners.size).toBe(0)
  })

  it('an answer that cannot be read yet (no option) is not an answer: the wait goes on until its event', async () => {
    const bus = new EventBus({ epoch: 'e1' })
    const clock = fakeClock()
    const waits = createWaits(bus, clock.setTimer)
    const pending = status({ options: OPTIONS, state: 'answered', answer: { by: ALICE.id, at: 1730000500000 } })
    let settledYet = false
    const p = waits.approval(card, () => Promise.resolve(pending), 25_000).then((v) => {
      settledYet = true
      return v
    })
    await until(() => clock.timers.length === 1)
    await new Promise((r) => setTimeout(r, 10))
    expect(settledYet).toBe(false)
    bus.publish({ type: 'approval.answered', conversation: GENERAL.id, id: CARD, option: 'reject', by: ALICE.id, at: 1730000500000 })
    expect(await p).toEqual({ kind: 'settled', status: ANSWERED })
  })

  it('agent.revoked → revoked; the layer closing → closed; the client giving up → closed', async () => {
    const bus = new EventBus({ epoch: 'e1' })
    const waits = createWaits(bus, fakeClock().setTimer)
    const read = (): Promise<ApiApprovalStatus> => Promise.resolve(OPEN)
    const r = waits.approval(card, read, 25_000)
    bus.publish({ type: 'agent.revoked' })
    expect(await r).toEqual({ kind: 'revoked' })
    const ctrl = new AbortController()
    const a = waits.approval(card, read, 25_000, ctrl.signal)
    ctrl.abort()
    expect(await a).toEqual({ kind: 'closed' })
    const c = waits.approval(card, read, 25_000)
    waits.close()
    expect(await c).toEqual({ kind: 'closed' })
    expect(await waits.approval(card, read, 25_000)).toEqual({ kind: 'closed' })
  })

  it('the card removed → the read fails and the wait rejects with it', async () => {
    const bus = new EventBus({ epoch: 'e1' })
    const clock = fakeClock()
    const waits = createWaits(bus, clock.setTimer)
    let gone = false
    const p = waits.approval(card, () => (gone ? Promise.reject(new ReadError('message_not_found')) : Promise.resolve(OPEN)), 25_000)
    await until(() => clock.timers.length === 1)
    await new Promise((r) => setTimeout(r, 10))
    gone = true
    bus.publish({ type: 'message.removed', conversation: GENERAL.id, id: CARD })
    await expect(p).rejects.toMatchObject({ code: 'message_not_found' })
  })
})

// ADR-104 (Aprovadores 2): a card that asks for several answers through the MCP — `needed` on
// request_approval, the wait across the partial events (it ends at the close), the timeout carrying the
// state, close_approval's final state; and the probe on `react`.
const BOB_ID = 'UBOB0000000'
const multiStatus = (state: 'open' | 'answered' | 'closed', answers: Array<{ option?: string; by: string; at: number }>): ApiApprovalStatus =>
  status({ options: OPTIONS, needed: 2, answers, state })
const A1 = { option: 'approve', by: ALICE.id, at: 1730000500000 }
const B1 = { option: 'reject', by: BOB_ID, at: 1730000600000 }
const answeredEv = (a: { option: string; by: string; at: number }, count: number) => ({ type: 'approval.answered' as const, conversation: GENERAL.id, id: CARD, ...a, count, needed: 2 })

describe.each<Era>(['legacy', 'modern'])('approval card tools with `needed` (%s era)', (era) => {
  it('request_approval passes `needed` to the facade and answers with it; outside 2–10 the schema refuses', async () => {
    const f = fakeApprovals()
    f.approvals.request = (c, r) => {
      f.calls.push(['request', c, r])
      return Promise.resolve(message({ id: CARD, conversation: c, author: ME.id, text: r.text, approval: { options: OPTIONS, needed: r.needed, answers: [], state: 'open' } }))
    }
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const m = ok(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS, needed: 3, markdown: false }))
    expect(m).toMatchObject({ approval: { needed: 3, answers: [], state: 'open' } })
    expect(f.calls).toEqual([['request', GENERAL.id, { text: 'Publicar?', options: OPTIONS, needed: 3 }]])
    for (const needed of [1, 11, 2.5, '3']) {
      expect(refused(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS, needed })), JSON.stringify(needed)).toMatch(/needed/)
    }
    // F2: an unknown argument is dropped without an error (the schemas are not strict).
    ok(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS, markdown: false, quorum: 2 }))
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1]).toEqual(['request', GENERAL.id, { text: 'Publicar?', options: OPTIONS }])
  })

  it('wait_for_approval: the partial events read the card again; the wait ends when all the answers are in', async () => {
    const f = fakeApprovals(multiStatus('open', []))
    const clock = fakeClock()
    h = await startMcp({ approvals: f.approvals, setTimer: clock.setTimer })
    const c = await h.client(era)
    const p = callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD })
    await until(() => clock.timers.length === 1 && f.calls.length === 1)
    f.set(multiStatus('open', [A1]))
    h.world.emit(answeredEv(A1, 1))
    await until(() => f.calls.length === 2)
    f.set(multiStatus('answered', [A1, B1]))
    h.world.emit(answeredEv(B1, 2))
    expect(ok(await p)).toEqual(multiStatus('answered', [A1, B1]))
    expect(f.calls).toHaveLength(3)
  })

  it('wait_for_approval: the timeout carries the state so far; a card closed short of N ends the wait with `closed`', async () => {
    const f = fakeApprovals(multiStatus('open', [A1]))
    const clock = fakeClock()
    h = await startMcp({ approvals: f.approvals, setTimer: clock.setTimer })
    const c = await h.client(era)
    const p = callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD })
    await until(() => clock.timers.length === 1 && f.calls.length === 1)
    clock.timers[0]!.fire()
    expect(ok(await p)).toEqual({ conversation: GENERAL.id, id: CARD, timedOut: true, approval: multiStatus('open', [A1]).approval })
    f.set(multiStatus('closed', [A1]))
    expect(ok(await callTool(c, 'wait_for_approval', { conversation: GENERAL.id, id: CARD }))).toEqual(multiStatus('closed', [A1]))
  })

  it('close_approval: the final state with `needed` and `answers`', async () => {
    const f = fakeApprovals(multiStatus('open', [A1]))
    f.approvals.close = (c, ts) => {
      f.calls.push(['close', c, ts])
      return Promise.resolve(message({ id: ts, conversation: c, author: ME.id, text: 'x', approval: multiStatus('closed', [A1]).approval }))
    }
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    expect(ok(await callTool(c, 'close_approval', { conversation: GENERAL.id, id: CARD }))).toEqual(multiStatus('closed', [A1]))
  })

  it('react: an id shape in the emoji → content_refused before any effect; an emoji passes', async () => {
    h = await startMcp()
    const c = await h.client(era)
    const answer = await callTool(c, 'react', { conversation: GENERAL.id, message: '1730000200.000200', emoji: '@nome:servidor.local' })
    expect(refused(answer)).toBe('content_refused')
    expect(answer.structuredContent).toEqual({ code: 'content_refused', refused: [{ field: 'emoji', pattern: 'user_id' }] })
    expect(JSON.stringify(answer)).not.toContain('servidor')
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'mcp:react', path: '$.emoji', pattern: 'mxid' })
    expect(h.world.calls.filter((x) => x.op === 'react')).toHaveLength(0)
    ok(await callTool(c, 'react', { conversation: GENERAL.id, message: '1730000200.000200', emoji: '👍' }))
    expect(h.world.calls.filter((x) => x.op === 'react')).toHaveLength(1)
  })
})

// A card that names who may answer it, through the MCP: `answerers` on request_approval, with the native
// rules on its shape before the facade.
const BIA_ID = 'UBIAAAAAAAA'
describe.each<Era>(['legacy', 'modern'])('request_approval with `answerers` (%s era)', (era) => {
  it('passes the list to the facade and answers with it; a malformed list is refused before the facade', async () => {
    const f = fakeApprovals()
    f.approvals.request = (c, r) => {
      f.calls.push(['request', c, r])
      return Promise.resolve(message({ id: CARD, conversation: c, author: ME.id, text: r.text, approval: { options: OPTIONS, state: 'open', ...(r.answerers !== undefined && { answerers: r.answerers }) } }))
    }
    h = await startMcp({ approvals: f.approvals })
    const c = await h.client(era)
    const m = ok(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS, answerers: [ALICE.id, BIA_ID], needed: 2, markdown: false }))
    expect(m).toMatchObject({ approval: { answerers: [ALICE.id, BIA_ID] } })
    expect(f.calls).toEqual([['request', GENERAL.id, { text: 'Publicar?', options: OPTIONS, needed: 2, answerers: [ALICE.id, BIA_ID] }]])
    // The schema: 1 to 25 strings.
    for (const answerers of [[], Array.from({ length: 26 }, () => ALICE.id), 'UAAAAAAAAAA', [1]]) {
      expect(refused(await callTool(c, 'request_approval', { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS, answerers })), JSON.stringify(answerers)).toMatch(/answerers/)
    }
    // The native rules: repeated, not a person token, shorter than needed.
    for (const [answerers, needed] of [
      [[ALICE.id, ALICE.id], undefined],
      [['@alice:tayet.local'], undefined],
      [[ALICE.id], 2],
    ] as Array<[string[], number | undefined]>) {
      const args = { conversation: GENERAL.id, text: 'Publicar?', options: OPTIONS, answerers, ...(needed !== undefined && { needed }) }
      expect(refused(await callTool(c, 'request_approval', args)), JSON.stringify(answerers)).toBe('invalid_argument')
    }
    expect(f.calls).toHaveLength(1)
  })

  it('the tool tells what the field does', async () => {
    h = await startMcp({ approvals: fakeApprovals().approvals })
    const c = await h.client(era)
    const tools = (await c.listTools()).tools
    const tool = tools.find((x) => x.name === 'request_approval')
    expect(tool?.description).toMatch(/answerers/)
    expect(JSON.stringify(tool?.inputSchema)).toMatch(/only people/)
  })
})

// The real core under the tools: close_approval over a request created with blocks by the native API keeps
// the blocks, with or without a new text; a text over the fallback limit is the size code, not `internal`.
describe('close_approval over a request with blocks', () => {
  it('keeps the blocks; an over-long fallback → card_too_large with its size, nothing written', async () => {
    const w = await approvalCoreWorld({ conversation: GENERAL.id, meToken: ME.id })
    h = await startMcp({ approvals: w.core.facade })
    const create = async (): Promise<string> => {
      const res = await fetch(`${h!.url}/v1/conversations/${GENERAL.id}/approvals`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ blocks: [{ type: 'header', text: 'Deploy 42' }, { type: 'section', text: 'Muda **o banco**' }], markdown: true, options: OPTIONS }),
      })
      expect(res.status).toBe(200)
      return ((await res.json()) as { id: string }).id
    }
    const [a, b, c3] = [await create(), await create(), await create()]
    const created = contentOf(w.jobs[0])['io.tayet.approval'] as { blocks: unknown }
    expect(created.blocks).toBeDefined()
    const c = await h.client()
    const withText = ok(await callTool(c, 'close_approval', { conversation: GENERAL.id, id: a, text: 'Encerrado *hoje*' }))
    expect(withText).toMatchObject({ id: a, approval: { state: 'open' } })
    expect(contentOf(w.jobs[3])).toEqual({ msgtype: 'io.tayet.approval', body: 'Encerrado *hoje*', 'io.tayet.approval': { options: OPTIONS, blocks: created.blocks, closed: true } })
    ok(await callTool(c, 'close_approval', { conversation: GENERAL.id, id: b }))
    expect(contentOf(w.jobs[4])).toEqual({ msgtype: 'io.tayet.approval', body: contentOf(w.jobs[1]).body,'io.tayet.approval': { options: OPTIONS, blocks: created.blocks, closed: true } })
    const tooLong = await callTool(c, 'close_approval', { conversation: GENERAL.id, id: c3, text: 'x'.repeat(5 * 1024) })
    expect(refused(tooLong)).toBe('card_too_large: text (5120 bytes, at most 4096)')
    expect(tooLong.structuredContent).toEqual({ code: 'card_too_large', path: 'text', bytes: 5120, max: 4096 })
    expect(w.jobs).toHaveLength(5)
    expect(h.logs.some((l) => l.evt === 'mcp-error')).toBe(false)
    await w.cleanup()
  })
})

// ── `blocks` in request_approval and close_approval ─────────────────────────────────────────────────

const BLOCKS = [{ type: 'header', text: 'Deploy 42' }, { type: 'section', text: 'Muda **o banco**' }]
const FALLBACK = 'Deploy 42\n\nMuda **o banco**'
const LITERAL = [{ kind: 'header', text: 'Deploy 42' }, { kind: 'section', text: { text: 'Muda **o banco**' } }]
const FORMATTED = [{ kind: 'header', text: 'Deploy 42' }, { kind: 'section', text: { text: 'Muda **o banco**', rich: parseCompose('Muda **o banco**').rich } }]

// The calls with every argument as it was given, so that a call with one more argument is another call.
function recording() {
  const calls: unknown[][] = []
  const f = fakeApprovals()
  f.approvals.request = (...args) => {
    calls.push(['request', ...args])
    return Promise.resolve(message({ id: CARD, conversation: args[0], author: ME.id, text: args[1].text, approval: { options: OPTIONS, state: 'open' } }))
  }
  f.approvals.close = (...args) => {
    calls.push(['close', ...args])
    return Promise.resolve(message({ id: args[1], author: ME.id, approval: CLOSED.approval }))
  }
  return { approvals: f.approvals, calls }
}

// The arguments each tool needs besides the content.
const REST = {
  request_approval: { conversation: GENERAL.id, options: OPTIONS },
  close_approval: { conversation: GENERAL.id, id: CARD },
}
type BlocksTool = keyof typeof REST
const BLOCKS_TOOLS: BlocksTool[] = ['request_approval', 'close_approval']

async function openApprovals(era: Era = 'legacy') {
  const r = recording()
  h = await startMcp({ approvals: r.approvals })
  const client = await h.client(era)
  return { ...r, client, call: (tool: BlocksTool, args: Record<string, unknown>) => callTool(client, tool, { ...REST[tool], ...args }) }
}

describe.each<Era>(['legacy', 'modern'])('approval tools with `blocks` (%s era)', (era) => {
  it('request_approval: the blocks and the text reach the facade, never a format of the text; without a text, the one made from the blocks', async () => {
    const { call, calls } = await openApprovals(era)
    ok(await call('request_approval', { blocks: BLOCKS }))
    ok(await call('request_approval', { blocks: BLOCKS, text: '**Publicar?**', thread: '1730000100.000100', mentions: [ALICE.id], needed: 2 }))
    expect(calls).toEqual([
      ['request', GENERAL.id, { text: FALLBACK, blocks: FORMATTED, options: OPTIONS }],
      ['request', GENERAL.id, { text: '**Publicar?**', blocks: FORMATTED, options: OPTIONS, thread: '1730000100.000100', mentions: [ALICE.id], needed: 2 }],
    ])
  })

  it('close_approval: a list replaces, null removes, absent is the call it was; the answer is the state', async () => {
    const { call, calls } = await openApprovals(era)
    const rich = parseCompose('**Fim**').rich
    for (const args of [{ blocks: BLOCKS }, { blocks: BLOCKS, text: '**Fim**' }, { blocks: null }, { blocks: null, text: '**Fim**' }, { blocks: null, text: '**Fim**', markdown: false }, {}, { text: '**Fim**' }]) {
      expect(ok(await call('close_approval', args))).toEqual(CLOSED)
    }
    const at = ['close', GENERAL.id, CARD]
    // Strict: an absent fifth argument is not an undefined one.
    expect(calls).toStrictEqual([
      [...at, FALLBACK, undefined, FORMATTED],
      [...at, '**Fim**', undefined, FORMATTED],
      [...at, undefined, undefined, null],
      [...at, '**Fim**', rich, null],
      [...at, '**Fim**', undefined, null],
      [...at, undefined, undefined],
      [...at, '**Fim**', rich],
    ])
  })
})

describe('approval tools with `blocks`: arguments and errors', () => {
  it.each(BLOCKS_TOOLS)('%s: the blocks are Markdown unless `markdown` is false', async (tool) => {
    const { call, calls } = await openApprovals()
    for (const [markdown, blocks] of [[undefined, FORMATTED], [true, FORMATTED], [false, LITERAL]] as const) {
      ok(await call(tool, { blocks: BLOCKS, ...(markdown !== undefined && { markdown }) }))
      const last = calls.at(-1)?.at(-1)
      expect(tool === 'request_approval' ? (last as { blocks: unknown }).blocks : last, String(markdown)).toEqual(blocks)
    }
  })

  it('request_approval: without blocks a text is required; a blank text and one over 32 KiB are refused with them too; null is no list', async () => {
    const { call, calls } = await openApprovals()
    for (const args of [{}, { text: ' ' }, { text: ' ', blocks: BLOCKS }]) expect(refused(await call('request_approval', args)), JSON.stringify(args)).toBe('invalid_argument')
    for (const args of [{}, { blocks: BLOCKS }]) {
      const answer = await call('request_approval', { ...args, text: 'x'.repeat(32 * 1024 + 1) })
      expect(refused(answer)).toBe('payload_too_large')
      expect(answer.structuredContent).toEqual({ code: 'payload_too_large' })
    }
    expect(refused(await call('request_approval', { text: 'Publicar?', blocks: null }))).toMatch(/blocks/)
    expect(calls).toEqual([])
    ok(await call('request_approval', { text: 'x'.repeat(32 * 1024) }))
    expect(calls).toHaveLength(1)
  })

  it('close_approval: a blank text and one over 32 KiB are refused with a list, with null and without', async () => {
    const { call, calls } = await openApprovals()
    for (const extra of [{}, { blocks: null }, { blocks: BLOCKS }]) {
      expect(refused(await call('close_approval', { ...extra, text: ' ' }))).toBe('invalid_argument')
      expect(refused(await call('close_approval', { ...extra, text: 'x'.repeat(32 * 1024 + 1) }))).toBe('payload_too_large')
    }
    expect(calls).toEqual([])
  })

  it.each(BLOCKS_TOOLS)('%s: invalid blocks are refused at their position, with nothing the caller sent, before the facade', async (tool) => {
    const { call, calls } = await openApprovals()
    const MARK = 'MARCA7f3'
    for (const [blocks, path] of [
      [[], 'blocks'],
      [[{ type: 'header', text: 'a', [MARK]: MARK }], 'blocks[0]'],
      [[BLOCKS[0], { type: 'section', fields: [MARK.repeat(300)] }], 'blocks[1].fields[0]'],
      [[{ type: 'alert', text: 'a', level: MARK }], 'blocks[0].level'],
      [[{ type: MARK }], 'blocks[0].type'],
    ] as Array<[unknown[], string]>) {
      const answer = await call(tool, { blocks })
      expect(refused(answer)).toBe(`invalid_blocks: ${path}`)
      expect(answer.structuredContent).toEqual({ code: 'invalid_blocks', path })
      expect(JSON.stringify(answer)).not.toContain(MARK)
    }
    expect(JSON.stringify(h!.logs)).not.toContain(MARK)
    expect(h!.logs.some((l) => l.evt === 'mcp-error')).toBe(false)
    expect(calls).toEqual([])
  })

  it.each(BLOCKS_TOOLS)('%s: a field named __proto__ is refused at its object too, before the facade', async (tool) => {
    const { call, calls } = await openApprovals()
    for (const [blocks, path] of [
      ['[{"type":"header","text":"a","__proto__":{"MARCA7f3":1}}]', 'blocks[0]'],
      ['[{"type":"container","title":"a","child_blocks":[{"type":"header","text":"a","__proto__":{"MARCA7f3":1}}]}]', 'blocks[0].child_blocks[0]'],
    ] as const) {
      const answer = await call(tool, { blocks: JSON.parse(blocks) as unknown, text: 'Pedido' })
      expect(refused(answer)).toBe(`invalid_blocks: ${path}`)
      expect(answer.structuredContent).toEqual({ code: 'invalid_blocks', path })
      expect(JSON.stringify([answer, h!.logs])).not.toContain('MARCA7f3')
    }
    expect(calls).toEqual([])
  })

  it('close_approval: the description of `text` says when an absent one stays and when it is made again', async () => {
    const { client, call, calls } = await openApprovals()
    const { properties } = (await client.listTools()).tools.find((t) => t.name === 'close_approval')!.inputSchema
    expect((properties as Record<string, { description?: string }>).text?.description).toContain(
      'Absent: the current text stays, except when `blocks` is a list: then it is made again from those blocks.',
    )
    for (const args of [{}, { blocks: null }, { blocks: BLOCKS }]) ok(await call('close_approval', args))
    expect(calls.map((c) => c[3])).toEqual([undefined, undefined, FALLBACK])
  })

  it.each(BLOCKS_TOOLS)('%s: an id shape in a block, in the text or only in the text made from the blocks is refused before the facade', async (tool) => {
    const { call, calls } = await openApprovals()
    const cut = [{ type: 'section', text: 'a'.repeat(2000) }, { type: 'section', text: `${'b'.repeat(2046)} $${'Q'.repeat(60)}` }]
    for (const [args, refusals] of [
      [{ blocks: [{ type: 'section', fields: ['ok', '**@alice:tayet.local**'] }] }, [{ field: 'blocks[0].fields[1]', pattern: 'user_id' }]],
      [{ blocks: BLOCKS, text: 'com @alice:tayet.local' }, [{ field: 'text', pattern: 'user_id' }]],
      [{ blocks: [{ type: 'section', text: '_$' + 'Q'.repeat(43) + '_' }], text: 'Pedido' }, [{ field: 'blocks[0].text', pattern: 'message_id' }]],
      [{ blocks: cut }, [{ field: 'text', pattern: 'message_id' }]],
    ] as Array<[Record<string, unknown>, unknown[]]>) {
      const answer = await call(tool, args)
      expect(refused(answer)).toBe('content_refused')
      expect(answer.structuredContent).toEqual({ code: 'content_refused', refused: refusals })
      expect(JSON.stringify([answer, h!.logs])).not.toMatch(/alice|QQQQ/)
    }
    expect(calls).toEqual([])
    // With a text of its own, the cut one is not used.
    ok(await call(tool, { blocks: cut, text: 'Pedido' }))
    expect(calls).toHaveLength(1)
  })

  it('request_approval: an option is still probed beside blocks; close_approval with null probes the formatted text', async () => {
    const { call, calls } = await openApprovals()
    const inLabel = await call('request_approval', { blocks: BLOCKS, options: [{ id: 'a', label: '@bob:tayet.local' }] })
    expect(inLabel.structuredContent).toEqual({ code: 'content_refused', refused: [{ field: 'approval.options[0].label', pattern: 'user_id' }] })
    const inRich = await call('close_approval', { blocks: null, text: '_$' + 'Q'.repeat(43) + '_' })
    expect(inRich.structuredContent).toEqual({ code: 'content_refused', refused: [{ field: 'text', pattern: 'message_id' }] })
    expect(calls).toEqual([])
  })

  it('approvals without cards: the card tools answer unavailable and the approval tools take blocks', async () => {
    const { client, call } = await openApprovals()
    for (const tool of ['send_card', 'update_card']) {
      const answer = await callTool(client, tool, { conversation: GENERAL.id, id: CARD, blocks: BLOCKS })
      expect(refused(answer)).toBe('unavailable')
      expect(answer.structuredContent).toEqual({ code: 'unavailable' })
    }
    for (const tool of BLOCKS_TOOLS) ok(await call(tool, { blocks: BLOCKS }))
  })
})

// The size of a request with blocks is the core's to check, on its closing edit: over it, nothing is written.
describe('approval tools with `blocks` over the real core: the size', () => {
  // Blocks whose closing edit (for `target`) has exactly `bytes`: Markdown and two-byte characters included.
  const sized = (bytes: number, target: string): unknown[] => {
    const make = (n: number, pad: number) => [
      { type: 'header', text: 'h'.repeat(1 + pad) },
      ...Array.from({ length: 9 }, () => ({ type: 'section', text: 'a'.repeat(2900) })),
      { type: 'section', text: `**é** ${'b'.repeat(n)}` },
    ]
    const size = (raw: unknown[]): number => Buffer.byteLength(JSON.stringify(buildApprovalEditContent('Pedido', undefined, OPTIONS, true, target, undefined, undefined, approvalBlocksOf(raw, true))))
    const left = bytes - size(make(1, 0))
    const raw = make(1 + Math.floor(left / 2), left % 2)
    expect(size(raw)).toBe(bytes)
    return raw
  }
  const expectTooLarge = (answer: ToolAnswer, path: string, max: number): void => {
    expect(refused(answer)).toBe(`card_too_large: ${path} (${max + 1} bytes, at most ${max})`)
    expect(answer.structuredContent).toEqual({ code: 'card_too_large', path, bytes: max + 1, max })
  }

  it('request_approval: at the limits it is sent; one byte above, nothing is written and no card is watched', async () => {
    const w = await approvalCoreWorld({ conversation: GENERAL.id, meToken: ME.id })
    h = await startMcp({ approvals: w.core.facade })
    const c = await h.client()
    const call = (args: Record<string, unknown>) => callTool(c, 'request_approval', { ...REST.request_approval, ...args })
    expectTooLarge(await call({ blocks: sized(CARD_MAX_BYTES + 1, CARD_EDIT_TARGET), text: 'Pedido' }), 'blocks', CARD_MAX_BYTES)
    expectTooLarge(await call({ blocks: BLOCKS, text: 'é'.repeat(2048) + 'x' }), 'text', CARD_FALLBACK_MAX_BYTES)
    expect(w.jobs).toEqual([])
    expect(w.watch.size).toBe(0)
    ok(await call({ blocks: sized(CARD_MAX_BYTES, CARD_EDIT_TARGET), text: 'Pedido' }))
    ok(await call({ blocks: BLOCKS, text: 'é'.repeat(2048) }))
    expect(w.jobs).toHaveLength(2)
    expect(h.logs.some((l) => l.evt === 'mcp-error')).toBe(false)
    await w.cleanup()
  })

  it('close_approval: at the limits it is written; one byte above, nothing is written', async () => {
    const open = (id: string) => ({ id, original: { msgtype: 'io.tayet.approval', body: 'Pedido', 'io.tayet.approval': { options: OPTIONS } } })
    const w = await approvalCoreWorld({ conversation: GENERAL.id, meToken: ME.id, events: [open('$c'), open('$d')] })
    h = await startMcp({ approvals: w.core.facade })
    const c = await h.client()
    const call = (id: string, args: Record<string, unknown>) => callTool(c, 'close_approval', { conversation: GENERAL.id, id: w.tsOf(id), ...args })
    expectTooLarge(await call('$c', { blocks: sized(CARD_MAX_BYTES + 1, '$c'), text: 'Pedido' }), 'blocks', CARD_MAX_BYTES)
    expectTooLarge(await call('$c', { blocks: BLOCKS, text: 'é'.repeat(2048) + 'x' }), 'text', CARD_FALLBACK_MAX_BYTES)
    expect(w.jobs).toEqual([])
    ok(await call('$c', { blocks: sized(CARD_MAX_BYTES, '$c'), text: 'Pedido' }))
    ok(await call('$d', { blocks: BLOCKS, text: 'é'.repeat(2048) }))
    expect(w.jobs).toHaveLength(2)
    expect(h.logs.some((l) => l.evt === 'mcp-error')).toBe(false)
    await w.cleanup()
  })

  it('null takes the blocks out and the text comes back with its format', async () => {
    const w = await approvalCoreWorld({ conversation: GENERAL.id, meToken: ME.id })
    h = await startMcp({ approvals: w.core.facade })
    const c = await h.client()
    const { id } = ok(await callTool(c, 'request_approval', { ...REST.request_approval, blocks: BLOCKS }))
    ok(await callTool(c, 'close_approval', { conversation: GENERAL.id, id, blocks: null, text: 'Encerrado **hoje**' }))
    const shown = contentOf(w.jobs[1])
    expect(shown).toMatchObject({ body: 'Encerrado **hoje**', formatted_body: expect.stringContaining('<strong>hoje</strong>') as unknown, 'io.tayet.approval': { closed: true } })
    expect(shown['io.tayet.approval']).not.toHaveProperty('blocks')
    await w.cleanup()
  })
})
