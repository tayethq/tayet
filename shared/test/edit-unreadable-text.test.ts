import { MatrixEvent } from 'matrix-js-sdk'
import { expect, it, vi } from 'vitest'
import { eventToMessage, type Ctx } from '../src/internal'

const AUTHOR = '@author:tayet.local'
const ctx: Ctx = { mode: 'strict', isDm: () => false, telemetry: { untranslated: () => {} } }

it('uses the original text while the applied server bundle cannot be read', () => {
  const replacement = new MatrixEvent({
    type: 'm.room.encrypted', sender: AUTHOR, event_id: '$edit', origin_server_ts: 2000,
    content: { 'm.relates_to': { rel_type: 'm.replace', event_id: '$target' } },
  })
  const target = new MatrixEvent({
    type: 'm.room.message', sender: AUTHOR, event_id: '$target', origin_server_ts: 1000,
    content: { msgtype: 'm.text', body: 'Original' },
    unsigned: { 'm.relations': { 'm.replace': replacement.event } },
  })
  target.makeReplaced(replacement)
  const failure = vi.spyOn(replacement, 'isDecryptionFailure')
  expect(eventToMessage(target, ctx)).toMatchObject({ body: { kind: 'text', text: 'Original' }, editedAt: 2000 })
  failure.mockReturnValue(true)
  expect(eventToMessage(target, ctx)).toMatchObject({ body: { kind: 'text', text: 'Original' }, editedAt: 2000 })
  failure.mockReturnValue(false)
  Object.assign(replacement, { clearEvent: {
    type: 'm.room.message', content: { 'm.new_content': { msgtype: 'm.text', body: 'Edited' } },
  } })
  expect(eventToMessage(target, ctx)).toMatchObject({ body: { kind: 'text', text: 'Edited' }, editedAt: 2000 })
  const foreign = new MatrixEvent({ ...replacement.event, sender: '@other:tayet.local' })
  target.makeReplaced(foreign)
  target.setUnsigned({ 'm.relations': { 'm.replace': foreign.event } })
  expect(eventToMessage(target, ctx)).toMatchObject({ body: { kind: 'text', text: 'Original' }, editedAt: undefined })
})
