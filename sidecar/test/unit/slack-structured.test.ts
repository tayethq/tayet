import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { CardBlock } from '@tayet/shared'
import { cardBlocksWire, readCardBlocks as storedBlocks } from '@tayet/shared/internal'
import { WriteError } from '../../src/core/write'
import { ALICE, BOB, GENERAL, ME, TOKEN, call, createWorld, idLeaks, message, refusal, refusalData, startSlack, type Call, type SlackHarness, type World } from '../support/slack-world'
import { fakeApprovals, type FakeApprovals } from '../support/slack-approvals'
import { fakeStructured, type FakeStructured } from '../support/slack-structured'

// Structured blocks on the Slack layer, through the real @slack/web-api: chat.postMessage makes a card or a
// request with blocks, chat.update acts by its target, and what each answers. The conversion itself:
// slack-card-blocks.test.ts; the real approval core under the layer: slack-chat.test.ts.

let h: SlackHarness
let world: World
let approvals: FakeApprovals
let cards: FakeStructured
beforeEach(async () => {
  world = createWorld()
  approvals = fakeApprovals(world)
  cards = fakeStructured(world)
  h = await startSlack({ world, approvals, cards })
})
afterEach(() => h.close())

const plain = (text: string) => ({ type: 'plain_text', text })
const md = (text: string) => ({ type: 'mrkdwn', text })
const ALERT = { type: 'alert', text: plain('Atenção'), level: 'warning' }
const CARD_ALERT = { kind: 'alert', text: 'Atenção', level: 'warning' }
const HEADER = { type: 'header', text: plain('Deploy 42') }
const button = (label: string, over: Record<string, unknown> = {}) => ({ type: 'button', text: plain(label), ...over })
const actions = (...labels: string[]) => ({ type: 'actions', block_id: 'release', elements: labels.map((l) => button(l, { action_id: l.toLowerCase() })) })
const YES_NO = [{ id: 'sim', label: 'Sim' }, { id: 'nao', label: 'Nao' }]
const ROOT = '1730000100.000100'
const ID = '@u-abcdefghijkl:chat.example.com'

type Answer = Record<string, unknown> & { ts: string; message: Record<string, unknown> & { ts: string } }
const ok = async (method: string, args: Record<string, unknown>): Promise<Answer> => {
  const res = await call(h.client(), method, { channel: GENERAL.id, ...args })
  expect(idLeaks(res)).toEqual([])
  return res as Answer
}
const post = (args: Record<string, unknown>) => ok('chat.postMessage', args)
const update = (ts: string, args: Record<string, unknown>) => ok('chat.update', { ts, ...args })
const refused = (method: string, args: Record<string, unknown>) => refusal(h.client(), method, { channel: GENERAL.id, ...args })
const warningsOf = (res: Record<string, unknown>) => (res.response_metadata as { warnings?: string[] } | undefined)?.warnings
const writes = () => [...world.calls, ...cards.calls, ...approvals.calls.filter((c) => c.op !== 'prepare')]
// The effects in the order they happened, whatever the facade.
const ordered = () => {
  const log: Call[] = []
  for (const calls of [world.calls, cards.calls, approvals.calls]) {
    calls.push = (...c: Call[]) => {
      log.push(...c)
      return Array.prototype.push.apply(calls, c)
    }
  }
  return log
}
const newCard = async (args: Record<string, unknown> = {}) => {
  const { ts } = await post({ blocks: [ALERT], ...args })
  cards.calls.length = 0
  return ts
}
const newRequest = async (args: Record<string, unknown> = {}) => {
  const { ts } = await post({ text: 'Publicar?', blocks: [ALERT, actions('Sim', 'Nao')], ...args })
  approvals.calls.length = 0
  return ts
}
const newText = async () => {
  const { ts } = await post({ text: 'comum' })
  world.calls.length = 0
  return ts
}

describe('chat.postMessage → a card', () => {
  it.each([
    ['alert', ALERT],
    ['container', { type: 'container', title: plain('T'), child_blocks: [HEADER] }],
    ['plan', { type: 'plan', title: 'P', tasks: [{ task_id: '1', title: 'A', status: 'pending' }] }],
    ['task_card', { type: 'task_card', task_id: '1', title: 'A', status: 'pending' }],
    ['a section with fields', { type: 'section', fields: [md('a')] }],
  ])('%s: a card is created, no text is posted', async (_what, block) => {
    await post({ blocks: [block] })
    expect(writes().map((c) => c.op)).toEqual(['create'])
  })

  it.each([
    ['header', [HEADER], 'Deploy 42'],
    ['plain section, context, rich_text, divider', [{ type: 'section', text: md('a') }, { type: 'context', elements: [md('b')] }, { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'c' }] }] }, { type: 'divider' }], 'a\n\nb\n\nc'],
  ])('%s: the text message of before', async (_what, blocks, text) => {
    const res = await post({ blocks })
    expect(world.calls).toMatchObject([{ op: 'post', text }])
    expect(cards.calls).toEqual([])
    expect(res.message).not.toHaveProperty('blocks')
  })

  it('markdown_text is never a card', async () => {
    await post({ markdown_text: '**a**' })
    expect(writes().map((c) => c.op)).toEqual(['post'])
  })

  it('the text is the fallback, plain; its people come first, then the blocks’, with no repeat; in the thread', async () => {
    const res = await post({
      text: 'para <@UBOBAAAAAAA> *já*', thread_ts: ROOT, username: 'Outro',
      blocks: [{ type: 'markdown', text: 'x' }, { type: 'image', alt_text: 'a' }, { type: 'section', fields: [md('<@UALICEAAAAA>'), md('<@UBOBAAAAAAA>')] }],
    })
    expect(cards.calls).toEqual([{
      op: 'create', conversation: GENERAL.id, text: 'para @Bob já', mentions: [BOB.id, ALICE.id], thread: ROOT,
      blocks: [{ kind: 'section', text: { text: 'x' } }, { kind: 'section', fields: [{ text: '@Alice Souza' }, { text: '@Bob' }] }],
    }])
    expect(warningsOf(res)).toEqual(['blocks_unsupported:image', 'ignored_argument:username'])
    expect(res).toMatchObject({
      channel: GENERAL.id, ts: res.message.ts,
      message: { type: 'message', user: ME.id, thread_ts: ROOT, text: '<@UBOBAAAAAAA> <@UALICEAAAAA> para @Bob já', blocks: [{ type: 'section', text: md('x') }, { type: 'section', fields: [md('@Alice Souza'), md('@Bob')] }] },
    })
  })

  it('no text, or a blank one: the fallback is generated from the blocks', async () => {
    await post({ blocks: [HEADER, ALERT] })
    await post({ text: '  ', blocks: [HEADER, ALERT] })
    expect(cards.calls.map((c) => c.text)).toEqual(['Deploy 42\n\nAtenção', 'Deploy 42\n\nAtenção'])
  })

  it('mrkdwn: false takes the fallback as it is', async () => {
    await post({ text: '*a* &amp; <@UBOBAAAAAAA>', mrkdwn: false, blocks: [ALERT] })
    expect(cards.calls).toEqual([{ op: 'create', conversation: GENERAL.id, text: '*a* & <@UBOBAAAAAAA>', blocks: [CARD_ALERT] }])
  })

  it('a fallback over 4 KiB is cut with message_truncated; at the limit it is not; over 32 KiB → msg_too_long', async () => {
    expect(warningsOf(await post({ text: 'a'.repeat(4096), blocks: [ALERT] }))).toBeUndefined()
    expect(warningsOf(await post({ text: 'a'.repeat(4097), blocks: [ALERT] }))).toEqual(['message_truncated'])
    expect(cards.calls.map((c) => Buffer.byteLength(c.text as string))).toEqual([4096, 4096])
    expect(cards.calls[1]?.text).toMatch(/a…$/)
    expect(await refused('chat.postMessage', { text: 'a'.repeat(32 * 1024 + 1), blocks: [ALERT] })).toBe('msg_too_long')
    expect(cards.calls).toHaveLength(2)
  })

  it('a generated fallback that is cut warns too; one that fits does not', async () => {
    const long = { type: 'section', text: md('a'.repeat(3000)) }
    expect(warningsOf(await post({ blocks: [ALERT, long, long] }))).toEqual(['message_truncated'])
    expect(warningsOf(await post({ blocks: [ALERT, long, actions('Sim')] }))).toBeUndefined()
    expect(warningsOf(await post({ blocks: [ALERT, long, long, actions('Sim')] }))).toEqual(['message_truncated'])
    expect(cards.calls.map((c) => Buffer.byteLength(c.text as string))).toEqual([4096])
  })

  it('the text is measured as it was sent: over 32 KiB of blank lines is msg_too_long, with nothing written', async () => {
    const [card, request] = [await newCard(), await newRequest()]
    // With characters around them, and entirely blank.
    for (const text of [`a${'\n'.repeat(32 * 1024)}b`, '\n'.repeat(32 * 1024 + 1)]) {
      for (const buttons of [[], [actions('Sim', 'Nao')]]) expect(await refused('chat.postMessage', { text, blocks: [ALERT, ...buttons] })).toBe('msg_too_long')
      for (const ts of [card, request]) expect(await refused('chat.update', { ts, text, blocks: [ALERT] })).toBe('msg_too_long')
    }
    expect(writes()).toEqual([])
    // At the limit a blank text is no text: the fallback comes from the blocks.
    await post({ text: '\n'.repeat(32 * 1024), blocks: [ALERT] })
    expect(cards.calls.map((c) => c.text)).toEqual(['Atenção'])
  })

  it('spaces the conversion drops do not count towards the ceiling, on a post and on an update', async () => {
    const ts = await newCard()
    const spaces = (n: number) => ({ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: ' '.repeat(n) }] }] })
    for (const n of [3500, 33 * 1024]) {
      await post({ blocks: [ALERT, spaces(n)] })
      await update(ts, { blocks: [ALERT, spaces(n)] })
    }
    expect(cards.calls.map((c) => [c.op, c.blocks])).toEqual([['create', [CARD_ALERT]], ['replace', [CARD_ALERT]], ['create', [CARD_ALERT]], ['replace', [CARD_ALERT]]])
  })

  it('actions with no button left: a card, with the warnings of both', async () => {
    const res = await post({ blocks: [ALERT, { type: 'image' }, { type: 'actions', elements: [button('Abrir', { url: 'https://ex.com' })] }] })
    expect(writes().map((c) => c.op)).toEqual(['create'])
    expect(warningsOf(res)).toEqual(['blocks_unsupported:image', 'blocks_unsupported:button_url'])
  })

  it('nothing structured left once converted: the text message of before, with the warnings of both', async () => {
    const res = await post({ blocks: [HEADER, { type: 'container', title: plain('T'), child_blocks: [{ type: 'divider' }] }] })
    expect(world.calls).toMatchObject([{ op: 'post', text: 'Deploy 42' }])
    expect(warningsOf(res)).toEqual(['blocks_unsupported:container'])
    expect(await refused('chat.postMessage', { blocks: [{ type: 'container', title: plain('T'), child_blocks: [] }] })).toBe('no_text')
  })

  it('the ceiling is for cards only: with nothing structured left, a long rich_text leaves the call to its text', async () => {
    const long = { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'x'.repeat(33 * 1024) }] }] }
    const blank = { type: 'section', fields: [md(' ')] }
    const [text, card] = [await newText(), await newCard()]
    for (const blocks of [[blank, long], [long, blank]]) {
      await post({ text: 'status', blocks })
      await update(text, { text: 'status', blocks })
      await update(card, { text: 'status', blocks })
    }
    expect(world.calls.map((c) => [c.op, c.text])).toEqual([['post', 'status'], ['edit', 'status'], ['post', 'status'], ['edit', 'status']])
    expect(cards.calls.map((c) => [c.op, c.blocks])).toEqual(Array.from({ length: 2 }, () => ['replace', [{ kind: 'section', text: { text: 'status' } }]]))
    world.calls.length = cards.calls.length = 0
    // Something structured is left, before the text, after it, or around it: the ceiling holds.
    const container = { type: 'container', title: plain('T'), child_blocks: [long] }
    for (const blocks of [[ALERT, long], [long, ALERT], [{ type: 'section', fields: [md('a')] }, long], [container]]) {
      expect(await refused('chat.postMessage', { text: 'status', blocks })).toBe('msg_blocks_too_long')
      expect(await refused('chat.update', { ts: card, text: 'status', blocks })).toBe('msg_blocks_too_long')
    }
    expect(writes()).toEqual([])
  })

  it('refusals, with nothing written and no sent value in the answer', async () => {
    const section = (n: number) => ({ type: 'section', text: md('x'.repeat(n)) })
    const container = (n: number) => ({ type: 'container', title: plain('T'), child_blocks: Array.from({ length: n }, () => HEADER) })
    const cases: [string, unknown[]][] = [
      ['invalid_blocks', [ALERT, { type: 'header', text: { type: 'segredo', text: 'x' } }]],
      ['invalid_blocks', [{ ...ALERT, text: plain(' ') }]],
      ['invalid_blocks', [ALERT, { type: 'header', text: plain('segredo '.repeat(20)) }]],
      ['invalid_blocks', [ALERT, section(3001)]],
      ['invalid_blocks', [{ type: 'section', fields: [md('x'.repeat(2001))] }]],
      ['invalid_blocks', [{ type: 'section', fields: Array.from({ length: 11 }, () => md('x')) }]],
      ['invalid_blocks', [container(11)]],
      ['invalid_blocks', [{ type: 'plan', title: 'P', tasks: ['a', 'a'].map((task_id) => ({ task_id, title: 'segredo', status: 'pending' })) }]],
      ['invalid_blocks', Array.from({ length: 51 }, () => ALERT)],
      ['msg_blocks_too_long', [ALERT, ...Array.from({ length: 12 }, () => section(3000))]],
      ['msg_blocks_too_long', [ALERT, { type: 'markdown', text: 'x'.repeat(40_000) }]],
      ['msg_blocks_too_long', [ALERT, ...Array.from({ length: 50 }, () => section(700))]],
    ]
    for (const [error, blocks] of cases) {
      const data = await refusalData(h.client(), 'chat.postMessage', { channel: GENERAL.id, blocks })
      expect(data).toEqual({ ok: false, error, response_metadata: {} })
    }
    expect(await refused('chat.postMessage', { blocks: [ALERT], thread_ts: '1.000000' })).toBe('thread_not_found')
    expect(await refused('chat.postMessage', { channel: 'CNOTHEREAAA', blocks: [ALERT] })).toBe('channel_not_found')
    expect(writes()).toEqual([])
    // At the limits: ten children, eleven fields with a blank one, a text of 3,000.
    await post({ blocks: [container(10), { type: 'section', fields: [...Array.from({ length: 10 }, () => md('x')), md(' ')] }, section(3000)] })
    expect(cards.calls).toHaveLength(1)
  })

  it('a long markdown becomes several sections; the children of a container count against its ten', async () => {
    const text = Array.from({ length: 4 }, () => 'x'.repeat(2000)).join('\n\n')
    await post({ blocks: [ALERT, { type: 'markdown', text }] })
    expect(cards.calls[0]?.blocks).toHaveLength(5)
    const child_blocks = [...Array.from({ length: 7 }, () => HEADER), { type: 'markdown', text }]
    expect(await refused('chat.postMessage', { blocks: [{ type: 'container', title: plain('T'), child_blocks }] })).toBe('invalid_blocks')
  })

  it('a mention name can push a section over its limit (measured on the converted card)', async () => {
    const blocks = [ALERT, { type: 'section', text: md(`${'x'.repeat(2990)} <@UALICEAAAAA>`) }]
    expect(await refused('chat.postMessage', { blocks })).toBe('invalid_blocks')
  })

  it('an id shape in the text, in a block, or only in the formatted text → invalid_arguments, nothing written; a deny word is content', async () => {
    for (const args of [{ text: ID, blocks: [ALERT] }, { blocks: [{ ...ALERT, text: plain(ID) }] }, { blocks: [ALERT, { type: 'markdown', text: `[aqui](https://ex.com/${ID})` }] }]) {
      expect(await refused('chat.postMessage', args)).toBe('invalid_arguments')
    }
    expect(writes()).toEqual([])
    const res = await post({ blocks: [{ type: 'task_card', task_id: 'verify', title: 'vou verificar a room', status: 'pending' }] })
    expect(res.message.blocks).toEqual([{ type: 'task_card', task_id: 'verify', title: 'vou verificar a room', status: 'pending' }])
  })

  it('a warning the edge would withhold is internal_error before the write, on a card, a request, a text and an update', async () => {
    const odd = { type: 'verify' }
    const [card, request, text] = [await newCard(), await newRequest(), await newText()]
    for (const blocks of [[ALERT, odd], [ALERT, actions('Sim'), odd], [HEADER, odd]]) expect(await refused('chat.postMessage', { blocks })).toBe('internal_error')
    for (const ts of [card, request, text]) expect(await refused('chat.update', { ts, blocks: [HEADER, ALERT, odd] })).toBe('internal_error')
    expect(await refused('chat.update', { ts: request, blocks: [ALERT, actions('Outro'), odd] })).toBe('internal_error')
    expect(writes()).toEqual([])
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'slack chat.postMessage', path: '$.response_metadata.warnings[0]', pattern: 'verify' })
  })

  it('without the cards facade the blocks are flattened, as before', async () => {
    const bare = await startSlack()
    try {
      const res = await call(bare.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [{ type: 'section', text: md('a'), fields: [md('b')] }, ALERT] })
      expect(bare.world.calls).toEqual([{ op: 'post', conversation: GENERAL.id, text: 'a\nb' }])
      expect(warningsOf(res)).toEqual(['blocks_unsupported:alert'])
      expect(res.message).not.toHaveProperty('blocks')
    } finally {
      await bare.close()
    }
  })
})

describe('chat.postMessage → a request with blocks', () => {
  it('buttons and a structured block: one request with the blocks and the fallback, no rich; the answer has no actions block', async () => {
    const res = await post({ text: 'Publicar *já*, <@UBOBAAAAAAA>?', thread_ts: ROOT, blocks: [HEADER, ALERT, actions('Sim', 'Nao')], metadata: { event_type: 'approval', event_payload: { approvers: [ALICE.id] } } })
    expect(writes()).toEqual([{
      op: 'request', conversation: GENERAL.id, text: 'Publicar já, @Bob?', blocks: [{ kind: 'header', text: 'Deploy 42' }, CARD_ALERT],
      options: YES_NO, mentions: [BOB.id], answerers: [ALICE.id], thread: ROOT,
    }])
    expect(res.message.blocks).toEqual([HEADER, ALERT])
  })

  it('actions alone, or with a plain section: the request of before, with no blocks', async () => {
    await post({ text: 'Publicar?', blocks: [actions('Sim', 'Nao')] })
    await post({ blocks: [{ type: 'section', text: md('Publicar *já*?') }, actions('Sim', 'Nao')] })
    expect(writes()).toEqual([
      { op: 'request', conversation: GENERAL.id, text: 'Publicar?', options: YES_NO },
      { op: 'request', conversation: GENERAL.id, text: 'Publicar já?', rich: expect.any(Array) as unknown, options: YES_NO },
    ])
  })

  it('refusals: a bad block, the ceiling, an id shape in a block; nothing written', async () => {
    const buttons = actions('Sim')
    expect(await refused('chat.postMessage', { blocks: [{ ...ALERT, level: 'x' }, buttons] })).toBe('invalid_blocks')
    expect(await refused('chat.postMessage', { blocks: [ALERT, { type: 'markdown', text: 'x'.repeat(40_000) }, buttons] })).toBe('msg_blocks_too_long')
    expect(await refused('chat.postMessage', { blocks: [{ ...ALERT, text: plain(ID) }, buttons] })).toBe('invalid_arguments')
    expect(await refused('chat.postMessage', { blocks: [ALERT, buttons], thread_ts: '1.000000' })).toBe('thread_not_found')
    expect(writes()).toEqual([])
  })
})

describe('chat.update of a card', () => {
  it('structured: the whole content is replaced; the answer comes at once with the new content over the message', async () => {
    const ts = await newCard({ thread_ts: ROOT, text: 'para <@UBOBAAAAAAA>' })
    const stored = world.messages.get(GENERAL.id)!.find((m) => m.id === ts)!
    stored.reactions = [{ emoji: '👍', count: 2, mine: true }]
    const res = await update(ts, { text: 'novo <@UBOBAAAAAAA>', blocks: [HEADER, { ...ALERT, level: 'success' }] })
    expect(writes()).toEqual([{ op: 'replace', conversation: GENERAL.id, ts, text: 'novo @Bob', blocks: [{ kind: 'header', text: 'Deploy 42' }, { ...CARD_ALERT, level: 'success' }] }])
    // Queued: the world still has the old content. An edit mentions no one.
    expect(stored.blocks).toHaveLength(1)
    expect(res).toMatchObject({
      channel: GENERAL.id, ts, text: 'novo @Bob',
      message: { ts, user: ME.id, thread_ts: ROOT, text: 'novo @Bob', blocks: [HEADER, { ...ALERT, level: 'success' }], reactions: [{ name: '+1', count: 2, users: [ME.id] }], edited: { user: ME.id } },
    })
    cards.settle()
    expect((await ok('conversations.replies', { ts: ROOT })).messages).toContainEqual(expect.objectContaining({ ts, text: 'novo @Bob', blocks: [HEADER, { ...ALERT, level: 'success' }] }))
  })

  it('text, plain blocks or markdown_text: the same content as sections; what was read back can be written', async () => {
    const ts = await newCard()
    const res = await update(ts, { text: 'só *texto*\n\noutro' })
    await update(ts, { blocks: [HEADER] })
    await update(ts, { markdown_text: 'a' })
    expect(cards.calls).toEqual([
      { op: 'replace', conversation: GENERAL.id, ts, text: 'só texto\n\noutro', blocks: [{ kind: 'section', text: { text: 'só texto\n\noutro', rich: expect.any(Array) as unknown } }] },
      { op: 'replace', conversation: GENERAL.id, ts, text: 'Deploy 42', blocks: [{ kind: 'section', text: { text: 'Deploy 42', rich: expect.any(Array) as unknown } }] },
      { op: 'replace', conversation: GENERAL.id, ts, text: 'a', blocks: [{ kind: 'section', text: { text: 'a' } }] },
    ])
    expect(res.message.blocks).toEqual([{ type: 'section', text: md('só *texto*\n\noutro') }])
    expect(world.calls).toEqual([])
  })

  it('a text of 5 KiB: whole in the sections, only the fallback is cut, with message_truncated', async () => {
    const ts = await newCard()
    const text = 'a'.repeat(5 * 1024)
    expect(warningsOf(await update(ts, { text }))).toEqual(['message_truncated'])
    const sent = cards.calls[0] as unknown as { text: string; blocks: { text: { text: string } }[] }
    expect(Buffer.byteLength(sent.text)).toBeLessThanOrEqual(4096)
    expect(sent.blocks.map((b) => b.text.text).join('')).toBe(text)
  })

  it('a code line that starts with more spaces than a section takes: no character is lost', async () => {
    const ts = await newCard()
    const line = `${' '.repeat(3500)}hello`
    await update(ts, { text: `\`\`\`\n${line}\n\`\`\`` })
    const { blocks } = cards.calls[0] as unknown as { blocks: { text: { text: string; rich: { t: string; text: string }[] } }[] }
    expect(blocks.flatMap((b) => b.text.rich).map((b) => b.t)).toEqual(['codeblock', 'codeblock'])
    expect(blocks.flatMap((b) => b.text.rich).map((b) => b.text).join('')).toBe(line)
  })

  // The codes of a written card, as they are read back from what is stored.
  const storedCodes = (written: Call | undefined): string[] => {
    const stored = storedBlocks(cardBlocksWire(written?.blocks as CardBlock[]))
    if (!('blocks' in stored)) throw new Error('not storable')
    return stored.blocks.flatMap((b) => (b.kind === 'section' ? (b.text?.rich ?? []) : [])).flatMap((b) => (b.t === 'codeblock' ? [b.text] : []))
  }
  it.each<[string, string]>([
    ['two at the end, the first inside the limit', `${'x'.repeat(2999)}\n\n`],
    ['one at the end, over the limit', `${'x'.repeat(3000)}\n`],
    ['many at the end', `${'x'.repeat(3500)}${'\n'.repeat(5)}`],
    ['at the start', `${'\n'.repeat(3)}${'x'.repeat(3500)}`],
    ['in the middle, the cut right on a break', `${'x'.repeat(2999)}\n${'y'.repeat(10)}`],
    ['in the middle, a break as the first character over the limit', `${'x'.repeat(3000)}\n${'y'.repeat(10)}`],
    ['in the middle, blank lines around the cut', `${'x'.repeat(2998)}\n\n\n\n${'y'.repeat(10)}`],
    ['more breaks than a section takes', `x${'\n'.repeat(3100)}y\n`],
    ['lines', Array.from({ length: 900 }, (_, i) => `linha ${i}`).join('\n')],
  ])('a long code keeps its line breaks: %s', async (_what, text) => {
    const ts = await newCard()
    const blocks = [ALERT, { type: 'rich_text', elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text }] }] }]
    await post({ blocks })
    await update(ts, { blocks })
    expect(cards.calls.map((c) => c.op)).toEqual(['create', 'replace'])
    for (const written of cards.calls) {
      const codes = storedCodes(written)
      expect(codes.length).toBeGreaterThan(1)
      expect(codes.join('')).toBe(text)
    }
  })

  it('refusals before any effect: actions, a bad block, the ceiling, no content, an id shape', async () => {
    const ts = await newCard()
    expect(await refused('chat.update', { ts, blocks: [ALERT, actions('Sim')] })).toBe('invalid_blocks')
    expect(await refused('chat.update', { ts, text: 'x', blocks: [actions('Sim')] })).toBe('invalid_blocks')
    expect(await refused('chat.update', { ts, blocks: [{ ...ALERT, level: 'x' }] })).toBe('invalid_blocks')
    expect(await refused('chat.update', { ts, blocks: [ALERT, { type: 'markdown', text: 'x'.repeat(40_000) }] })).toBe('msg_blocks_too_long')
    expect(await refused('chat.update', { ts, text: 'x'.repeat(33 * 1024) })).toBe('msg_too_long')
    expect(await refused('chat.update', { ts })).toBe('no_text')
    expect(await refused('chat.update', { ts, text: ID })).toBe('invalid_arguments')
    expect(await refused('chat.update', { ts, blocks: [{ ...ALERT, text: plain(ID) }] })).toBe('invalid_arguments')
    expect(writes()).toEqual([])
  })

  it('a card whose blocks cannot be read is still a card; a reaction the edge would withhold does not stop the update', async () => {
    const ts = await newCard()
    const stored = world.messages.get(GENERAL.id)!.find((m) => m.id === ts)!
    delete stored.blocks
    stored.reactions = [{ emoji: ID, count: 1, mine: false }]
    const res = await update(ts, { blocks: [ALERT] })
    expect(writes().map((c) => c.op)).toEqual(['replace'])
    expect(res.message).not.toHaveProperty('reactions')
  })

  it('without the approval facade, a call with actions is the edit of before, which a card refuses; one without them replaces it', async () => {
    const bare = await startSlack({ world, cards })
    try {
      const ts = await newCard()
      // The core's text edit refuses a card.
      const edit = world.write.edit.bind(world.write)
      const edits: string[] = []
      world.write.edit = (conversation, id, text, rich) => {
        edits.push(id)
        return cards.ids.has(id) ? Promise.reject(new WriteError('not_editable')) : edit(conversation, id, text, rich)
      }
      const args = { channel: GENERAL.id, ts, text: 'novo' }
      for (const blocks of [[ALERT, actions('Sim')], [actions('Sim')]]) expect(await refusal(bare.client(), 'chat.update', { ...args, blocks })).toBe('cant_update_message')
      expect(edits).toEqual([ts, ts])
      expect(writes()).toEqual([])
      await call(bare.client(), 'chat.update', { ...args, blocks: [ALERT] })
      expect(writes().map((c) => c.op)).toEqual(['replace'])
    } finally {
      await bare.close()
    }
  })

  it('a read of the target that fails for another reason is not taken for a text message', async () => {
    const ts = await newCard()
    cards.get = () => Promise.reject(new WriteError('unavailable'))
    expect(await refused('chat.update', { ts, text: 'x' })).toBe('service_unavailable')
    expect(writes()).toEqual([])
  })
})

describe('chat.update of a request', () => {
  const entry = (ts: string) => approvals.state(GENERAL.id, ts).then((s) => s.approval.state)

  it('the same buttons: edited in place with the call’s blocks, or with none', async () => {
    const ts = await newRequest()
    const res = await update(ts, { text: 'Agora?', blocks: [{ ...ALERT, level: 'info' }, actions('Sim', 'Nao')] })
    expect(res.message).toMatchObject({ ts, text: 'Agora?', blocks: [{ ...ALERT, level: 'info' }] })
    const plainAgain = await update(ts, { text: 'Agora *sim*?', blocks: [actions('Sim', 'Nao')] })
    expect(plainAgain.message).toMatchObject({ text: 'Agora *sim*?' })
    expect(plainAgain.message).not.toHaveProperty('blocks')
    expect(approvals.calls).toEqual([
      { op: 'edit', conversation: GENERAL.id, ts, text: 'Agora?', blocks: [{ ...CARD_ALERT, level: 'info' }] },
      { op: 'edit', conversation: GENERAL.id, ts, text: 'Agora sim?', rich: expect.any(Array) as unknown, blocks: null },
    ])
    expect(await entry(ts)).toBe('open')
  })

  it('other buttons: checked whole, then closed, then posted with the blocks, in that order and in its thread', async () => {
    const ts = await newRequest({ thread_ts: ROOT })
    const log = ordered()
    const res = await update(ts, { text: 'E agora?', blocks: [HEADER, ALERT, actions('Outro')] })
    expect(log.map((c) => c.op)).toEqual(['prepare', 'close', 'request'])
    expect(log[2]).toMatchObject({ text: 'E agora?', thread: ROOT, blocks: [{ kind: 'header' }, CARD_ALERT], options: [{ id: 'outro', label: 'Outro' }] })
    expect(res.ts).toBe(ts)
    expect(res.message).toMatchObject({ blocks: [HEADER, ALERT], thread_ts: ROOT })
    expect(res.message.ts).not.toBe(ts)
  })

  it('a refusal of the new request closes nothing: its people, its mentions, its thread gone', async () => {
    const ts = await newRequest({ thread_ts: ROOT })
    approvals.refused.add(BOB.id)
    const blocks = [ALERT, actions('Outro')]
    expect(await refused('chat.update', { ts, blocks, metadata: { event_type: 'approval', event_payload: { approvers: [BOB.id] } } })).toBe('invalid_arguments')
    world.messages.set(GENERAL.id, world.messages.get(GENERAL.id)!.filter((m) => m.id !== ROOT))
    expect(await refused('chat.update', { ts, blocks })).toBe('thread_not_found')
    expect(writes()).toEqual([])
    expect(await entry(ts)).toBe('open')
  })

  it('no buttons: ONE edit with the blocks or with none, then the close', async () => {
    const [a, b] = [await newRequest(), await newRequest()]
    approvals.calls.length = 0
    const res = await update(a, { text: 'Feito', blocks: [ALERT] })
    await update(b, { text: 'Feito *já*' })
    expect(writes()).toEqual([
      { op: 'edit', conversation: GENERAL.id, ts: a, text: 'Feito', blocks: [CARD_ALERT] },
      { op: 'close', conversation: GENERAL.id, ts: a },
      { op: 'edit', conversation: GENERAL.id, ts: b, text: 'Feito já', rich: expect.any(Array) as unknown, blocks: null },
      { op: 'close', conversation: GENERAL.id, ts: b },
    ])
    expect(res.message.blocks).toEqual([ALERT])
  })

  it('an answered request: one edit, no close', async () => {
    const ts = await newRequest()
    approvals.answer(GENERAL.id, ts, 'sim', ALICE.id, 1_732_000_000_000)
    await update(ts, { blocks: [ALERT] })
    expect(approvals.calls.map((c) => c.op)).toEqual(['edit'])
  })

  it('a request whose read fails is never edited as a text: the read’s error, nothing written', async () => {
    const [request, text] = [await newRequest(), await newText()]
    world.read.message = () => Promise.reject(new WriteError('unavailable'))
    for (const ts of [request, text]) {
      for (const extra of [{}, { blocks: [ALERT] }]) expect(await refused('chat.update', { ts, text: 'x', ...extra })).toBe('service_unavailable')
    }
    expect(writes()).toEqual([])
    expect(await entry(request)).toBe('open')
  })

  it('refusals before any effect; an id shape only in the formatted text is seen too', async () => {
    const ts = await newRequest()
    for (const buttons of [[], [actions('Sim', 'Nao')], [actions('Outro')]]) {
      expect(await refused('chat.update', { ts, blocks: [{ ...ALERT, level: 'x' }, ...buttons] })).toBe('invalid_blocks')
      expect(await refused('chat.update', { ts, blocks: [{ ...ALERT, text: plain(ID) }, ...buttons] })).toBe('invalid_arguments')
      expect(await refused('chat.update', { ts, text: `<https://ex.com/${ID}|aqui>`, blocks: buttons })).toBe('invalid_arguments')
    }
    expect(writes()).toEqual([])
  })
})

describe('chat.update of any other message', () => {
  it('an own text message never becomes a card: the text path, with card_on_text_message, valid or not', async () => {
    const ts = await newText()
    const res = await update(ts, { text: 'a *b*', blocks: [ALERT] })
    expect(warningsOf(res)).toEqual(['card_on_text_message'])
    expect(res.message).not.toHaveProperty('blocks')
    expect(warningsOf(await update(ts, { text: 'c', blocks: [{ type: 'alert', level: 'x' }] }))).toEqual(['card_on_text_message'])
    expect(warningsOf(await update(ts, { blocks: [{ type: 'section', text: md('d'), fields: [md('e')] }, ALERT] }))).toEqual(['blocks_unsupported:alert', 'card_on_text_message'])
    expect(writes().map((c) => [c.op, c.text])).toEqual([['edit', 'a b'], ['edit', 'c'], ['edit', 'd\ne']])
    expect(await refused('chat.update', { ts, blocks: [ALERT] })).toBe('no_text')
    expect(await refused('chat.update', { ts, text: 'x', blocks: [ALERT, actions('Sim')] })).toBe('invalid_blocks')
    expect(await refused('chat.update', { ts, text: ID, blocks: [ALERT] })).toBe('invalid_arguments')
    expect(writes()).toHaveLength(3)
  })

  it('a text update of a text message is the edit of before, with no warning', async () => {
    const ts = await newText()
    expect(warningsOf(await update(ts, { text: 'novo' }))).toBeUndefined()
    expect(writes()).toEqual([{ op: 'edit', conversation: GENERAL.id, ts, text: 'novo' }])
  })

  it('someone else’s, and one that is gone: the errors of before', async () => {
    for (const extra of [{}, { blocks: [ALERT] }]) {
      expect(await refused('chat.update', { ts: ROOT, text: 'x', ...extra })).toBe('cant_update_message')
      expect(await refused('chat.update', { ts: '1730009999.000999', text: 'x', ...extra })).toBe('message_not_found')
    }
    expect(writes()).toEqual([])
  })
})

describe('the text of a message with blocks', () => {
  // Two people of one name.
  const ANA = { id: 'UANAAAAAAAA', name: 'Ana', kind: 'member' as const }
  const OTHER_ANA = { id: 'UANBAAAAAAA', name: 'Ana', kind: 'member' as const }
  beforeEach(() => {
    const person = world.read.person.bind(world.read)
    world.read.person = (id) => [ANA, OTHER_ANA].find((a) => a.id === id) ?? person(id)
  })
  const textOf = async (over: Partial<Parameters<typeof message>[0]>): Promise<unknown> => {
    const id = '1735000000.000100'
    world.messages.set(GENERAL.id, [message({ id, author: ME.id, ...over })])
    const { messages } = (await ok('conversations.history', {})) as unknown as { messages: { text: string }[] }
    return messages[0]?.text
  }
  const blocks = [{ type: 'header' as const, text: 'x' }]
  const approval = { options: [{ id: 'a', label: 'A' }], state: 'open' as const }

  it('every person mentioned comes first, in order, and the names in the text stay plain', async () => {
    // "@Ana" in the text is plain; the Ana mentioned is another one, only in a block.
    expect(await textOf({ text: 'fale com @Ana', mentions: [OTHER_ANA.id], blocks })).toBe(`<@${OTHER_ANA.id}> fale com @Ana`)
    expect(await textOf({ text: '@Bob & cia', mentions: [BOB.id, ALICE.id], blocks })).toBe('<@UBOBAAAAAAA> <@UALICEAAAAA> @Bob &amp; cia')
    expect(await textOf({ text: '', mentions: [BOB.id], blocks })).toBe('<@UBOBAAAAAAA>')
    expect(await textOf({ text: '@Bob', blocks })).toBe('@Bob')
  })

  it('the same for a request with blocks, the people who may answer included, and for blocks that cannot be read', async () => {
    expect(await textOf({ text: '@Ana?', mentions: [ANA.id, OTHER_ANA.id], blocks, approval })).toBe(`<@${ANA.id}> <@${OTHER_ANA.id}> @Ana?`)
    expect(await textOf({ text: '@Bob', mentions: [BOB.id], ...({ blocksUnread: true } as object) })).toBe('<@UBOBAAAAAAA> @Bob')
  })

  it('a text message and a request without blocks: the token in the place of the name, as before', async () => {
    expect(await textOf({ text: 'oi @Bob', mentions: [BOB.id, ALICE.id] })).toBe('<@UALICEAAAAA> oi <@UBOBAAAAAAA>')
    expect(await textOf({ text: 'oi @Bob', mentions: [BOB.id], approval })).toBe('oi <@UBOBAAAAAAA>')
  })
})

describe('reads', () => {
  it('history and replies give the blocks back; posted again they make the same card, except with no structured block', async () => {
    const sent = [HEADER, { type: 'section', text: md('a *b*'), fields: [md('c')] }]
    const root = await newCard({ blocks: sent, text: 'x' })
    const { messages } = (await ok('conversations.history', { limit: 1 })) as unknown as { messages: { blocks: unknown[] }[] }
    expect(messages[0]?.blocks).toEqual(sent)
    expect(((await ok('conversations.replies', { ts: root })) as unknown as { messages: { blocks: unknown[] }[] }).messages[0]?.blocks).toEqual(sent)
    const first = world.messages.get(GENERAL.id)!.find((m) => m.id === root)!.blocks
    const again = await post({ blocks: messages[0]?.blocks, text: 'x' })
    expect(world.messages.get(GENERAL.id)!.find((m) => m.id === again.ts)!.blocks).toEqual(first)
    // A card left with a header, or a plain section, comes back as such: posted, it is a text.
    for (const block of [{ type: 'header' as const, text: 'x' }, { type: 'section' as const, text: { text: 'x' } }]) {
      world.messages.get(GENERAL.id)!.find((m) => m.id === root)!.blocks = [block]
      const read = ((await ok('conversations.replies', { ts: root })) as unknown as { messages: { blocks: unknown[] }[] }).messages[0]?.blocks
      cards.calls.length = 0
      await post({ blocks: read })
      expect(cards.calls).toEqual([])
      await update(root, { blocks: read })
      expect(cards.calls.map((c) => c.op)).toEqual(['replace'])
    }
  })

  it('a message withheld for its blocks has none', async () => {
    world.messages.set(GENERAL.id, [message({ id: '1735000000.000100', text: 'ok', blocks: [{ type: 'header', text: ID }] })])
    expect((await ok('conversations.history', {})).messages).toEqual([{ type: 'message', user: ALICE.id, text: '', ts: '1735000000.000100' }])
  })
})

describe('the response_url of a click', () => {
  it('takes blocks as chat.update does; over the ceiling → 400 msg_blocks_too_long', async () => {
    const { open } = await import('../support/slack-socket')
    const s = await open(h)
    try {
      await s.next((f) => f.type === 'hello')
      const ts = await newRequest()
      approvals.answer(GENERAL.id, ts, 'sim', ALICE.id, 1_732_000_500_123)
      world.emit({ type: 'approval.answered', conversation: GENERAL.id, id: ts, option: 'sim', by: ALICE.id, at: 1_732_000_500_123 })
      const f = await s.next((x) => x.type === 'interactive')
      s.send({ envelope_id: f.envelope_id })
      const payload = f.payload as { response_url: string; message: { blocks?: unknown } }
      // The click carries the blocks, and no actions block among them.
      expect(payload.message.blocks).toEqual([ALERT])
      const respond = async (blocks: unknown[]) => {
        const res = await fetch(payload.response_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ replace_original: true, blocks }) })
        return { status: res.status, body: await res.json() }
      }
      expect(await respond([ALERT, { type: 'markdown', text: 'x'.repeat(40_000) }])).toEqual({ status: 400, body: { ok: false, error: 'msg_blocks_too_long' } })
      expect(await respond([HEADER, ALERT])).toEqual({ status: 200, body: { ok: true } })
      expect(approvals.calls).toMatchObject([{ op: 'edit', ts, blocks: [{ kind: 'header' }, CARD_ALERT] }])
    } finally {
      s.ws.terminate()
    }
  })
})

it('a JSON body is read as the form is', async () => {
  const res = await fetch(`${h.url}/slack/api/chat.postMessage`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel: GENERAL.id, blocks: [ALERT] }) })
  expect(await res.json()).toMatchObject({ ok: true, message: { blocks: [ALERT] } })
})
