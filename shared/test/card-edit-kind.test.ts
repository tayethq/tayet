import { MatrixEvent, type IEvent } from 'matrix-js-sdk'
import { expect, it } from 'vitest'
import { displayedEdit, editKindMatches, latestEdit } from '../src/internal'

const sender = '@a-abcdefgh2345:example.org'
const content = (msgtype: string) => ({ msgtype, body: 'Original' })
const original = (msgtype: string, bundled?: Partial<IEvent>) => new MatrixEvent({
  event_id: '$target', sender, type: 'm.room.message', origin_server_ts: 1, content: content(msgtype),
  ...(bundled && { unsigned: { 'm.relations': { 'm.replace': bundled } } }),
})
const edit = (msgtype: string, ts = 9, type = 'm.room.message'): Partial<IEvent> => ({
  event_id: '$edit' + ts, sender, type, origin_server_ts: ts,
  content: { 'm.relates_to': { rel_type: 'm.replace', event_id: '$target' }, 'm.new_content': { msgtype, body: 'Edited' } },
})

it.each([
  ['io.tayet.card', 'm.text'],
  ['m.text', 'io.tayet.card'],
  ['io.tayet.card', 'io.tayet.approval'],
])('ignores a change from %s to %s in the bundle, applied edit and candidates', (before, after) => {
  const raw = edit(after)
  const ev = original(before, raw)
  const rejected = new MatrixEvent(raw)
  const eligible = new MatrixEvent(edit(before, 3))
  expect(editKindMatches(rejected.getContent()['m.new_content'], ev.getOriginalContent())).toBe(false)
  expect(latestEdit(sender, '$target', [eligible, rejected], ev.getOriginalContent())).toBe(eligible)
  expect(latestEdit(sender, '$target', [eligible, rejected], undefined)).toBe(rejected)
  expect(displayedEdit(ev)).toEqual({ content: content(before), editedAt: undefined })
  ev.makeReplaced(rejected)
  expect(displayedEdit(ev)).toEqual({ content: content(before), editedAt: undefined })
  expect(displayedEdit(ev, () => [eligible, rejected])).toEqual({ content: { msgtype: before, body: 'Edited' }, editedAt: 3 })
})

it('keeps an unreadable author bundle date and permits transitions among non-card kinds', () => {
  const ev = original('io.tayet.card', edit('m.text', 9, 'm.room.encrypted'))
  expect(displayedEdit(ev)).toEqual({ content: content('io.tayet.card'), editedAt: 9 })
  for (const type of ['m.text', 'm.file', 'io.tayet.approval']) {
    expect(editKindMatches(content(type), content('m.image'))).toBe(true)
  }
})

it('drops the date of an encrypted bundle once its applied replacement reads as a different kind', async () => {
  const raw = edit('m.text', 9, 'm.room.encrypted')
  const ev = original('io.tayet.card', raw)
  const replacing = new MatrixEvent(raw)
  await replacing.attemptDecryption({
    decryptEvent: async () => ({ clearEvent: edit('m.text') }),
  } as never)
  expect(replacing.getType()).toBe('m.room.message')
  ev.makeReplaced(replacing)
  expect(displayedEdit(ev)).toEqual({ content: content('io.tayet.card'), editedAt: undefined })
})
