import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { ApiMessage } from '../../src/api/contract'
import { scanSlack } from '../../src/api/slack/edge'
import { ALICE, BOB, GENERAL, call, createWorld, idLeaks, refusal, refusalData, startSlack, type SlackHarness, type World } from '../support/slack-world'
import { fakeApprovals, type FakeApprovals } from '../support/slack-approvals'
import { fakeStructured, type FakeStructured } from '../support/slack-structured'

// The blocks of a structured call through the method, not through the converter: what each kind of block becomes,
// what a malformed one answers, and an id shape in each field on the post, the update and the read.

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

const plain = (text: unknown) => ({ type: 'plain_text', text })
const md = (text: unknown) => ({ type: 'mrkdwn', text })
const inline = (...elements: unknown[]) => ({ type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] })
const richText = (...elements: unknown[]) => ({ type: 'rich_text', elements })
const span = (text: string, style?: Record<string, boolean>) => ({ type: 'text', text, ...(style !== undefined && { style }) })
const listOf = (indent: number, style: string, item: string) => ({ type: 'rich_text_list', style, indent, elements: [{ type: 'rich_text_section', elements: [span(item)] }] })
const ALERT = { type: 'alert', text: plain('Atenção'), level: 'warning' }
const CARD_ALERT = { kind: 'alert', text: 'Atenção', level: 'warning' }
const HEADER = { type: 'header', text: plain('h') }
const TASK = { type: 'task_card', task_id: 'a', title: 'A', status: 'pending' }
const CONTAINER = { type: 'container', title: plain('T'), child_blocks: [HEADER] }
const ACTIONS = { type: 'actions', elements: [{ type: 'button', text: plain('Sim'), action_id: 'sim' }] }

const p = (...children: unknown[]) => ({ t: 'p', children })
const t = (text: string) => ({ t: 'text', text })
const strong = (text: string) => ({ t: 'strong', children: [t(text)] })

const post = (blocks: unknown[], args: Record<string, unknown> = {}) => call(h.client(), 'chat.postMessage', { channel: GENERAL.id, blocks, ...args })
const writes = () => [...world.calls, ...cards.calls, ...approvals.calls]

describe('chat.postMessage: what each block becomes', () => {
  const unsupported = (...types: string[]) => types.map((type) => `blocks_unsupported:${type}`)
  it.each<[string, unknown[], unknown[], string[]?]>([
    ['header: plain, with its level', [{ type: 'header', text: md('*Deploy* de <@UALICEAAAAA>'), level: 2, block_id: 'x' }], [{ kind: 'header', text: 'Deploy de @Alice Souza', level: 2 }]],
    ['section: text and fields with their format; the accessory warns', [{ type: 'section', text: md('*a*'), fields: [md('*b*'), plain('*c*'), plain(' ')], accessory: { type: 'button' }, expand: true }],
      [{ kind: 'section', text: { text: 'a', rich: [p(strong('a'))] }, fields: [{ text: 'b', rich: [p(strong('b'))] }, { text: '*c*' }] }], unsupported('button')],
    ['context: a text with its format, an image by its alt text', [{ type: 'context', elements: [md('*a*'), { type: 'image', image_url: 'https://ex.com/a.png', alt_text: 'foto' }, plain('')] }],
      [{ kind: 'context', items: [{ kind: 'text', text: 'a', rich: [p(strong('a'))] }, { kind: 'image', alt: 'foto' }] }]],
    ['rich_text: a section', [inline(span('a', { bold: true }))], [{ kind: 'section', text: { text: 'a', rich: [p(strong('a'))] } }]],
    ['rich_text: people, conversations, emoji, broadcasts', [inline({ type: 'user', user_id: BOB.id }, span(' '), { type: 'channel', channel_id: GENERAL.id }, span(' '), { type: 'emoji', name: 'tada' }, span(' '), { type: 'broadcast', range: 'here' })],
      [{ kind: 'section', text: { text: '@Bob #geral 🎉 @here' } }]],
    ['markdown: a section', [{ type: 'markdown', text: '**a**' }], [{ kind: 'section', text: { text: 'a', rich: [p(strong('a'))] } }]],
    ['alert: plain, level default', [{ type: 'alert', text: md('*a*') }], [{ kind: 'alert', text: 'a', level: 'default' }]],
    ['container: title and subtitle plain, its flags, the children it takes', [{
      type: 'container', title: plain('T'), rich_text_title: inline(span('Outro', { bold: true })), subtitle: md('*s*'), is_collapsible: true, default_collapsed: true, icon: {}, width: 'full', has_header_divider: true,
      child_blocks: [HEADER, { type: 'section', text: md('s') }, { type: 'context', elements: [plain('c')] }, inline(span('r')), { type: 'markdown', text: 'm' }, { type: 'divider' }, ALERT, CONTAINER, TASK, { type: 'plan' }, { type: 'image' }],
    }], [{
      kind: 'container', title: 'Outro', subtitle: 's', collapsible: true, collapsed: true,
      blocks: [{ kind: 'header', text: 'h' }, { kind: 'section', text: { text: 's' } }, { kind: 'context', items: [{ kind: 'text', text: 'c' }] }, { kind: 'section', text: { text: 'r' } }, { kind: 'section', text: { text: 'm' } }],
    }], unsupported('icon', 'alert', 'container', 'task_card', 'plan', 'image')],
    ['container: the title when there is no rich_text_title, no blank subtitle, open by default', [{ ...CONTAINER, title: md('*T*'), subtitle: plain(' ') }], [{ kind: 'container', title: 'T', collapsible: false, collapsed: false, blocks: [{ kind: 'header', text: 'h' }] }]],
    ['container with no child left: nothing', [{ ...CONTAINER, child_blocks: [{ type: 'image' }] }], [], unsupported('image', 'container')],
    ['task_card: details and output with their format, lists with their levels', [{ ...TASK, status: 'in_progress', details: richText(listOf(0, 'bullet', 'a'), listOf(1, 'ordered', 'b')), output: inline(span('o', { bold: true })), sources: [], icon: 'x', hide_title: true }],
      [{ kind: 'task', task: { id: 'a', title: 'A', status: 'running', details: { text: expect.any(String) as unknown, rich: [{ t: 'ul', items: [[p(t('a')), { t: 'ol', items: [[p(t('b'))]] }]] }] }, output: { text: 'o', rich: [p(strong('o'))] } } }], unsupported('sources', 'icon', 'hide_title')],
    ['plan: its tasks, every status, each warning once', [{ type: 'plan', title: 'P', tasks: [{ task_id: '1', title: 'B', status: 'pending', icon: 'x' }, { task_id: '2', title: 'C', status: 'complete', icon: 'x' }, { task_id: '3', title: 'D', status: 'error', hide_title: false }] }],
      [{ kind: 'plan', title: 'P', tasks: [{ id: '1', title: 'B', status: 'pending' }, { id: '2', title: 'C', status: 'done' }, { id: '3', title: 'D', status: 'error' }] }], unsupported('icon')],
    ['divider: nothing, silently', [{ type: 'divider' }], []],
    ['any other type: nothing, one warning each', [{ type: 'image', alt_text: 'a' }, { type: 'image' }, { type: 'video' }, {}], [], unsupported('image', 'video', 'unknown')],
    ['empty pieces: nothing', [{ type: 'section', text: md(' ') }, { type: 'section' }, { type: 'context', elements: [plain(''), { type: 'image', alt_text: ' ' }] }, richText(), { type: 'markdown', text: '' }], []],
  ])('%s', async (_what, blocks, expected, warnings = []) => {
    const res = await post([...blocks, ALERT])
    expect(idLeaks(res)).toEqual([])
    expect(writes()).toMatchObject([{ op: 'create', conversation: GENERAL.id }])
    expect(cards.calls[0]?.blocks).toEqual([...expected, CARD_ALERT])
    expect((res.response_metadata as { warnings?: string[] } | undefined)?.warnings ?? []).toEqual(warnings)
  })
})

describe('chat.postMessage: a malformed block is invalid_blocks, with nothing written and no sent value in the answer', () => {
  const SENT = 'segredo'
  it.each<[string, unknown]>([
    ['a block that is not an object', SENT],
    ['a header with no text', { type: 'header' }],
    ['a text object of another type', { type: 'header', text: { type: SENT, text: 'x' } }],
    ['a text that is not a string', { type: 'section', text: md(7) }],
    ['a header level outside 1–4', { ...HEADER, level: 5 }],
    ['fields that are not a list', { type: 'section', fields: SENT }],
    ['a field that is not an object', { type: 'section', fields: [SENT] }],
    ['a field whose text is not a string', { type: 'section', fields: [md({ a: SENT })] }],
    ['context elements that are not a list', { type: 'context', elements: SENT }],
    ['a context element that is not an object', { type: 'context', elements: [SENT] }],
    ['a context image with no alt text', { type: 'context', elements: [{ type: 'image' }] }],
    ['a markdown text that is not a string', { type: 'markdown', text: 1 }],
    ['a rich_text with no elements', { type: 'rich_text' }],
    ['a rich_text element of another type', richText({ type: SENT, elements: [] })],
    ['a list with another style', richText({ type: 'rich_text_list', style: SENT, elements: [] })],
    ['a list with a negative indent', richText({ type: 'rich_text_list', style: 'bullet', indent: -1, elements: [] })],
    ['a list item that is not a section', richText({ type: 'rich_text_list', style: 'bullet', elements: [span(SENT)] })],
    ['an alert with no text', { type: 'alert' }],
    ['an alert level outside the list', { ...ALERT, level: SENT }],
    ['a container with no title', { ...CONTAINER, title: undefined }],
    ['a rich_text_title that is not rich_text', { ...CONTAINER, rich_text_title: plain(SENT) }],
    ['a subtitle that is a string', { ...CONTAINER, subtitle: SENT }],
    ['a container with no children list', { ...CONTAINER, child_blocks: undefined }],
    ['a child that is not an object', { ...CONTAINER, child_blocks: [SENT] }],
    ['a malformed child', { ...CONTAINER, child_blocks: [{ type: 'section', text: md(7) }] }],
    ['is_collapsible that is not a boolean', { ...CONTAINER, is_collapsible: 'true' }],
    ['default_collapsed that is not a boolean', { ...CONTAINER, default_collapsed: 1 }],
    ['a task with no id', { ...TASK, task_id: undefined }],
    ['a task with no status', { ...TASK, status: undefined }],
    ['a status outside the list', { ...TASK, status: SENT }],
    ['a task title that is not a string', { ...TASK, title: plain(SENT) }],
    ['details that are not rich_text', { ...TASK, details: md(SENT) }],
    ['output that is a string', { ...TASK, output: SENT }],
    ['hide_title that is not a boolean', { ...TASK, hide_title: 1 }],
    ['a plan with no tasks', { type: 'plan', title: 'P' }],
    ['a plan title that is not a string', { type: 'plan', title: plain(SENT), tasks: [] }],
    ['a plan task that is not an object', { type: 'plan', title: 'P', tasks: [SENT] }],
  ])('%s', async (_what, block) => {
    expect(await refusalData(h.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [ALERT, block] })).toEqual({ ok: false, error: 'invalid_blocks', response_metadata: {} })
    expect(writes()).toEqual([])
  })

  it.each<[string, unknown]>([
    ['an element that is not an object', SENT],
    ['an element with no type', { text: SENT }],
    ['a text that is not a string', { type: 'text', text: 1 }],
    ['a style that is not an object', { type: 'text', text: 'x', style: SENT }],
    ['a mark that is not a boolean', { type: 'text', text: 'x', style: { bold: SENT } }],
    ['a link with no url', { type: 'link', text: SENT }],
    ['a link text that is not a string', { type: 'link', url: 'https://ex.com', text: 1 }],
    ['a user id that is a number', { type: 'user', user_id: 7 }],
    ['a user with no id', { type: 'user' }],
    ['a user with an empty id', { type: 'user', user_id: '' }],
    ['a channel id that is a number', { type: 'channel', channel_id: 7 }],
    ['an emoji name that is a number', { type: 'emoji', name: 7 }],
    ['a skin tone that is a string', { type: 'emoji', name: 'wave', skin_tone: SENT }],
    ['a range outside the list', { type: 'broadcast', range: SENT }],
  ])('a rich_text with %s: as a block, a title, a child, details and output', async (_what, element) => {
    for (const block of [inline(element), { ...CONTAINER, rich_text_title: inline(element) }, { ...CONTAINER, child_blocks: [inline(element)] }, { ...TASK, details: inline(element) }, { ...TASK, output: inline(element) }]) {
      expect(await refusalData(h.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [ALERT, block] })).toEqual({ ok: false, error: 'invalid_blocks', response_metadata: {} })
    }
    expect(writes()).toEqual([])
  })
})

describe('an id shape in each field of a block', () => {
  const ID = '@u-abcdefghijkl:chat.example.com'
  // Stands for the id in what is stored, so that the read has it where the post would refuse it.
  const MARK = 'MARCADOR'
  const child = (block: unknown) => ({ ...CONTAINER, child_blocks: [block] })
  const plan = (task: Record<string, unknown>) => ({ type: 'plan', title: 'P', tasks: [{ task_id: '1', title: 'B', status: 'pending', ...task }] })
  const FIELDS: [string, (s: string) => unknown][] = [
    ['header', (s) => ({ type: 'header', text: plain(s) })],
    ['section text', (s) => ({ type: 'section', text: md(s) })],
    ['section field', (s) => ({ type: 'section', fields: [md('a'), md(s)] })],
    ['section link', (s) => ({ type: 'section', text: md(`<https://ex.com/${s}|aqui>`) })],
    ['context text', (s) => ({ type: 'context', elements: [md(s)] })],
    ['context alt text', (s) => ({ type: 'context', elements: [{ type: 'image', alt_text: s }] })],
    ['rich_text', (s) => inline(span(s))],
    ['markdown', (s) => ({ type: 'markdown', text: s })],
    ['alert', (s) => ({ type: 'alert', text: plain(s) })],
    ['container title', (s) => ({ ...CONTAINER, title: plain(s) })],
    ['container rich_text_title', (s) => ({ ...CONTAINER, rich_text_title: inline(span(s)) })],
    ['container subtitle', (s) => ({ ...CONTAINER, subtitle: plain(s) })],
    ['child header', (s) => child({ type: 'header', text: plain(s) })],
    ['child section text', (s) => child({ type: 'section', text: md(s) })],
    ['child section field', (s) => child({ type: 'section', fields: [md(s)] })],
    ['child context text', (s) => child({ type: 'context', elements: [md(s)] })],
    ['child context alt text', (s) => child({ type: 'context', elements: [{ type: 'image', alt_text: s }] })],
    ['task title', (s) => ({ ...TASK, title: s })],
    ['task id', (s) => ({ ...TASK, task_id: s })],
    ['task details', (s) => ({ ...TASK, details: inline(span(s)) })],
    ['task details link', (s) => ({ ...TASK, details: inline({ type: 'link', url: `https://ex.com/${s}`, text: 'aqui' }) })],
    ['task output', (s) => ({ ...TASK, output: inline(span(s)) })],
    ['plan title', (s) => ({ type: 'plan', title: s, tasks: [] })],
    ['plan task title', (s) => plan({ title: s })],
    ['plan task id', (s) => plan({ task_id: s })],
    ['plan task details', (s) => plan({ details: inline(span(s)) })],
    ['plan task output', (s) => plan({ output: inline(span(s)) })],
  ]

  // A text beside the blocks, so that the finding is the block's and not the generated fallback's.
  it.each(FIELDS)('%s: refused on the post and on the update, withheld on the read', async (_what, field) => {
    const [card, request] = [await post([ALERT], { text: 'x' }), await post([ALERT, ACTIONS], { text: 'x' })]
    for (const c of [world.calls, cards.calls, approvals.calls]) c.length = 0
    const blocks = [ALERT, field(ID)]
    const refused = (method: string, args: Record<string, unknown>) => refusal(h.client(), method, { channel: GENERAL.id, text: 'x', ...args })
    expect(await refused('chat.postMessage', { blocks })).toBe('invalid_arguments')
    expect(await refused('chat.postMessage', { blocks: [...blocks, ACTIONS] })).toBe('invalid_arguments')
    expect(await refused('chat.update', { ts: card.ts, blocks })).toBe('invalid_arguments')
    expect(await refused('chat.update', { ts: request.ts, blocks })).toBe('invalid_arguments')
    expect(await refused('chat.update', { ts: request.ts, blocks: [...blocks, ACTIONS] })).toBe('invalid_arguments')
    expect(writes()).toEqual([])

    const { ts } = await post([ALERT, field(MARK)], { text: 'x' })
    const newest = async () => ((await call(h.client(), 'conversations.history', { channel: GENERAL.id, limit: 1 })).messages as Record<string, unknown>[])[0]
    const shown = await newest()
    expect(JSON.stringify(shown?.blocks)).toContain(MARK)
    // The layer's own scan of the Slack shape sees it too.
    const inSlack = { ...shown, blocks: JSON.parse(JSON.stringify(shown?.blocks).replaceAll(MARK, ID)) as unknown }
    expect(scanSlack({ ok: true, messages: [shown] })).toEqual([])
    expect(scanSlack({ ok: true, messages: [inSlack] }).map((l) => l.path)).toEqual([expect.stringContaining('$.messages[0].blocks')])
    const stored = world.messages.get(GENERAL.id)?.find((m) => m.id === ts) as ApiMessage
    stored.blocks = JSON.parse(JSON.stringify(stored.blocks).replaceAll(MARK, ID)) as ApiMessage['blocks']
    const withheld = await newest()
    expect(withheld).toMatchObject({ ts, text: '' })
    expect(withheld).not.toHaveProperty('blocks')
  })
})

describe('a call when a facade is absent follows the text path', () => {
  const bare = async (opts: Parameters<typeof startSlack>[0], run: (client: SlackHarness) => Promise<void>) => {
    const other = await startSlack({ world, ...opts })
    try {
      await run(other)
    } finally {
      await other.close()
    }
  }

  it('approvals and no cards: buttons with an alert make a request without blocks, and an update keeps to the text edit', async () => {
    await bare({ approvals }, async (s) => {
      const res = await call(s.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'Publicar?', blocks: [ALERT, ACTIONS] })
      expect(writes()).toEqual([{ op: 'request', conversation: GENERAL.id, text: 'Publicar?', options: [{ id: 'sim', label: 'Sim' }] }])
      expect(res.message).not.toHaveProperty('blocks')
      expect(await refusal(s.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [ALERT, ACTIONS] })).toBe('no_text')
      approvals.calls.length = 0
      await call(s.client(), 'chat.update', { channel: GENERAL.id, ts: res.ts, text: 'Agora?', blocks: [ALERT, ACTIONS] })
      expect(writes()).toEqual([{ op: 'edit', conversation: GENERAL.id, ts: res.ts, text: 'Agora?' }])
      expect(world.calls).toHaveLength(1)
    })
  })

  it('cards and no approvals: a call with an actions block is a text, one without is a card', async () => {
    await bare({ cards }, async (s) => {
      const res = await call(s.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [{ type: 'section', text: md('a'), fields: [md('b')] }, ALERT, ACTIONS] })
      expect(writes()).toEqual([{ op: 'post', conversation: GENERAL.id, text: 'a\nb' }])
      expect(res.response_metadata).toMatchObject({ warnings: ['blocks_unsupported:alert', 'blocks_unsupported:actions'] })
      await call(s.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [ALERT] })
      expect(cards.calls.map((c) => c.op)).toEqual(['create'])
    })
  })
})

it('the people of the blocks: those of rich_text and of a task are mentioned too', async () => {
  await post([inline({ type: 'user', user_id: BOB.id }), { ...TASK, details: inline({ type: 'user', user_id: ALICE.id }) }])
  expect(cards.calls[0]).toMatchObject({ mentions: [BOB.id, ALICE.id] })
})
