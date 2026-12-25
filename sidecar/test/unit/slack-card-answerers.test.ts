import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readApprovers } from '../../src/api/slack/actions'
import { open, type Frame, type RawSocket } from '../support/slack-socket'
import { ALICE, BOB, GENERAL, TOKEN, call, createWorld, idLeaks, refusal, startSlack, type SlackHarness } from '../support/slack-world'
import { fakeApprovals, type FakeApprovals } from '../support/slack-approvals'

// The card that names who may answer it, on the Slack layer: `event_payload.approvers` of an approval
// `metadata` on chat.postMessage and chat.update (and the response_url), through the real @slack/web-api
// (a form body, the metadata as a JSON string) and a raw JSON body.

let h: SlackHarness
let approvals: FakeApprovals
let dir: string
let file: string
const sockets: RawSocket[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'slack-card-answerers-'))
  file = join(dir, 'slack-cards.json')
  const world = createWorld()
  approvals = fakeApprovals(world)
  h = await startSlack({ world, approvals, cardsFile: file })
})
afterEach(async () => {
  for (const s of sockets.splice(0)) s.ws.terminate()
  await h.close()
  await rm(dir, { recursive: true, force: true })
})

// 26 distinct person tokens.
const PEOPLE = Array.from({ length: 26 }, (_, i) => `U${String.fromCharCode(65 + i)}AAAAAAAAA`)
const button = (label: string, over: Record<string, unknown> = {}) => ({ type: 'button', text: { type: 'plain_text', text: label }, ...over })
const yesNo = [{ type: 'actions', block_id: 'release', elements: [button('Sim', { action_id: 'yes' }), button('Não', { action_id: 'no' })] }]
const okCancel = [{ type: 'actions', block_id: 'release', elements: [button('Ok', { action_id: 'ok' }), button('Cancelar', { action_id: 'cancel' })] }]
const approval = (approvers: unknown, over: Record<string, unknown> = {}) => ({ event_type: 'approval', event_payload: { approvers, ...over } })

const post = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const res = await call(h.client(), 'chat.postMessage', { channel: GENERAL.id, ...args })
  expect(idLeaks(res)).toEqual([])
  return res
}
const update = (ts: string, args: Record<string, unknown>) => call(h.client(), 'chat.update', { channel: GENERAL.id, ts, ...args })
const requests = () => approvals.calls.filter((c) => c.op === 'request')
const closes = () => approvals.calls.filter((c) => c.op === 'close')
const checks = () => approvals.calls.filter((c) => c.op === 'prepare')
const edits = () => h.world.calls.filter((c) => c.op === 'edit')
const posts = () => h.world.calls.filter((c) => c.op === 'post')
const stateOf = async (ts: string) => (await approvals.state(GENERAL.id, ts)).approval

describe('readApprovers — the rules (pure)', () => {
  it('no list: no metadata, another event type or shape, no event_payload, no approvers, an empty list', () => {
    expect(readApprovers(undefined)).toBeUndefined()
    expect(readApprovers({ event_type: 'task_created', event_payload: { approvers: 7 } })).toBeUndefined()
    expect(readApprovers({ event_payload: { approvers: [ALICE.id] } })).toBeUndefined()
    expect(readApprovers([approval([ALICE.id])])).toBeUndefined()
    expect(readApprovers('approval')).toBeUndefined()
    expect(readApprovers({ event_type: 'approval' })).toBeUndefined()
    expect(readApprovers(approval(undefined))).toBeUndefined()
    expect(readApprovers(approval([]))).toBeUndefined()
  })

  it('a list of strings: the list without repeats, in order; both event types', () => {
    expect(readApprovers(approval([BOB.id, ALICE.id, BOB.id]))).toEqual([BOB.id, ALICE.id])
    expect(readApprovers({ event_type: 'slack_approval', event_payload: { approvers: [ALICE.id] } })).toEqual([ALICE.id])
    // 26 with a repeat → 25: passes.
    expect(readApprovers(approval([...PEOPLE.slice(0, 25), PEOPLE[0]]))).toHaveLength(25)
  })

  it('invalid_arguments: event_payload not an object, approvers not a list of strings, more than 25 distinct', () => {
    const bad = [{ event_type: 'approval', event_payload: 'x' }, { event_type: 'approval', event_payload: null }, { event_type: 'slack_approval', event_payload: [] }, approval(ALICE.id), approval(null), approval([ALICE.id, 7]), approval([{ id: ALICE.id }]), approval(PEOPLE)]
    for (const m of bad) expect(() => readApprovers(m), JSON.stringify(m)).toThrow(expect.objectContaining({ code: 'invalid_arguments' }) as Error)
  })

  it('no other field is read: a title with the shape of an internal id neither refuses nor changes the list', () => {
    expect(readApprovers(approval([ALICE.id], { title: '@alice:tayet.example', source: '!room:tayet.example', urgency: 9, options: 'x' }))).toEqual([ALICE.id])
  })
})

describe('chat.postMessage with an approval metadata', () => {
  it('the list goes to the facade as answerers (a form body: the metadata as a JSON string); the card stores it', async () => {
    const res = await post({ text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id, BOB.id]) })
    expect(requests()).toEqual([expect.objectContaining({ op: 'request', text: 'Publicar?', answerers: [ALICE.id, BOB.id] })])
    expect((await stateOf(res.ts as string)).answerers).toEqual([ALICE.id, BOB.id])
    // The answer carries no metadata and no list.
    expect(JSON.stringify(res)).not.toMatch(/approvers|answerers|"metadata"|event_payload/)
  })

  it('a JSON body: the metadata as an object', async () => {
    const body = { channel: GENERAL.id, text: 'Publicar?', blocks: yesNo, metadata: approval([BOB.id]) }
    const res = (await (await fetch(`${h.url}/slack/api/chat.postMessage`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as Record<string, unknown>
    expect(res.ok).toBe(true)
    expect(requests()).toEqual([expect.objectContaining({ answerers: [BOB.id] })])
  })

  it('slack_approval is read too', async () => {
    await post({ text: 'Publicar?', blocks: yesNo, metadata: { event_type: 'slack_approval', event_payload: { approvers: [ALICE.id] } } })
    expect(requests()).toEqual([expect.objectContaining({ answerers: [ALICE.id] })])
  })

  it('no list, no warning: no metadata, another event type, no approvers, an empty list', async () => {
    const metas = [undefined, { event_type: 'deploy', event_payload: { approvers: [ALICE.id] } }, { event_type: 'approval', event_payload: { title: 'x' } }, approval([])]
    for (const metadata of metas) {
      const res = await post({ text: 'Publicar?', blocks: yesNo, ...(metadata !== undefined && { metadata }) })
      expect((res.response_metadata as { warnings?: unknown } | undefined)?.warnings).toBeUndefined()
    }
    expect(requests()).toHaveLength(4)
    for (const r of requests()) expect(r).not.toHaveProperty('answerers')
  })

  it('invalid_arguments and nothing sent: not a list, an item that is not a string, 26 distinct', async () => {
    for (const approvers of [ALICE.id, [ALICE.id, 3], PEOPLE]) {
      expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'Publicar?', blocks: yesNo, metadata: approval(approvers) }), JSON.stringify(approvers)).toBe('invalid_arguments')
    }
    expect(requests()).toEqual([])
    expect(posts()).toEqual([])
  })

  it('repeats are taken out before the core: 26 with a repeat → 25 sent', async () => {
    await post({ text: 'Publicar?', blocks: yesNo, metadata: approval([BOB.id, ALICE.id, BOB.id]) })
    await post({ text: 'Publicar?', blocks: yesNo, metadata: approval([...PEOPLE.slice(0, 25), PEOPLE[3]]) })
    expect(requests().map((r) => r.answerers)).toEqual([[BOB.id, ALICE.id], PEOPLE.slice(0, 25)])
  })

  it('the core refuses who may be named → invalid_arguments; its read of the members fails → internal_error; nothing sent', async () => {
    approvals.refused.add(BOB.id)
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id, BOB.id]) })).toBe('invalid_arguments')
    approvals.membersFail = true
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id]) })).toBe('internal_error')
    expect(requests()).toEqual([])
    expect(posts()).toEqual([])
  })

  it('a message with no buttons: the approval metadata is ignored, even an invalid one, with no warning', async () => {
    const res = await post({ text: 'Só um aviso', metadata: approval('not a list') })
    expect((res.response_metadata as { warnings?: unknown } | undefined)?.warnings).toBeUndefined()
    expect(posts()).toHaveLength(1)
    expect(requests()).toEqual([])
    // A metadata that is not even JSON, with no buttons: ignored too.
    await post({ text: 'Outro aviso', metadata: '{' })
    expect(posts()).toHaveLength(2)
  })

  it('the other fields are neither read nor scanned: a title with the shape of an internal id passes', async () => {
    const res = await post({ text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id], { title: '@alice:tayet.example', context: [{ text: '!room:tayet.example' }] }) })
    expect(requests()).toEqual([expect.objectContaining({ answerers: [ALICE.id] })])
    expect(JSON.stringify(requests())).not.toMatch(/tayet\.example/)
    expect(JSON.stringify(res)).not.toMatch(/tayet\.example/)
  })
})

describe('chat.update on a card with a list', () => {
  const origin = async (approvers?: string[]): Promise<string> => (await post({ text: 'Publicar?', blocks: yesNo, ...(approvers !== undefined && { metadata: approval(approvers) }) })).ts as string

  it('a new card of the chain, no metadata in the call: it inherits the list of the card it replaces; checked before the close', async () => {
    const ts = await origin([ALICE.id, BOB.id])
    const res = await update(ts, { text: 'Publicar agora?', blocks: okCancel })
    expect(idLeaks(res)).toEqual([])
    expect(requests()).toHaveLength(2)
    expect(requests()[1]).toMatchObject({ text: 'Publicar agora?', answerers: [ALICE.id, BOB.id] })
    expect(approvals.calls.map((c) => c.op)).toEqual(['request', 'prepare', 'close', 'request'])
    // The whole request is checked, in the place of the card it takes.
    expect(checks()).toEqual([{ op: 'prepare', conversation: GENERAL.id, text: 'Publicar agora?', options: [{ id: 'ok', label: 'Ok' }, { id: 'cancel', label: 'Cancelar' }], answerers: [ALICE.id, BOB.id], inPlaceOf: ts }])
  })

  it('an approval metadata with an empty list (or no list) inherits, as a call without metadata', async () => {
    const ts = await origin([ALICE.id])
    await update(ts, { text: 'Publicar agora?', blocks: okCancel, metadata: approval([]) })
    await update(ts, { text: 'Publicar já?', blocks: yesNo, metadata: { event_type: 'approval', event_payload: {} } })
    expect(requests().map((r) => r.answerers)).toEqual([[ALICE.id], [ALICE.id], [ALICE.id]])
  })

  it('the call’s list replaces the inherited one', async () => {
    const ts = await origin([ALICE.id])
    await update(ts, { text: 'Publicar agora?', blocks: okCancel, metadata: approval([BOB.id, BOB.id]) })
    expect(requests()[1]).toMatchObject({ answerers: [BOB.id] })
  })

  it('a card with no list gets the call’s list on the new card; the same options and a list → another card', async () => {
    const ts = await origin()
    await update(ts, { text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id]) })
    expect(closes()).toEqual([expect.objectContaining({ ts })])
    expect(requests()[1]).toMatchObject({ answerers: [ALICE.id] })
    expect(edits()).toEqual([])
  })

  it('open card, same buttons, another list: the card closes and a new one is posted', async () => {
    const ts = await origin([ALICE.id, BOB.id])
    const res = await update(ts, { text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id]) })
    expect(closes()).toEqual([expect.objectContaining({ op: 'close', ts })])
    expect(requests()).toHaveLength(2)
    expect(requests()[1]).toMatchObject({ answerers: [ALICE.id] })
    expect(edits()).toEqual([])
    expect((await stateOf(ts)).state).toBe('closed')
    // The answer keeps the ts passed; the new card is in `message`.
    expect(res.ts).toBe(ts)
    expect((res.message as { ts: string }).ts).not.toBe(ts)
  })

  it('open card, same buttons, the same list in another order: edited in place', async () => {
    const ts = await origin([ALICE.id, BOB.id])
    await update(ts, { text: 'Publicar *já*?', blocks: yesNo, metadata: approval([BOB.id, ALICE.id]) })
    await update(ts, { text: 'Publicar hoje?', blocks: yesNo })
    expect(edits()).toHaveLength(2)
    expect(requests()).toHaveLength(1)
    expect(closes()).toEqual([])
    expect(checks()).toEqual([])
    expect((await stateOf(ts)).state).toBe('open')
  })

  it('chat.update with no actions block: the request edited and the card closed; the metadata is ignored', async () => {
    const ts = await origin([ALICE.id])
    await update(ts, { text: 'Encerrado', metadata: approval('not a list') })
    expect(edits()).toHaveLength(1)
    expect(closes()).toHaveLength(1)
    expect(checks()).toEqual([])
    expect(requests()).toHaveLength(1)
  })

  it('a refused list (inherited or the call’s): invalid_arguments before any effect — nothing closed, edited or sent; the file intact', async () => {
    const ts = await origin([ALICE.id, BOB.id])
    const before = await readFile(file, 'utf8')
    // Bob left the conversation after the card went out: the inherited list is refused.
    approvals.refused.add(BOB.id)
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts, text: 'Publicar agora?', blocks: okCancel })).toBe('invalid_arguments')
    // The call's list, with someone refused; and a list of the wrong shape.
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts, text: 'Publicar?', blocks: yesNo, metadata: approval([BOB.id]) })).toBe('invalid_arguments')
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts, text: 'Publicar?', blocks: yesNo, metadata: approval([7]) })).toBe('invalid_arguments')
    // The core cannot read the members: internal_error, the same way.
    approvals.membersFail = true
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts, text: 'Publicar agora?', blocks: okCancel })).toBe('internal_error')
    expect(closes()).toEqual([])
    expect(edits()).toEqual([])
    expect(requests()).toHaveLength(1)
    expect((await stateOf(ts)).state).toBe('open')
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('an answered card, no metadata: the new card inherits the list', async () => {
    const ts = await origin([ALICE.id])
    approvals.answer(GENERAL.id, ts, 'yes', ALICE.id, 1_732_000_500_123)
    await update(ts, { text: 'De novo?', blocks: yesNo })
    expect(closes()).toEqual([])
    expect(requests()[1]).toMatchObject({ answerers: [ALICE.id] })
  })
})

describe('the response_url of a card with a list', () => {
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 30))
  async function sock(): Promise<RawSocket> {
    const s = await open(h)
    sockets.push(s)
    await s.next((f: Frame) => f.type === 'hello')
    return s
  }

  it('new buttons through the response_url: the new card inherits the list; a refused list touches nothing', async () => {
    const s = await sock()
    const ts = (await post({ text: 'Publicar?', blocks: yesNo, metadata: approval([ALICE.id, BOB.id]) })).ts as string
    approvals.answer(GENERAL.id, ts, 'yes', ALICE.id, 1_732_000_500_123)
    h.world.emit({ type: 'approval.answered', conversation: GENERAL.id, id: ts, option: 'yes', by: ALICE.id, at: 1_732_000_500_123 })
    const f = await s.next((x: Frame) => x.type === 'interactive')
    s.send({ envelope_id: f.envelope_id })
    await tick()
    const url = (f.payload as Record<string, unknown>).response_url as string
    const respond = async (body: unknown) => {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }
    approvals.refused.add(BOB.id)
    expect(await respond({ replace_original: true, text: 'Outra rodada?', blocks: okCancel })).toEqual({ status: 400, body: { ok: false, error: 'invalid_arguments' } })
    expect(requests()).toHaveLength(1)
    approvals.refused.clear()
    expect(await respond({ replace_original: true, text: 'Outra rodada?', blocks: okCancel })).toEqual({ status: 200, body: { ok: true } })
    expect(requests()).toHaveLength(2)
    expect(requests()[1]).toMatchObject({ text: 'Outra rodada?', answerers: [ALICE.id, BOB.id] })
  })
})
