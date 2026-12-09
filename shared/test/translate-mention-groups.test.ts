import { MatrixEvent } from 'matrix-js-sdk'
import { expect, it } from 'vitest'
import { editToMessage, eventToMessage, type Ctx } from '../src/internal'

const id = '01234567-abcd-4321-8abc-000000000001'
const mark = { 'io.tayet.mention_groups': [{ id, handle: 'backend' }] }
const node = { t: 'mention', group: id, handle: 'backend' }
const ctx: Ctx = { mode: 'strict', telemetry: { untranslated: () => {} }, isDm: () => false, myUserId: '@me:local' }
const event = (content: Record<string, unknown>) => new MatrixEvent({
  event_id: '$target', type: 'm.room.message', room_id: '!room:local', sender: '@sender:local',
  origin_server_ts: 1000, content: { msgtype: 'm.text', ...content },
})
const edit = (body: string) => event({ 'm.new_content': { msgtype: 'm.text', body } })

it('builds one paragraph preserving newlines and the existing mention highlight', () => {
  const message = eventToMessage(event({ ...mark, body: 'hi\n@backend', 'm.mentions': { user_ids: ['@me:local'] } }), ctx)
  expect(message?.body).toEqual({ kind: 'text', text: 'hi\n@backend', rich: [{ t: 'p', children: [{ t: 'text', text: 'hi\n' }, node] }] })
  expect(message?.mentionsMe).toBe(true)
})

it('preserves plain bodies with an absent mark or absent occurrence', () => {
  expect(eventToMessage(event({ body: '@backend' }), ctx)?.body).toEqual({ kind: 'text', text: '@backend' })
  expect(eventToMessage(event({ ...mark, body: '@backendX' }), ctx)?.body).toEqual({ kind: 'text', text: '@backendX' })
})

it('crosses the target mark with the new text without carrying the old highlight', () => {
  const original = event({ ...mark, body: '@backend', 'm.mentions': { user_ids: ['@me:local'] } })
  expect(editToMessage(edit('@backend'), '$target', ctx, original)).toMatchObject({
    body: { rich: [{ t: 'p', children: [node] }] }, mentionsMe: false,
  })
  expect(editToMessage(edit('removed'), '$target', ctx, original).body).toEqual({ kind: 'text', text: 'removed' })
  expect(editToMessage(edit('@backend'), '$target', ctx).body).toEqual({ kind: 'text', text: '@backend' })
  expect(editToMessage(edit('@backend'), '$target', ctx, undefined, mark).body).toMatchObject({
    rich: [{ t: 'p', children: [node] }],
  })
})

it('splits the formatted body and ignores a marker introduced by replacement content', () => {
  const original = event({ ...mark, body: '@backend', format: 'org.matrix.custom.html', formatted_body: '<p><strong>@backend</strong></p>' })
  expect(eventToMessage(original, ctx)?.body).toMatchObject({
    rich: [{ t: 'p', children: [{ t: 'strong', children: [node] }] }],
  })
  const replacement = event({ 'm.new_content': { msgtype: 'm.text', body: '@backend', ...mark } })
  expect(editToMessage(replacement, '$target', ctx, event({ body: 'previous' })).body).toEqual({
    kind: 'text', text: '@backend',
  })
})
