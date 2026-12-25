import { describe, it, expect } from 'vitest'
import type { CardBlock, RichDoc } from '@tayet/shared'
import { cardBlocksWire, readCardBlocks as storedBlocks } from '@tayet/shared/internal'
import { cardBlocksView } from '../../src/core/card-blocks'
import type { BlockResolve } from '../../src/api/slack/blocks'
import { isStructured, readCardBlocks, sectionsOf, slackBlocks } from '../../src/api/slack/card-blocks'
import { richToPlain } from '../../src/api/slack/mrkdwn'

// Block Kit ↔ the blocks of a card (pure): what makes a call structured, the table both ways, the long texts.

const resolve: BlockResolve = {
  person: (id) => ({ UALICEAAAAA: 'Alice Souza', UBOBAAAAAAA: 'Bob' })[id],
  conversation: (id) => (id === 'CGENERALAAA' ? 'geral' : undefined),
  emoji: (name) => (name === 'tada' ? '🎉' : undefined),
}
const plain = (text: unknown) => ({ type: 'plain_text', text })
const md = (text: unknown) => ({ type: 'mrkdwn', text })
const richText = (...elements: unknown[]) => ({ type: 'rich_text', elements })
const line = (text: string, style?: Record<string, boolean>) => ({ type: 'rich_text_section', elements: [{ type: 'text', text, ...(style !== undefined && { style }) }] })
const listOf = (indent: number, style: string, ...items: string[]) => ({ type: 'rich_text_list', style, indent, elements: items.map((i) => line(i)) })
const ALERT = { type: 'alert', text: plain('Atenção'), level: 'warning' }
const p = (text: string) => ({ t: 'p' as const, children: [{ t: 'text' as const, text }] })

// The blocks a call with the given ones and a trigger converts to, without the trigger.
const read = (...blocks: unknown[]) => {
  const out = readCardBlocks([...blocks, ALERT], resolve)
  return { ...out, blocks: out.blocks?.slice(0, -1) }
}
const code = (blocks: unknown[]): string => {
  try {
    readCardBlocks(blocks, resolve)
    return 'ok'
  } catch (err) {
    return (err as { code?: string }).code ?? String(err)
  }
}

describe('isStructured', () => {
  it.each([
    ['alert', { type: 'alert' }],
    ['container', { type: 'container' }],
    ['plan', { type: 'plan' }],
    ['task_card', { type: 'task_card' }],
    ['a section with fields', { type: 'section', fields: [md('a')] }],
  ])('%s counts, wherever it is', (_what, block) => {
    expect(isStructured([{ type: 'divider' }, block])).toBe(true)
  })

  it.each([
    ['nothing', []],
    ['a section with no field', [{ type: 'section', text: md('a'), fields: [] }]],
    ['fields that are not a list', [{ type: 'section', fields: 'abc' }]],
    ['header, plain section, context, rich_text, markdown, divider, image', ['header', 'section', 'context', 'rich_text', 'markdown', 'divider', 'image'].map((type) => ({ type }))],
    ['a trigger of another block, and what is not a block', [{ type: 'x', blocks: [{ type: 'alert' }] }, null, 'alert', [{ type: 'alert' }]]],
  ])('%s does not', (_what, blocks) => {
    expect(isStructured(blocks)).toBe(false)
  })
})

describe('inbound: the table', () => {
  it('header, with its level: plain, no marks, a mention as @name', () => {
    expect(read({ type: 'header', text: md('*Deploy* de <@UALICEAAAAA>'), level: 2, block_id: 'x' }, { type: 'header', text: plain('*as is*') })).toEqual({
      blocks: [{ kind: 'header', text: 'Deploy de @Alice Souza', level: 2 }, { kind: 'header', text: '*as is*' }],
      mentions: ['UALICEAAAAA'],
      warnings: [],
    })
  })

  it('section: text and fields with their format; the accessory is dropped with a warning', () => {
    expect(read({ type: 'section', text: md('um *dois*'), fields: [md('_a_'), plain('*b*'), plain('  ')], accessory: { type: 'button' }, expand: true })).toEqual({
      blocks: [{
        kind: 'section',
        text: { text: 'um dois', rich: [{ t: 'p', children: [{ t: 'text', text: 'um ' }, { t: 'strong', children: [{ t: 'text', text: 'dois' }] }] }] },
        fields: [{ text: 'a', rich: [{ t: 'p', children: [{ t: 'em', children: [{ t: 'text', text: 'a' }] }] }] }, { text: '*b*' }],
      }],
      mentions: [],
      warnings: ['blocks_unsupported:button'],
    })
  })

  it('context: texts and images by their alt text', () => {
    expect(read({ type: 'context', elements: [md('por *A*'), { type: 'image', image_url: 'https://ex.com/a.png', alt_text: 'foto' }, plain('hoje')] }).blocks).toEqual([
      { kind: 'context', items: [{ kind: 'text', text: 'por A', rich: expect.any(Array) as unknown }, { kind: 'image', alt: 'foto' }, { kind: 'text', text: 'hoje' }] },
    ])
  })

  it('rich_text and markdown become sections; divider nothing, silently; any other type nothing, with one warning', () => {
    expect(read(richText(line('oi')), { type: 'markdown', text: '**x** <@UBOBAAAAAAA>' }, { type: 'divider' }, { type: 'image', alt_text: 'a' }, { type: 'image' }, { type: 'video' }, {})).toEqual({
      blocks: [{ kind: 'section', text: { text: 'oi' } }, { kind: 'section', text: { text: 'x @Bob', rich: expect.any(Array) as unknown } }],
      mentions: ['UBOBAAAAAAA'],
      warnings: ['blocks_unsupported:image', 'blocks_unsupported:video', 'blocks_unsupported:unknown'],
    })
  })

  it('alert: plain, the level default when absent', () => {
    expect(readCardBlocks([{ type: 'alert', text: md('*a*') }, ALERT], resolve).blocks).toEqual([{ kind: 'alert', text: 'a', level: 'default' }, { kind: 'alert', text: 'Atenção', level: 'warning' }])
  })

  it('container: title from rich_text_title or title, plain subtitle, the children it takes, the two flags', () => {
    const child_blocks = [{ type: 'header', text: plain('h') }, { type: 'section', text: md('s') }, { type: 'context', elements: [plain('c')] }, richText(line('r')), { type: 'markdown', text: 'm' }, { type: 'divider' }, ALERT, { type: 'plan' }]
    expect(readCardBlocks([
      { type: 'container', title: plain('T'), rich_text_title: richText(line('Outro', { bold: true })), subtitle: md('*s*'), child_blocks, is_collapsible: true, default_collapsed: true, icon: {}, width: 'full', has_header_divider: true },
      { type: 'container', title: plain('T'), subtitle: plain(' '), child_blocks: [{ type: 'header', text: plain('h') }], default_collapsed: true },
    ], resolve)).toEqual({
      blocks: [
        {
          kind: 'container', title: 'Outro', subtitle: 's', collapsible: true, collapsed: true,
          blocks: [{ kind: 'header', text: 'h' }, { kind: 'section', text: { text: 's' } }, { kind: 'context', items: [{ kind: 'text', text: 'c' }] }, { kind: 'section', text: { text: 'r' } }, { kind: 'section', text: { text: 'm' } }],
        },
        { kind: 'container', title: 'T', collapsible: false, collapsed: false, blocks: [{ kind: 'header', text: 'h' }] },
      ],
      mentions: [],
      warnings: ['blocks_unsupported:icon', 'blocks_unsupported:alert', 'blocks_unsupported:plan'],
    })
  })

  it('task_card and plan: every status, details and output with format, what is ignored warned once', () => {
    const extra = { sources: [], icon: 'x', hide_title: true, block_id: 'b' }
    expect(readCardBlocks([
      { type: 'task_card', task_id: 'a', title: 'A', status: 'in_progress', details: richText(line('x', { bold: true })), output: richText(line('  ')), ...extra },
      { type: 'plan', title: 'P', tasks: [{ task_id: '1', title: 'B', status: 'pending', ...extra }, { task_id: '2', title: 'C', status: 'complete' }, { task_id: '3', title: 'D', status: 'error', hide_title: false }] },
    ], resolve)).toEqual({
      blocks: [
        { kind: 'task', task: { id: 'a', title: 'A', status: 'running', details: { text: 'x', rich: [{ t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'x' }] }] }] } } },
        { kind: 'plan', title: 'P', tasks: [{ id: '1', title: 'B', status: 'pending' }, { id: '2', title: 'C', status: 'done' }, { id: '3', title: 'D', status: 'error' }] },
      ],
      mentions: [],
      warnings: ['blocks_unsupported:sources', 'blocks_unsupported:icon', 'blocks_unsupported:hide_title'],
    })
  })

  it('details keep the levels of a list; a rich_text block outside them does not', () => {
    const elements = [listOf(0, 'bullet', 'a'), listOf(1, 'ordered', 'b'), listOf(0, 'bullet', 'c')]
    const [task, section] = readCardBlocks([{ type: 'task_card', task_id: 'a', title: 'A', status: 'pending', details: richText(...elements) }, richText(...elements)], resolve).blocks ?? []
    expect(task).toMatchObject({ task: { details: { rich: [{ t: 'ul', items: [[p('a'), { t: 'ol', items: [[p('b')]] }], [p('c')]] }] } } })
    expect(section).toMatchObject({ text: { rich: [{ t: 'ul' }, { t: 'ol' }, { t: 'ul' }] } })
  })

  it('empty pieces are dropped; a container with no child left too, with a warning; nothing structured left → no blocks, the warnings and people kept', () => {
    expect(read({ type: 'section', text: md(' ') }, { type: 'section' }, { type: 'context', elements: [plain(''), { type: 'image', alt_text: ' ' }] }, richText(), { type: 'markdown', text: '' })).toEqual({ blocks: [], mentions: [], warnings: [] })
    expect(readCardBlocks([{ type: 'container', title: plain('T'), child_blocks: [{ type: 'image' }] }, { type: 'section', fields: [md('')], text: md('<@UBOBAAAAAAA>') }], resolve)).toEqual({
      mentions: ['UBOBAAAAAAA'],
      warnings: ['blocks_unsupported:image', 'blocks_unsupported:container'],
    })
  })
})

describe('inbound: what is malformed', () => {
  const task = { type: 'task_card', task_id: 'a', title: 'A', status: 'pending' }
  const container = { type: 'container', title: plain('T'), child_blocks: [{ type: 'header', text: plain('h') }] }
  const SENT = 'segredo'
  it.each<[string, unknown]>([
    ['a block that is not an object', 'x'],
    ['a header with no text', { type: 'header' }],
    ['a text object of another type', { type: 'header', text: { type: SENT, text: 'x' } }],
    ['a text that is not a string', { type: 'section', text: md(7) }],
    ['a level outside 1–4', { type: 'header', text: plain('x'), level: 5 }],
    ['fields that are not a list', { type: 'section', fields: SENT }],
    ['a field that is not an object', { type: 'section', fields: [SENT] }],
    ['context elements that are not a list', { type: 'context', elements: SENT }],
    ['a context image with no alt text', { type: 'context', elements: [{ type: 'image' }] }],
    ['a markdown text that is not a string', { type: 'markdown', text: 1 }],
    ['a rich_text with no elements', { type: 'rich_text' }],
    ['a rich_text element of another type', richText({ type: SENT, elements: [] })],
    ['a rich_text text that is not a string', richText({ type: 'rich_text_section', elements: [{ type: 'text', text: 1 }] })],
    ['a list with another style', richText({ type: 'rich_text_list', style: SENT, elements: [] })],
    ['a list with a negative indent', richText({ type: 'rich_text_list', style: 'bullet', indent: -1, elements: [] })],
    ['an alert level outside the list', { ...ALERT, level: SENT }],
    ['a container with no title', { ...container, title: undefined }],
    ['a container with no children list', { ...container, child_blocks: undefined }],
    ['a child that is not an object', { ...container, child_blocks: [SENT] }],
    ['is_collapsible that is not a boolean', { ...container, is_collapsible: 'true' }],
    ['default_collapsed that is not a boolean', { ...container, default_collapsed: 1 }],
    ['a task with no id', { ...task, task_id: undefined }],
    ['a task with no status', { ...task, status: undefined }],
    ['a status outside the list', { ...task, status: SENT }],
    ['a title that is not a string', { ...task, title: plain('x') }],
    ['details that are not rich_text', { ...task, details: md('x') }],
    ['output that is a string', { ...task, output: SENT }],
    ['hide_title that is not a boolean', { ...task, hide_title: 1 }],
    ['a plan with no tasks', { type: 'plan', title: 'P' }],
    ['a plan task that is not an object', { type: 'plan', title: 'P', tasks: [SENT] }],
  ])('%s → invalid_blocks', (_what, block) => {
    expect(code([ALERT, block])).toBe('invalid_blocks')
  })
})

describe('long texts (sectionsOf)', () => {
  const whole = (doc: RichDoc) => sectionsOf(doc).map((s) => s.text!)
  const size = (text: string) => [...text].length

  it('packs the blocks in order up to 3,000 characters', () => {
    expect(whole([p('a'.repeat(1499)), p('b'.repeat(1499)), p('c')]).map((t) => size(t.text))).toEqual([3000, 1])
    expect(whole([p('a'.repeat(1499)), p('b'.repeat(1500))]).map((t) => size(t.text))).toEqual([1499, 1500])
    expect(whole([p('x')])).toEqual([{ text: 'x' }])
    expect(whole([p(' ')])).toEqual([])
  })

  it('cuts one long block at the last line break before the limit, else at the limit; nothing is lost', () => {
    const lines = `${'a'.repeat(2000)}\n${'b'.repeat(999)}\n${'c'.repeat(10)}`
    expect(whole([p(lines)]).map((t) => t.text)).toEqual([`${'a'.repeat(2000)}\n${'b'.repeat(999)}`, 'c'.repeat(10)])
    expect(whole([p('x'.repeat(7000))]).map((t) => size(t.text))).toEqual([3000, 3000, 1000])
  })

  it('counts characters and never cuts a surrogate pair', () => {
    const parts = whole([p('😀'.repeat(3001))])
    expect(parts.map((t) => size(t.text))).toEqual([3000, 1])
    expect(parts[1]).toEqual({ text: '😀' })
  })

  it('a quote, a list and a code keep their kind in every part, the prefixes counted; the inline marks too', () => {
    const items = Array.from({ length: 700 }, (_, i) => [p(`item ${i}`)])
    const docs: RichDoc[] = [
      [{ t: 'ul', items }],
      [{ t: 'ol', items }],
      [{ t: 'quote', children: [p(Array.from({ length: 700 }, (_, i) => `linha ${i}`).join('\n'))] }],
      [{ t: 'codeblock', text: Array.from({ length: 700 }, (_, i) => `code ${i}`).join('\n') }],
    ]
    for (const doc of docs) {
      const parts = whole(doc)
      expect(parts.length).toBeGreaterThan(1)
      for (const part of parts) {
        expect(size(part.text)).toBeLessThanOrEqual(3000)
        expect((part.rich as RichDoc).map((b) => b.t)).toEqual([doc[0]?.t])
      }
      // A code keeps the line break of each cut in its part; elsewhere the two sections stand for it.
      expect(parts.map((x) => x.text).join(doc[0]?.t === 'codeblock' ? '' : '\n')).toBe(richToPlain(doc))
    }
    const bold = whole([{ t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'x'.repeat(3500) }] }] }])
    expect(bold.map((b) => b.rich)).toEqual([3000, 500].map((n) => [{ t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'x'.repeat(n) }] }] }]))
  })

  it('a part of a code with only spaces is a section the validator takes, and the stored code is whole', () => {
    for (const text of [`${' '.repeat(3500)}hello`, `a${' '.repeat(9000)}b`, ' '.repeat(3000) + 'x']) {
      const sections = sectionsOf([{ t: 'codeblock', text }])
      for (const s of sections) expect(size(s.text!.text)).toBeLessThanOrEqual(3000)
      const stored = storedBlocks(cardBlocksWire(sections))
      if (!('blocks' in stored)) throw new Error('not storable')
      const code = stored.blocks.flatMap((b) => (b.kind === 'section' ? (b.text?.rich ?? []) : [])).map((b) => (b.t === 'codeblock' ? b.text : ''))
      expect(code.join('')).toBe(text)
    }
    // A code of spaces alone is an empty piece, as any blank text is.
    expect(whole([{ t: 'codeblock', text: '   ' }])).toEqual([])
  })

  it('a text no card can hold is refused at once', () => {
    expect(code([{ type: 'markdown', text: 'x'.repeat(33 * 1024) }, ALERT])).toBe('msg_blocks_too_long')
    // The most a body can carry, each part with something to show; and a code, where a space is content.
    expect(code([richText(line(`${' '.repeat(2000)}x`.repeat(125))), ALERT])).toBe('msg_blocks_too_long')
    expect(code([richText({ type: 'rich_text_preformatted', elements: [{ type: 'text', text: `x${' '.repeat(33 * 1024)}` }] }), ALERT])).toBe('msg_blocks_too_long')
  })

  it('a blank part that is dropped does not count towards the ceiling, wherever it is', () => {
    const blank = ' '.repeat(33 * 1024)
    expect(whole([p(blank)])).toEqual([])
    expect(whole([p('\n'.repeat(250_000))])).toEqual([])
    expect(whole([p('a'), p(blank), p('b')]).map((t) => t.text)).toEqual(['a\n\nb'])
    expect(whole([p('a'), ...Array.from({ length: 12 }, () => p(' '.repeat(2999))), p('b')]).map((t) => t.text.trim())).toEqual(['a', 'b'])
    const inside = whole([p(`a${blank}b`)])
    expect(inside.map((t) => t.text.trim())).toEqual(['a', 'b'])
    for (const t of inside) expect(size(t.text)).toBeLessThanOrEqual(3000)
  })
})

describe('outbound', () => {
  const FULL: unknown[] = [
    { type: 'header', text: plain('Deploy 42'), level: 1 },
    { type: 'section', text: md('muda *o banco* e `x`'), fields: [md('*Risco*\nalto'), md('a &lt; b')] },
    { type: 'context', elements: [{ type: 'image', alt_text: 'foto' }, md('há 2 min')] },
    { type: 'alert', text: plain('*não* é marca'), level: 'error' },
    { type: 'container', title: plain('Detalhes'), subtitle: plain('v2'), child_blocks: [{ type: 'section', text: md('> citado') }], is_collapsible: true, default_collapsed: true },
    {
      type: 'task_card', task_id: 't', title: 'Migrar', status: 'complete',
      details: richText(
        { type: 'rich_text_section', elements: [{ type: 'text', text: 'a ' }, { type: 'text', text: 'b', style: { bold: true, italic: true } }, { type: 'text', text: 'c', style: { code: true } }, { type: 'link', url: 'https://ex.com', text: 'aqui' }] },
        listOf(0, 'bullet', 'um'), listOf(1, 'ordered', 'dois', 'três'), listOf(2, 'bullet', 'fundo'), listOf(0, 'bullet', 'quatro'),
        { type: 'rich_text_quote', elements: [{ type: 'text', text: 'q' }] },
        { type: 'rich_text_preformatted', elements: [{ type: 'text', text: 'npm test' }] },
      ),
      output: richText(line('ok')),
    },
    { type: 'plan', title: 'Passos', tasks: [{ task_id: '1', title: 'A', status: 'pending' }, { task_id: '2', title: 'B', status: 'in_progress' }] },
  ]
  // The way of a card: converted, stored, read by the core, returned.
  const back = (blocks: CardBlock[]) => {
    const stored = storedBlocks(cardBlocksWire(blocks))
    if (!('blocks' in stored)) throw new Error('not storable')
    return slackBlocks(cardBlocksView(stored.blocks))
  }

  it('what was posted comes back in the same form, and posted again gives the same card', () => {
    const first = readCardBlocks(FULL, resolve).blocks!
    const returned = back(first)
    expect(returned).toEqual(FULL)
    expect(readCardBlocks(returned, resolve).blocks).toEqual(first)
  })

  it('what a section cannot say in mrkdwn: a list comes back as lines, a person as a plain @name; no block_id', () => {
    const { blocks } = readCardBlocks([{ type: 'markdown', text: '1. um\n2. dois' }, { type: 'section', text: md('<@UALICEAAAAA> *_*'), block_id: 'b' }, ALERT], resolve)
    expect(back(blocks!)).toEqual([{ type: 'section', text: md('1. um\n2. dois') }, { type: 'section', text: md('@Alice Souza *_*') }, ALERT])
  })
})
