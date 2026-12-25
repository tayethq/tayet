import { MatrixEvent } from 'matrix-js-sdk'
import { expect, it } from 'vitest'
import { UntranslatableConceptError } from '../src'
import { editToMessage, eventToMessage, type Ctx } from '../src/internal'

const agent = '@a-abcdefgh2345:example.org'
const person = '@person:example.org'
const header = { type: 'header', text: 'Heading' }
const ctx: Ctx = { mode: 'strict', isDm: () => false, telemetry: { untranslated: () => {} } }
const card = (blocks: unknown, body: unknown = 'Whole fallback') => ({
  msgtype: 'io.tayet.card', body, 'io.tayet.card': { blocks },
})
const approval = (blocks: unknown, label = 'Original', closed = false) => ({
  msgtype: 'io.tayet.approval', body: 'Request',
  'io.tayet.approval': { options: [{ id: 'ok', label }], blocks, ...(closed && { closed }) },
})
const event = (content: Record<string, unknown>, sender = agent, id = '$target') =>
  new MatrixEvent({ type: 'm.room.message', event_id: id, sender, room_id: '!room:example.org', origin_server_ts: id === '$target' ? 100 : 200, content })
const edit = (content: Record<string, unknown>) => event({
  msgtype: content.msgtype, 'm.new_content': content, 'm.relates_to': { rel_type: 'm.replace', event_id: '$target' },
}, agent, '$edit')
const read = (content: Record<string, unknown>) => eventToMessage(event(content), ctx)?.body

it('reads an agent card and strips a reply fallback', () => {
  const content = { ...card([header], '> Quoted\n\nWhole fallback'), 'm.relates_to': { 'm.in_reply_to': { event_id: '$quoted' } } }
  expect(read(content)).toEqual({ kind: 'card', text: 'Whole fallback', blocks: [{ kind: 'header', text: 'Heading' }] })
  expect(() => eventToMessage(event(content, person), ctx)).toThrow(UntranslatableConceptError)
  expect(eventToMessage(event(content, person), { ...ctx, mode: 'lenient' })?.body.kind).toBe('unsupported')
})

it.each([[{ type: 'unknown' }], [], [{}]])('uses the whole fallback for invalid blocks %#', (...blocks) => {
  expect(read(card(blocks))).toEqual({ kind: 'card', text: 'Whole fallback' })
})

it('generates a missing or blank fallback only when the blocks are valid', () => {
  for (const body of [null, ' \n ']) {
    expect(read(card([header], body))).toMatchObject({ kind: 'card', text: 'Heading' })
    expect(() => read(card([], body))).toThrow(UntranslatableConceptError)
    expect(eventToMessage(event(card([], body)), { ...ctx, mode: 'lenient' })?.body.kind).toBe('unsupported')
  }
  const { body: _body, ...missingBody } = card([header])
  expect(read(missingBody)).toMatchObject({ kind: 'card', text: 'Heading' })
})

const field = (formatted_body: string, text = 'Field') => ({ text, format: 'org.matrix.custom.html', formatted_body })

it('sanitizes every rich field before it crosses into the domain', () => {
  const rich = field('<script>hidden</script><p onerror="bad">safe <a href="javascript:bad">label</a></p>')
  expect(read(card([{ type: 'section', fields: [rich] }]))).toMatchObject({ blocks: [{ fields: [{
    text: 'Field', rich: [{ t: 'p', children: [{ t: 'text', text: 'safe ' }, { t: 'text', text: 'label' }] }],
  }] }] })
})

it('shares one mention anchor across fields and turns pills into text after an edit', () => {
  const mention = field('<p><span data-tayet-mention="0">@Bob</span></p>', '@Bob')
  const content = card([{ type: 'section', fields: [mention, mention] }])
  const marked = { ...content, 'io.tayet.mentions': [{ user: '@bob:example.org', label: 'Bob' }] }
  const original = event(marked)
  const mentions = (body: unknown) => JSON.stringify(body).match(/"t":"mention"/g)?.length ?? 0
  expect(mentions(read(content))).toBe(0)
  expect(mentions(eventToMessage(original, ctx)?.body)).toBe(1)
  const updated = edit(marked)
  original.makeReplaced(updated)
  expect(mentions(eventToMessage(original, ctx)?.body)).toBe(0)
  expect(eventToMessage(updated, ctx)).toBeNull()
  expect(editToMessage(updated, '$target', ctx).body.kind).toBe('card')
  expect(() => editToMessage(edit(approval([header])), '$target', ctx)).toThrow(UntranslatableConceptError)
})

it('reads approval blocks from the displayed version and preserves the original options', () => {
  const original = event(approval([header]))
  expect(eventToMessage(original, ctx)?.body).toMatchObject({ kind: 'approval', blocks: [{ text: 'Heading' }] })
  expect(read(approval([]))).not.toHaveProperty('blocks')
  original.makeReplaced(edit(approval([{ ...header, text: 'Edited' }], 'Changed')))
  expect(eventToMessage(original, ctx)?.body).toMatchObject({
    kind: 'approval', options: [{ id: 'ok', label: 'Original' }], blocks: [{ text: 'Edited' }], state: { kind: 'open' },
  })
  original.makeReplaced(edit(approval([{ ...header, text: 'Closed' }], 'Changed', true)))
  expect(eventToMessage(original, ctx)?.body).toMatchObject({ blocks: [{ text: 'Closed' }], state: { kind: 'closed' } })
})
