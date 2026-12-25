import { MatrixEvent, type IEvent } from 'matrix-js-sdk'
import { expect, it, vi } from 'vitest'
import { APPROVAL_BLOCK, APPROVAL_MSGTYPE, editToMessage, eventToMessage, type Ctx } from '../src/internal'

const AGENT = '@a-abcdefghijkm:tayet.local'
const TARGET = '$card'
const OPTIONS = [{ id: 'ok', label: 'OK' }]
const ctx: Ctx = { mode: 'strict', isDm: () => false, telemetry: { untranslated: () => {} } }
const content = (body = 'Original', block = {}) => ({
  msgtype: APPROVAL_MSGTYPE, body, [APPROVAL_BLOCK]: { options: OPTIONS, ...block },
})
const edit = (next: Record<string, unknown>, id = '$edit', at = 2000): MatrixEvent => new MatrixEvent({
  type: 'm.room.message', event_id: id, sender: AGENT, origin_server_ts: at,
  content: { 'm.new_content': next, 'm.relates_to': { rel_type: 'm.replace', event_id: TARGET } },
})
const card = (original: Record<string, unknown>, replacement?: MatrixEvent): MatrixEvent => {
  const event = new MatrixEvent({
    type: 'm.room.message', event_id: TARGET, sender: AGENT, origin_server_ts: 1000, content: original,
    ...(replacement && { unsigned: { 'm.relations': { 'm.replace': replacement.event } } }),
  })
  if (replacement) event.makeReplaced(replacement)
  return event
}
const original = content('Original', { blocks: [{ type: 'header', text: 'First' }] })

it.each([
  ['text', { ...original, body: 'Changed' }],
  ['format', { ...original, format: 'org.matrix.custom.html' }],
  ['formatted body', { ...original, formatted_body: '<b>Original</b>' }],
  ['blocks', content('Original', { blocks: [{ type: 'header', text: 'Second' }] })],
] as const)('marks an approval when only its %s changes', (_field, next) => {
  const replacement = edit(next)
  const target = card(original, replacement)
  expect(eventToMessage(target, ctx)?.body).toMatchObject({ kind: 'approval', changedAt: 2000 })
  expect(editToMessage(replacement, TARGET, ctx, target).body).toMatchObject({ changedAt: 2000 })
})

it('ignores unchanged content, metadata, and object key order', () => {
  const replacement = edit({
    ...content('Original', { blocks: [{ text: 'First', type: 'header' }], needed: 2 }),
    'm.mentions': { user_ids: [AGENT] },
  })
  const target = card(original, replacement)
  expect(eventToMessage(target, ctx)?.body).not.toHaveProperty('changedAt')
  expect(editToMessage(replacement, TARGET, ctx, target).body).not.toHaveProperty('changedAt')
})

it('clears the mark when the newest edit restores the original', () => {
  const changed = edit({ ...original, body: 'Second version' })
  const reverted = edit(original, '$revert', 3000)
  const target = card(original, changed)
  expect(eventToMessage(target, { ...ctx, editsFor: () => [changed, reverted] })?.body).not.toHaveProperty('changedAt')
  expect(editToMessage(reverted, TARGET, ctx, target).body).not.toHaveProperty('changedAt')
})

it.each(['Original', 'Changed'])('closing with body %s clears the mark', (body) => {
  const replacement = edit(content(body, { closed: true }))
  const target = card(content(), replacement)
  const waiting = { ...ctx, unreadableEditAt: () => 3000 }
  expect(eventToMessage(target, waiting)?.body).not.toHaveProperty('changedAt')
  expect(editToMessage(replacement, TARGET, waiting, target).body).not.toHaveProperty('changedAt')
})

it('never marks a request born closed', () => {
  expect(eventToMessage(card(content('Original', { closed: true }), edit(content('Changed'))), ctx)?.body)
    .not.toHaveProperty('changedAt')
})

const unreadable = (sender = AGENT) => new MatrixEvent({
  ...edit(content()).event, sender, type: 'm.room.encrypted',
  content: { 'm.relates_to': { rel_type: 'm.replace', event_id: TARGET } },
} as Partial<IEvent>)

it.each([false, true])('marks an author replacement before it is readable (failed: %s)', (failed) => {
  const replacement = unreadable()
  if (failed) vi.spyOn(replacement, 'isDecryptionFailure').mockReturnValue(true)
  const target = card(content(), replacement)
  expect(eventToMessage(target, ctx)?.body).toMatchObject({ text: 'Original', changedAt: 2000 })
  expect(eventToMessage(target, { ...ctx, unreadableEditAt: () => 3000 })?.body).toMatchObject({ changedAt: 3000 })
})

it('ignores foreign and redacted unreadable replacements', () => {
  const foreign = card(content(), unreadable('@other:tayet.local'))
  const deleted = unreadable()
  vi.spyOn(deleted, 'isRedacted').mockReturnValue(true)
  expect(eventToMessage(foreign, ctx)?.body).not.toHaveProperty('changedAt')
  expect(eventToMessage(card(content(), deleted), ctx)?.body).not.toHaveProperty('changedAt')
})

it('preserves the close instant when a newer bundled edit cannot be read', () => {
  const closing = edit(content('Closed', { closed: true }), '$close', 1500)
  const target = card(content(), unreadable())
  const approvalStateFor = vi.fn<NonNullable<Ctx['approvalStateFor']>>(() => ({ kind: 'closed' }))
  const translated = eventToMessage(target, { ...ctx, approvalStateFor, editsFor: () => [closing] })

  expect(translated?.body).toMatchObject({ kind: 'approval', text: 'Closed', state: { kind: 'closed' } })
  expect(translated?.body).not.toHaveProperty('changedAt')
  expect(approvalStateFor.mock.calls[0]?.[1].closedAt).toBe(2000)
})

it.each([[1500, 2000], [3000, 3000]])('uses the later of the port (%i) and the readable change', (waiting, expected) => {
  const replacement = edit(content('Changed'))
  const target = card(content(), replacement)
  const context = { ...ctx, unreadableEditAt: () => waiting }
  expect(eventToMessage(target, context)?.body).toMatchObject({ changedAt: expected })
  expect(editToMessage(replacement, TARGET, context, target).body).toMatchObject({ changedAt: expected })
})

it('preserves the exact body of an unedited request', () => {
  expect(eventToMessage(card(content()), ctx)?.body).toEqual({
    kind: 'approval', text: 'Original', options: OPTIONS, state: { kind: 'open' },
  })
})

it('ignores a stale unreadable copy even when a different readable edit wins', () => {
  const replacement = unreadable()
  const readableCopy = edit(content('First edit'))
  const restored = edit(content(), '$restore', 3000)
  const target = card(content(), replacement)
  expect(eventToMessage(target, { ...ctx, editsFor: () => [readableCopy, restored] })?.body)
    .not.toHaveProperty('changedAt')
})
