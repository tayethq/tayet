import { afterEach, describe, expect, it } from 'vitest'
import type { Client } from '@modelcontextprotocol/client'
import { parseCompose } from '@tayet/shared'
import { buildCardEditContent, CARD_FALLBACK_MAX_BYTES, CARD_MAX_BYTES } from '@tayet/shared/internal'
import { cardBlocksOf, cardBlocksView } from '../../src/core/card-blocks'
import { CARD_EDIT_TARGET, type CardFacade } from '../../src/core/cards'
import { WriteError } from '../../src/core/write'
import { cardWorld, CONV } from '../support/card-core'
import { callTool, idShapeLeaks, startMcp, type Era, type McpHarness, type ToolAnswer } from '../support/mcp-world'
import { ALICE, GENERAL, ME, message } from '../support/slack-world'

// send_card and update_card through the real client: what reaches the facade, each limit the description states
// against the core's own validator, and the refusals, which reach no facade and repeat nothing the caller sent.
// Every harness here has the cards and no approvals.

const CARD = '1730000400.000400'
const EDIT = { update_card: { id: CARD }, send_card: {} } as const
type CardTool = keyof typeof EDIT
const TOOLS: CardTool[] = ['send_card', 'update_card']

function fakeCards() {
  const calls: unknown[][] = []
  let failure: Error | undefined
  const cards: CardFacade = {
    create: (c, r) => {
      calls.push(['create', c, r])
      if (failure !== undefined) return Promise.reject(failure)
      return Promise.resolve(message({ id: CARD, conversation: c, author: ME.id, text: r.text, blocks: cardBlocksView(r.blocks) }))
    },
    replace: (c, ts, r) => {
      calls.push(['replace', c, ts, r])
      return failure !== undefined ? Promise.reject(failure) : Promise.resolve({ conversation: c, id: ts, pending: true })
    },
    get: () => Promise.reject(new Error('unused')),
  }
  return { cards, calls, failWith: (e: Error) => (failure = e) }
}

let h: McpHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

async function open(era: Era = 'legacy') {
  const f = fakeCards()
  h = await startMcp({ cards: f.cards })
  const client = await h.client(era)
  const call = (tool: CardTool, args: Record<string, unknown>): Promise<ToolAnswer> => callTool(client, tool, { conversation: GENERAL.id, ...EDIT[tool], ...args })
  return { ...f, client, call }
}

const ok = (a: ToolAnswer): Record<string, unknown> => {
  expect(a.isError, a.content[0]?.text).not.toBe(true)
  expect(JSON.parse(a.content[0]?.text ?? 'null')).toEqual(a.structuredContent)
  expect(idShapeLeaks(a.structuredContent)).toEqual([])
  return a.structuredContent as Record<string, unknown>
}
const refusal = (a: ToolAnswer) => {
  expect(a.isError).toBe(true)
  return { text: a.content[0]?.text, error: a.structuredContent }
}
const invalidAt = (path: string) => ({ text: `invalid_blocks: ${path}`, error: { code: 'invalid_blocks', path } })
const tooLarge = (path: string, bytes: number, max: number) => ({ text: `card_too_large: ${path} (${bytes} bytes, at most ${max})`, error: { code: 'card_too_large', path, bytes, max } })
const codeAlone = (code: string) => ({ text: code, error: { code } })

const BLOCKS = [{ type: 'header', text: 'Deploy 42' }, { type: 'section', text: 'Muda **o banco**' }]
const FALLBACK = 'Deploy 42\n\nMuda **o banco**'
const LITERAL = [{ kind: 'header', text: 'Deploy 42' }, { kind: 'section', text: { text: 'Muda **o banco**' } }]
const FORMATTED = [{ kind: 'header', text: 'Deploy 42' }, { kind: 'section', text: { text: 'Muda **o banco**', rich: parseCompose('Muda **o banco**').rich } }]

describe.each<Era>(['legacy', 'modern'])('card tools (%s era)', (era) => {
  it('send_card: blocks, the text made from them, thread and mentions reach the facade; the message comes back', async () => {
    const { call, calls } = await open(era)
    const sent = ok(await call('send_card', { blocks: BLOCKS, thread: '1730000100.000100', mentions: [ALICE.id] }))
    expect(sent).toMatchObject({ id: CARD, conversation: GENERAL.id, text: FALLBACK, blocks: [{ type: 'header', text: 'Deploy 42' }, { type: 'section', text: { text: 'Muda **o banco**' } }] })
    expect(calls).toEqual([['create', GENERAL.id, { blocks: FORMATTED, text: FALLBACK, thread: '1730000100.000100', mentions: [ALICE.id] }]])
  })

  it('update_card: the target and the whole new content reach the facade; the answer says it is queued', async () => {
    const { call, calls } = await open(era)
    expect(ok(await call('update_card', { blocks: BLOCKS, text: 'Andamento' }))).toEqual({ conversation: GENERAL.id, id: CARD, pending: true })
    expect(calls).toEqual([['replace', GENERAL.id, CARD, { blocks: FORMATTED, text: 'Andamento' }]])
  })
})

describe('card tools: arguments and errors', () => {
  it.each(TOOLS)('%s: Markdown unless `markdown` is false; `text` always goes out as it was written', async (tool) => {
    const { call, calls } = await open()
    for (const [markdown, blocks] of [[undefined, FORMATTED], [true, FORMATTED], [false, LITERAL]] as const) {
      ok(await call(tool, { blocks: BLOCKS, text: '**cru**', ...(markdown !== undefined && { markdown }) }))
      expect(calls.at(-1)?.at(-1), String(markdown)).toEqual({ blocks, text: '**cru**' })
    }
  })

  it.each(TOOLS)('%s: a blank text is invalid_argument; an unknown field is refused at its object, not dropped', async (tool) => {
    const { call, calls } = await open()
    expect(refusal(await call(tool, { blocks: BLOCKS, text: ' \n' }))).toEqual(codeAlone('invalid_argument'))
    for (const [blocks, path] of [
      [[{ type: 'header', text: 'a', extra: 1 }], 'blocks[0]'],
      [[{ type: 'context', elements: [{ type: 'text', text: 'a', extra: 1 }] }], 'blocks[0].elements[0]'],
      [[{ type: 'container', title: 'a', child_blocks: [{ type: 'header', text: 'a', extra: 1 }] }], 'blocks[0].child_blocks[0]'],
      [[{ type: 'plan', title: 'a', tasks: [{ task_id: 'a', title: 'a', status: 'pending', extra: 1 }] }], 'blocks[0].tasks[0]'],
      [[{ type: 'divider' }], 'blocks[0].type'],
    ] as const) {
      expect(refusal(await call(tool, { blocks }))).toEqual(invalidAt(path))
    }
    expect(calls).toEqual([])
  })

  // JSON.parse makes `__proto__` a field like any other, and the wire carries it.
  it.each(TOOLS)('%s: a field named __proto__ is refused at its object too', async (tool) => {
    const { call, calls } = await open()
    const own = '"__proto__":{"MARCA7f3":1}'
    for (const [blocks, path] of [
      [`[{"type":"header","text":"a",${own}}]`, 'blocks[0]'],
      ['[{"type":"header","text":"a"},{"type":"section","text":"a","__proto__":null}]', 'blocks[1]'],
      [`[{"type":"context","elements":[{"type":"text","text":"a",${own}}]}]`, 'blocks[0].elements[0]'],
      [`[{"type":"container","title":"a","child_blocks":[{"type":"header","text":"a",${own}}]}]`, 'blocks[0].child_blocks[0]'],
      [`[{"type":"plan","title":"a","tasks":[{"task_id":"a","title":"a","status":"pending",${own}}]}]`, 'blocks[0].tasks[0]'],
    ] as const) {
      const answer = await call(tool, { blocks: JSON.parse(blocks) as unknown })
      expect(refusal(answer)).toEqual(invalidAt(path))
      expect(JSON.stringify([answer, h!.logs])).not.toContain('MARCA7f3')
    }
    expect(calls).toEqual([])
  })

  it.each(TOOLS)('%s: the facade’s errors keep the code alone as their text', async (tool) => {
    const { call, failWith } = await open()
    for (const code of ['not_card', 'not_own_message', 'not_member'] as const) {
      failWith(new WriteError(code))
      expect(refusal(await call(tool, { blocks: BLOCKS }))).toEqual(codeAlone(code))
    }
    failWith(new WriteError('rate_limited', 1500))
    expect(refusal(await call(tool, { blocks: BLOCKS }))).toEqual({ text: 'rate_limited', error: { code: 'rate_limited', retryAfterMs: 1500 } })
  })

  it('over the real core: a card is replaced; a text message of the agent is not_card and nothing is written', async () => {
    const world = cardWorld()
    world.add('$text', { msgtype: 'm.text', body: 'Oi' })
    h = await startMcp({ cards: world.facade })
    const client = await h.client()
    expect(refusal(await callTool(client, 'update_card', { conversation: CONV, id: 'text', blocks: BLOCKS }))).toEqual(codeAlone('not_card'))
    expect(world.jobs).toEqual([])
    expect(ok(await callTool(client, 'update_card', { conversation: CONV, id: 'first', blocks: BLOCKS }))).toEqual({ conversation: CONV, id: 'first', pending: true })
    await expect.poll(() => world.jobs.length).toBe(1)
    expect(world.jobs[0]).toMatchObject({ kind: 'card', content: { 'm.new_content': { body: FALLBACK } } })
  })

  it('cards without approvals: the approval tools answer unavailable; with no facade the card tools do', async () => {
    const { client } = await open()
    const at = { conversation: GENERAL.id, id: CARD }
    expect(refusal(await callTool(client, 'request_approval', { conversation: GENERAL.id, blocks: BLOCKS, options: [{ id: 'ok', label: 'Ok' }] }))).toEqual(codeAlone('unavailable'))
    expect(refusal(await callTool(client, 'close_approval', { ...at, blocks: BLOCKS }))).toEqual(codeAlone('unavailable'))
    expect(refusal(await callTool(client, 'wait_for_approval', at))).toEqual(codeAlone('unavailable'))
    await h!.close()
    h = await startMcp()
    const bare = await h.client()
    for (const tool of TOOLS) expect(refusal(await callTool(bare, tool, { ...at, blocks: BLOCKS }))).toEqual(codeAlone('unavailable'))
  })
})

describe('card tools: content that looks like an internal id', () => {
  it.each(TOOLS)('%s: refused before the facade, at the caller’s position, with no value', async (tool) => {
    const { call, calls } = await open()
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{ blocks: [{ type: 'section', fields: ['ok', '**@alice:tayet.local**'] }] }, 'blocks[0].fields[1]', 'user_id'],
      [{ blocks: BLOCKS, text: '@alice:tayet.local' }, 'text', 'user_id'],
      // Only the formatted text has the shape.
      [{ blocks: [{ type: 'context', elements: [{ type: 'text', text: '_$' + 'Q'.repeat(43) + '_' }] }], text: 'Resumo' }, 'blocks[0].elements[0].text', 'message_id'],
      // Only the generated text has it: the cut leaves the 43 characters of the shape.
      [{ blocks: [{ type: 'section', text: 'a'.repeat(2000) }, { type: 'section', text: `${'b'.repeat(2046)} $${'Q'.repeat(60)}` }] }, 'text', 'message_id'],
    ]
    for (const [args, field, pattern] of cases) {
      const answer = await call(tool, args)
      const { text, error } = refusal(answer)
      expect(text).toBe('content_refused')
      expect(error).toEqual({ code: 'content_refused', refused: expect.arrayContaining([{ field, pattern }]) as unknown })
      expect(JSON.stringify([answer, h!.logs])).not.toMatch(/alice|QQQQ/)
    }
    expect(h!.logs.filter((l) => l.evt === 'leak-blocked' && l.where === `mcp:${tool}`).length).toBeGreaterThanOrEqual(cases.length)
    expect(calls).toEqual([])
    // Ordinary words are content, not the product talking.
    ok(await call(tool, { blocks: [{ type: 'header', text: 'Verificar o cofre' }] }))
  })
})

describe('card tools: no value of the caller in an error', () => {
  const MARK = 'MARCA7f3'
  it.each(TOOLS)('%s: an unknown key, a value over its limit and a wrong level or type', async (tool) => {
    const { call, calls } = await open()
    for (const [args, path] of [
      [{ blocks: [{ type: 'header', text: 'a', [MARK]: MARK }] }, 'blocks[0]'],
      [{ blocks: [{ type: 'header', text: MARK.repeat(20) }] }, 'blocks[0].text'],
      [{ blocks: [{ type: 'alert', text: 'a', level: MARK }] }, 'blocks[0].level'],
      [{ blocks: [{ type: MARK }] }, 'blocks[0].type'],
      [{ blocks: BLOCKS, text: MARK.repeat(600) }, 'text'],
    ] as Array<[Record<string, unknown>, string]>) {
      const answer = await call(tool, args)
      expect(refusal(answer).error).toMatchObject({ path })
      expect(JSON.stringify(answer)).not.toContain(MARK)
    }
    expect(JSON.stringify(h!.logs)).not.toContain(MARK)
    expect(h!.logs.some((l) => l.evt === 'mcp-error')).toBe(false)
    expect(calls).toEqual([])
  })
})

// ── The limits, with the numbers read from the description ──────────────────────────────────────────

async function described(client: Client) {
  const description = (await client.listTools()).tools.find((t) => t.name === 'send_card')?.description ?? ''
  const line = (type: string): string => {
    const found = description.split('\n').find((l) => l.startsWith(`- ${type}:`))
    if (found === undefined) throw new Error(`no line for ${type}`)
    return found
  }
  // Each number of a pattern; a description that no longer states it fails here.
  const numbers = (text: string, re: RegExp): number[] => {
    const m = re.exec(text)
    if (m === null) throw new Error(`not stated: ${re.source}`)
    return m.slice(1).map(Number)
  }
  const words = (text: string, re: RegExp): string[] => (re.exec(text)?.[1] ?? '').split(', ')
  return { description, line, numbers, words }
}

describe('the description of send_card against the core’s validator', () => {
  it('each block and each limit: accepted at the limit, refused one above, at its position', async () => {
    const { client, call, calls } = await open()
    const { description, line, numbers, words } = await described(client)
    const [min, max] = numbers(description, /`blocks`: (\d+) to (\d+) objects/) as [number, number]
    const [header, levelMin, levelMax] = numbers(line('header'), /text \((\d+)\), level\? \((\d+) to (\d+)\)/) as [number, number, number]
    const [section, fieldCount, field] = numbers(line('section'), /text\? \((\d+)\), fields\? \(up to (\d+) strings, (\d+) each\)/) as [number, number, number]
    const [elements, element] = numbers(line('context'), /elements \(up to (\d+)\), .*?\} \((\d+)\)/) as [number, number]
    const [alert] = numbers(line('alert'), /text \((\d+)\)/) as [number]
    const [title, subtitle, childMin, childMax] = numbers(line('container'), /title \((\d+)\), subtitle\? \((\d+)\), child_blocks \((\d+) to (\d+),/) as [number, number, number, number]
    const [taskCount] = numbers(line('plan'), /tasks \(up to (\d+)\)/) as [number]
    const children = (/child_blocks \(.*?, only (.*?)\)/.exec(line('container'))?.[1] ?? '').split(/, | or /)
    const types = [...description.matchAll(/^- (\w+):/gm)].map((m) => m[1] as string)
    const levels = words(line('alert'), /level\? \((.*?)\)/)
    const statuses = words(line('task_card'), /status \((.*?)\)/)
    expect([levels.length, statuses.length]).toEqual([5, 4])

    const x = (n: number): string => 'x'.repeat(n)
    const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))
    const head = { type: 'header', text: 'a' }
    const task = (i: number, over: Record<string, unknown> = {}) => ({ task_id: `t${i}`, title: 'a', status: 'pending', ...over })
    const box = (over: Record<string, unknown>) => ({ type: 'container', title: 'a', child_blocks: [head], ...over })
    const plan = (tasks: unknown[]) => ({ type: 'plan', title: 'a', tasks })

    // The types the description lists, and those it says a container takes: each accepted there, every other refused.
    const minimal: Record<string, unknown> = {
      header: head,
      section: { type: 'section', text: 'a' },
      context: { type: 'context', elements: [{ type: 'text', text: 'a' }] },
      alert: { type: 'alert', text: 'a' },
      container: box({}),
      task_card: { type: 'task_card', ...task(0) },
      plan: plan([task(0)]),
    }
    expect([...types].sort()).toEqual(Object.keys(minimal).sort())
    for (const child of children) expect(types).toContain(child)

    const good: unknown[][] = [
      ...types.map((type) => [minimal[type]]),
      ...children.map((type) => [box({ child_blocks: [minimal[type]] })]),
      many(min, () => head),
      many(max, () => head),
      [{ type: 'header', text: x(header) }],
      // A limit counts characters, not bytes nor code units.
      [{ type: 'header', text: '😀'.repeat(header) }],
      ...[levelMin, levelMax].map((level) => [{ ...head, level }]),
      [{ type: 'section', text: x(section) }],
      [{ type: 'section', fields: many(fieldCount, () => 'a') }],
      [{ type: 'section', text: 'a', fields: [x(field)] }],
      [{ type: 'context', elements: many(elements, () => ({ type: 'text', text: 'a' })) }],
      [{ type: 'context', elements: [{ type: 'text', text: x(element) }, { type: 'image', alt_text: 'a' }] }],
      [{ type: 'alert', text: x(alert) }],
      ...levels.map((level) => [{ type: 'alert', text: 'a', level }]),
      [box({ title: x(title), subtitle: x(subtitle), is_collapsible: true, default_collapsed: true })],
      [box({ child_blocks: many(childMin, () => head) })],
      [box({ child_blocks: many(childMax, () => head) })],
      ...statuses.map((status) => [{ type: 'task_card', ...task(0, { status }) }]),
      [{ type: 'task_card', ...task(0, { details: 'a', output: 'a' }) }],
      [plan(many(taskCount, (i) => task(i)))],
      [plan([task(0, { details: 'a', output: 'a' })])],
    ]
    const bad: Array<[unknown[], string]> = [
      [many(min - 1, () => head), 'blocks'],
      [many(max + 1, () => head), 'blocks'],
      [[{ type: 'header', text: x(header + 1) }], 'blocks[0].text'],
      [[{ type: 'header', text: '😀'.repeat(header + 1) }], 'blocks[0].text'],
      [[{ ...head, level: levelMin - 1 }], 'blocks[0].level'],
      [[{ ...head, level: levelMax + 1 }], 'blocks[0].level'],
      [[{ type: 'section', text: x(section + 1) }], 'blocks[0].text'],
      [[{ type: 'section', fields: many(fieldCount + 1, () => 'a') }], 'blocks[0].fields'],
      [[head, { type: 'section', fields: ['a', x(field + 1)] }], 'blocks[1].fields[1]'],
      [[{ type: 'section' }], 'blocks[0]'],
      [[{ type: 'context', elements: many(elements + 1, () => ({ type: 'text', text: 'a' })) }], 'blocks[0].elements'],
      [[{ type: 'context', elements: [{ type: 'text', text: x(element + 1) }] }], 'blocks[0].elements[0].text'],
      [[{ type: 'context', elements: [{ type: 'image' }] }], 'blocks[0].elements[0].alt_text'],
      [[{ type: 'alert', text: x(alert + 1) }], 'blocks[0].text'],
      [[{ type: 'alert', text: 'a', level: 'other' }], 'blocks[0].level'],
      [[box({ title: x(title + 1) })], 'blocks[0].title'],
      [[box({ subtitle: x(subtitle + 1) })], 'blocks[0].subtitle'],
      [[box({ child_blocks: many(childMin - 1, () => head) })], 'blocks[0].child_blocks'],
      [[box({ child_blocks: many(childMax + 1, () => head) })], 'blocks[0].child_blocks'],
      ...types.filter((type) => !children.includes(type)).map((type): [unknown[], string] => [[box({ child_blocks: [minimal[type]] })], 'blocks[0].child_blocks[0].type']),
      [[box({ child_blocks: [{ type: 'header', text: x(header + 1) }] })], 'blocks[0].child_blocks[0].text'],
      [[box({ is_collapsible: 'yes' })], 'blocks[0].is_collapsible'],
      [[{ type: 'task_card', ...task(0, { status: 'other' }) }], 'blocks[0].status'],
      [[{ type: 'task_card', title: 'a', status: 'pending' }], 'blocks[0].task_id'],
      [[plan(many(taskCount + 1, (i) => task(i)))], 'blocks[0].tasks'],
      [[plan([task(0), task(0)])], 'blocks[0].tasks[1].task_id'],
      [[plan([{ type: 'task_card', ...task(0) }])], 'blocks[0].tasks[0]'],
      [[{ type: 'header', text: ' ' }], 'blocks[0].text'],
    ]
    for (const blocks of good) ok(await call('send_card', { blocks }))
    expect(calls).toHaveLength(good.length)
    for (const [blocks, path] of bad) expect(refusal(await call('send_card', { blocks })), path).toEqual(invalidAt(path))
    expect(calls).toHaveLength(good.length)
  })

  it('each text field the description says is Markdown is formatted, and no other', async () => {
    const { client, call, calls } = await open()
    const { description } = await described(client)
    expect(description).toContain('Markdown is rendered in section text and fields, context text, and task details and output.')
    const md = '**a**'
    const task = { task_id: md, title: md, status: 'pending', details: md, output: md }
    ok(await call('send_card', {
      blocks: [
        { type: 'header', text: md }, { type: 'section', text: md, fields: [md] }, { type: 'context', elements: [{ type: 'text', text: md }, { type: 'image', alt_text: md }] },
        { type: 'alert', text: md }, { type: 'container', title: md, subtitle: md, child_blocks: [{ type: 'header', text: md }] }, { type: 'task_card', ...task }, { type: 'plan', title: md, tasks: [task] },
      ],
    }))
    const t = { text: md, rich: parseCompose(md).rich }
    const done = { id: md, title: md, status: 'pending', details: t, output: t }
    expect((calls[0]?.[2] as { blocks: unknown }).blocks).toEqual([
      { kind: 'header', text: md }, { kind: 'section', text: t, fields: [t] }, { kind: 'context', items: [{ kind: 'text', ...t }, { kind: 'image', alt: md }] },
      { kind: 'alert', text: md, level: 'default' }, { kind: 'container', title: md, subtitle: md, collapsible: false, collapsed: false, blocks: [{ kind: 'header', text: md }] },
      { kind: 'task', task: done }, { kind: 'plan', title: md, tasks: [done] },
    ])
  })

  it('its example is three blocks that go out as they are', async () => {
    const { client, call, calls } = await open()
    const { description } = await described(client)
    const example = JSON.parse(description.slice(description.indexOf('Example of `blocks`:\n') + 'Example of `blocks`:\n'.length)) as unknown[]
    expect(example).toHaveLength(3)
    ok(await call('send_card', { blocks: example }))
    expect(calls).toHaveLength(1)
  })

  // The edit the core will write, with its Markdown and its two-byte characters, at exactly `bytes`.
  const sized = (bytes: number, text: string): unknown[] => {
    const make = (n: number, pad: number) => [
      { type: 'header', text: 'h'.repeat(1 + pad) },
      ...Array.from({ length: 9 }, () => ({ type: 'section', text: 'a'.repeat(2900) })),
      { type: 'section', text: `**é** ${'b'.repeat(n)}` },
    ]
    const size = (raw: unknown[]): number => {
      const read = cardBlocksOf(raw, true)
      if ('problem' in read) throw new Error('unexpected')
      return Buffer.byteLength(JSON.stringify(buildCardEditContent(text, read.blocks, CARD_EDIT_TARGET)))
    }
    // A character of the formatted section counts twice (plain and formatted), one of the header once.
    const left = bytes - size(make(1, 0))
    const raw = make(1 + Math.floor(left / 2), left % 2)
    expect(size(raw)).toBe(bytes)
    return raw
  }

  it.each(TOOLS)('%s: the two sizes, at the limit and one byte above', async (tool) => {
    const { client, call, calls } = await open()
    const { description, numbers } = await described(client)
    const [whole] = numbers(description, /takes at most (\d+) KiB/) as [number]
    const schema = JSON.stringify((await client.listTools()).tools.find((t) => t.name === tool)?.inputSchema)
    const [fallback] = numbers(schema, /for notifications, at most (\d+) KiB/) as [number]
    expect([whole * 1024, fallback * 1024]).toEqual([CARD_MAX_BYTES, CARD_FALLBACK_MAX_BYTES])
    ok(await call(tool, { blocks: sized(whole * 1024, 'Résumé'), text: 'Résumé' }))
    ok(await call(tool, { blocks: BLOCKS, text: 'é'.repeat(fallback * 512) }))
    expect(calls).toHaveLength(2)
    expect(refusal(await call(tool, { blocks: sized(whole * 1024 + 1, 'Résumé'), text: 'Résumé' }))).toEqual(tooLarge('blocks', whole * 1024 + 1, whole * 1024))
    expect(refusal(await call(tool, { blocks: BLOCKS, text: 'é'.repeat(fallback * 512) + 'x' }))).toEqual(tooLarge('text', fallback * 1024 + 1, fallback * 1024))
    // A text far over the limit is the same refusal, never cut.
    expect(refusal(await call(tool, { blocks: BLOCKS, text: 'x'.repeat(33 * 1024) }))).toEqual(tooLarge('text', 33 * 1024, fallback * 1024))
    expect(calls).toHaveLength(2)
  })
})
