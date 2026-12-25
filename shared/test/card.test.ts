import { expect, it } from 'vitest'
import type { CardBlock } from '../src'
import { CARD_FALLBACK_MAX_BYTES, CARD_MAX_BYTES, cardBlocksWire, cardFallbackText, checkCardEdit, mentionAnchorOf, readCardBlocks } from '../src/internal'

const htmlFormat = 'org.matrix.custom.html'
const rt = (text: string) => ({ text })
const html = (text: string, formatted_body: string) => ({ text, format: htmlFormat, formatted_body })
const header = { type: 'header', text: 'Heading' }
const task = { task_id: 'build', title: 'Build', status: 'complete' }
const problem = (path: string) => ({ problem: { code: 'invalid', path } })
const bytes = (value: string) => new TextEncoder().encode(value).length

it.each([
  ['blocks[0].text', [{ ...header, text: '😀'.repeat(150) }], [{ ...header, text: '😀'.repeat(151) }]],
  ['blocks[0].level', [{ ...header, level: 4 }], [{ ...header, level: 5 }]],
  ['blocks[0].level', [{ ...header, level: 1 }], [{ ...header, level: 0 }]],
  ['blocks[0].text.text', [{ type: 'section', text: rt('é'.repeat(3000)) }], [{ type: 'section', text: rt('é'.repeat(3001)) }]],
  ['blocks[0].fields', [{ type: 'section', fields: Array(10).fill(rt('Field')) }], [{ type: 'section', fields: Array(11).fill(rt('Field')) }]],
  ['blocks[0].fields[0].text', [{ type: 'section', fields: [rt('x'.repeat(2000))] }], [{ type: 'section', fields: [rt('x'.repeat(2001))] }]],
  ['blocks[0].elements', [{ type: 'context', elements: Array(10).fill({ type: 'image', alt_text: 'Diagram' }) }], [{ type: 'context', elements: Array(11).fill({ type: 'image', alt_text: 'Diagram' }) }]],
  ['blocks[0].elements[0].text', [{ type: 'context', elements: [{ type: 'text', ...rt('x'.repeat(3000)) }] }], [{ type: 'context', elements: [{ type: 'text', ...rt('x'.repeat(3001)) }] }]],
  ['blocks[0].text', [{ type: 'alert', text: 'x'.repeat(200) }], [{ type: 'alert', text: 'x'.repeat(201) }]],
  ['blocks[0].title', [{ type: 'container', title: 'x'.repeat(150), child_blocks: [header] }], [{ type: 'container', title: 'x'.repeat(151), child_blocks: [header] }]],
  ['blocks[0].subtitle', [{ type: 'container', title: 'Title', subtitle: 'x'.repeat(150), child_blocks: [header] }], [{ type: 'container', title: 'Title', subtitle: 'x'.repeat(151), child_blocks: [header] }]],
  ['blocks[0].child_blocks', [{ type: 'container', title: 'Title', child_blocks: Array(10).fill(header) }], [{ type: 'container', title: 'Title', child_blocks: Array(11).fill(header) }]],
  ['blocks[0].child_blocks', [{ type: 'container', title: 'Title', child_blocks: [header] }], [{ type: 'container', title: 'Title', child_blocks: [] }]],
  ['blocks[0].tasks', [{ type: 'plan', title: 'Plan', tasks: Array.from({ length: 50 }, (_, i) => ({ ...task, task_id: String(i) })) }], [{ type: 'plan', title: 'Plan', tasks: Array(51).fill(task) }]],
  ['blocks', Array(50).fill(header), Array(51).fill(header)],
] as const)('accepts the boundary and rejects above it at %s', (path, valid, invalid) => {
  expect(readCardBlocks(valid)).toHaveProperty('blocks')
  expect(readCardBlocks(invalid)).toEqual(problem(path))
})

it.each([
  ['blocks', null], ['blocks', []], ['blocks[0]', [null]], ['blocks[0].type', [{ type: 'private-value' }]],
  ['blocks[0]', [{ ...header, 'private-key': 'private-value' }]],
  ['blocks[0].text', [{ ...header, text: true }]],
  ['blocks[0].text', [{ ...header, text: ' \n ' }]],
  ['blocks[0]', [{ type: 'section', fields: [] }]],
  ['blocks[0]', [{ type: 'section' }]],
  ['blocks[0].fields[0]', [{ type: 'section', fields: [{ text: 'safe', 'private-key': 'private-value' }] }]],
  ['blocks[0].text.formatted_body', [{ type: 'section', text: { text: 'safe', format: htmlFormat } }]],
  ['blocks[0].text.format', [{ type: 'section', text: { text: 'safe', formatted_body: '<p>safe</p>' } }]],
  ['blocks[0].text.format', [{ type: 'section', text: { ...html('safe', '<p>safe</p>'), format: 'private-value' } }]],
  ['blocks[0].level', [{ type: 'alert', text: 'Alert', level: 'private-value' }]],
  ['blocks[0].is_collapsible', [{ type: 'container', title: 'Box', child_blocks: [header], is_collapsible: 1 }]],
  ['blocks[0].default_collapsed', [{ type: 'container', title: 'Box', child_blocks: [header], default_collapsed: null }]],
  ['blocks[0].elements[0].alt_text', [{ type: 'context', elements: [{ type: 'image', alt_text: '  ' }] }]],
  ['blocks[0].tasks[1].task_id', [{ type: 'plan', title: 'Plan', tasks: [task, task] }]],
  ['blocks[0].tasks[0].status', [{ type: 'plan', title: 'Plan', tasks: [{ ...task, status: 'private-value' }] }]],
  ['blocks[0].elements[0]', [{ type: 'context', elements: [{ type: 'image', alt_text: 'Diagram', url: 'private-value' }] }]],
  ...['alert', 'plan', 'task_card', 'container'].map((type) =>
    ['blocks[0].child_blocks[0].type', [{ type: 'container', title: 'Container', child_blocks: [{ type }] }]] as const),
] as const)('rejects invalid input at %s without echoing values', (path, input) => {
  expect(readCardBlocks(input)).toEqual(problem(path))
})

const sample = [
  header,
  { type: 'section', text: html('Intro', '<b>Intro</b>'), fields: [rt('First\nSecond'), rt('one\ntwo\nthree')] },
  { type: 'context', elements: [{ type: 'text', ...html('Context', '<em>Context</em>') }, { type: 'image', alt_text: 'Diagram' }] },
  { type: 'alert', text: 'Warning' },
  { type: 'container', title: 'Box', subtitle: 'Sub', default_collapsed: true, child_blocks: [header, { type: 'section', text: rt('Child') }] },
  { type: 'task_card', ...task, details: rt('hidden details'), output: rt('hidden output') },
  { type: 'plan', title: 'Plan', tasks: [
    { task_id: 'one', title: 'Broken', status: 'error' },
    { task_id: 'two', title: 'Doing', status: 'in_progress' },
    { task_id: 'three', title: 'Next', status: 'pending' },
  ] },
]

it('round-trips canonical blocks and generates the full fallback', () => {
  const result = readCardBlocks(sample)
  if (!('blocks' in result)) throw new Error('expected blocks')
  expect(readCardBlocks(cardBlocksWire(result.blocks))).toEqual(result)
  expect(result.blocks[4]).toMatchObject({ collapsible: false, collapsed: false })
  expect(cardFallbackText(result.blocks)).toBe(
    'Heading\n\nIntro\nFirst: Second\none\ntwo\nthree\n\nContext · Diagram\n\nWarning\n\nBox · Sub\nHeading\nChild\n\n✓ Build\n\nPlan\n✕ Broken\n… Doing\n○ Next',
  )
})

it('omits only equivalent text-only paragraphs', () => {
  const result = readCardBlocks([{ type: 'section', fields: [
    html('Same', '<p>Sa<span>me</span></p>'), html('Bold', '<b>Bold</b>'), html('Other', '<p>Differs</p>'),
  ] }])
  if (!('blocks' in result)) throw new Error('expected blocks')
  expect(cardBlocksWire(result.blocks)).toEqual([{ type: 'section', fields: [
    rt('Same'), html('Bold', '<p><strong>Bold</strong></p>'), html('Other', '<p>Differs</p>'),
  ] }])
})

it('round-trips a mention when an anchor is supplied', () => {
  const mark = { 'io.tayet.mentions': [{ user: '@bob:example.org', label: 'Bob' }] }
  const result = readCardBlocks([{ type: 'section', text: html('@Bob', '<span data-tayet-mention="0">@Bob</span>') }], mentionAnchorOf(mark))
  if (!('blocks' in result)) throw new Error('expected blocks')
  const wire = cardBlocksWire(result.blocks, { anchors: true })
  expect(readCardBlocks(wire, mentionAnchorOf(mark))).toEqual(result)
  expect(readCardBlocks(wire)).toEqual({ blocks: [{ kind: 'section', text: { text: '@Bob', rich: [
    { t: 'p', children: [{ t: 'text', text: '@Bob' }] },
  ] } }] })
})

it('checks the exact JSON byte ceiling before parsing any HTML', () => {
  const list = (formatted: string) => [{ type: 'section', text: html('Safe', formatted) }]
  const room = CARD_MAX_BYTES - bytes(JSON.stringify(list('')))
  expect(readCardBlocks(list('x'.repeat(room)))).toHaveProperty('blocks')
  const start = performance.now()
  const anchor = () => { throw new Error('HTML must not be parsed') }
  const hostile = '<div>'.repeat(10_000) + '<span data-tayet-mention="0">@Bob</span>'
  expect(readCardBlocks(list(hostile), anchor)).toEqual({
    problem: { code: 'too_large', max: CARD_MAX_BYTES, bytes: bytes(JSON.stringify(list(hostile))) },
  })
  expect(performance.now() - start).toBeLessThan(200)
  expect(readCardBlocks(list('x'.repeat(room + 1)))).toEqual({
    problem: { code: 'too_large', max: CARD_MAX_BYTES, bytes: CARD_MAX_BYTES + 1 },
  })
})

it.each([
  ['<pre>' + '<i>'.repeat(9700) + 'Code', [{ t: 'codeblock', text: 'Code' }]],
  ['<wrapper>'.repeat(3100) + 'Text', [{ t: 'p', children: [{ t: 'text', text: 'Text' }] }]],
  ['<i>'.repeat(5000) + '</x>'.repeat(4000), undefined],
] as const)('consumes malformed HTML within the list budget in bounded time %#', (input, rich) => {
  const start = performance.now()
  const read = readCardBlocks([{ type: 'section', text: html('Fallback', input) }])
  expect(performance.now() - start).toBeLessThan(200)
  expect(read).toEqual({ blocks: [{ kind: 'section', text: { text: 'Fallback', ...(rich && { rich }) } }] })
})

it.each(['é', '…', '😀'])('cuts the fallback on the UTF-8 boundary for %s', (point) => {
  const fallback = (text: string) => cardFallbackText([{ kind: 'task', task: { id: 'id', title: text, status: 'done' } }])
  const prefix = 'a'.repeat(CARD_FALLBACK_MAX_BYTES - bytes('✓ …') - bytes(point))
  const exact = prefix + point + 'abc'
  expect(bytes(fallback(exact))).toBe(CARD_FALLBACK_MAX_BYTES)
  expect(fallback(exact)).toBe('✓ ' + exact)
  expect(fallback(exact + point.repeat(50_000))).toBe('✓ ' + prefix + point + '…')
  expect(fallback(prefix + point + point + 'abcd')).toBe('✓ ' + prefix + point + '…')
})

it('checks the edit in order and leaves legacy approvals exempt', () => {
  const edit = (blocks: unknown, body: string, extra = '') => ({
    'm.new_content': { msgtype: 'io.tayet.card', body, 'io.tayet.card': { blocks } }, extra,
  })
  const large = 'x'.repeat(CARD_MAX_BYTES)
  expect(checkCardEdit(edit([], large, large))).toEqual(problem('blocks').problem)
  expect(checkCardEdit(edit([header], large, large))).toEqual({
    code: 'fallback_too_large', bytes: CARD_MAX_BYTES, max: CARD_FALLBACK_MAX_BYTES,
  })
  const exact = edit([header], 'x'.repeat(CARD_FALLBACK_MAX_BYTES))
  expect(checkCardEdit(exact)).toBeUndefined()
  exact.extra = 'x'.repeat(CARD_MAX_BYTES - bytes(JSON.stringify(exact)))
  expect(bytes(JSON.stringify(exact))).toBe(CARD_MAX_BYTES)
  expect(checkCardEdit(exact)).toBeUndefined()
  const oversized = edit([header], 'x', large)
  expect(checkCardEdit(oversized)).toEqual({ code: 'too_large', bytes: bytes(JSON.stringify(oversized)), max: CARD_MAX_BYTES })
  expect(checkCardEdit({ 'm.new_content': { msgtype: 'io.tayet.approval', body: large, 'io.tayet.approval': {} } })).toBeUndefined()
  const blocks: CardBlock[] = [{ kind: 'header', text: 'Title' }]
  const start = performance.now()
  expect(cardFallbackText([...blocks, { kind: 'plan', title: large.repeat(30), tasks: [] }]).endsWith('…')).toBe(true)
  expect(performance.now() - start).toBeLessThan(200)
})

it.each([
  ['adjacent text nodes separated by a neutral wrapper', '<p>A<span>B</span><b>C</b></p>',
    [{ t: 'p', children: [{ t: 'text', text: 'AB' }, { t: 'strong', children: [{ t: 'text', text: 'C' }] }] }]],
  ['the final newline of a preformatted block', '<pre>Code\n\n</pre>', [{ t: 'codeblock', text: 'Code' }]],
] as const)('keeps the existing rich-text normalization for %s', (_name, input, rich) => {
  const once = readCardBlocks([{ type: 'section', text: html('Plain', input) }])
  if (!('blocks' in once)) throw new Error('expected blocks')
  const twice = readCardBlocks(cardBlocksWire(once.blocks))
  expect(twice).not.toEqual(once)
  expect(twice).toEqual({ blocks: [{ kind: 'section', text: { text: 'Plain', rich } }] })
})

it('uses the byte ceiling for the fields without individual limits and preserves true collapse flags', () => {
  const long = 'x'.repeat(3500)
  const blocks = [{
    type: 'plan', title: long, tasks: [{ task_id: long, title: long, status: 'pending', details: rt(long), output: rt(long) }],
  }, {
    type: 'container', title: 'Box', is_collapsible: true, default_collapsed: true, child_blocks: [
      { type: 'context', elements: [{ type: 'image', alt_text: long }] },
    ],
  }]
  const result = readCardBlocks(blocks)
  if (!('blocks' in result)) throw new Error('expected blocks')
  expect(result.blocks[1]).toMatchObject({ kind: 'container', collapsible: true, collapsed: true })
  expect(cardBlocksWire(result.blocks)).toEqual(blocks)
})
