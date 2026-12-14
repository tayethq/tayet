import { MatrixEvent } from 'matrix-js-sdk'
import { describe, expect, it } from 'vitest'
import type { MentionGroupId, RichDoc, RichInline, UserId } from '../src/domain'
import {
  anchorMentions, buildApprovalContent, buildEditContent, buildPanelContent, buildTextContent,
  editToMessage, eventToMessage, flattenGroupMentions, isInlineEmpty, readMentionsMark, richFromContent, type Ctx,
} from '../src/internal'

const key = 'io.tayet.mentions'
const user = '@ana:local'
const person = { user, label: 'Ana' }
const group = '01234567-abcd-4321-8abc-000000000001' as MentionGroupId
const groupEntry = { group, handle: 'backend' }
const legacy = { 'io.tayet.mention_groups': [{ id: group, handle: 'backend' }] }
const ctx: Ctx = { mode: 'strict', telemetry: { untranslated: () => {} }, isDm: () => false, myUserId: user }
const text = (value: string): RichInline => ({ t: 'text', text: value })
const ref = (ref: number, label = 'Ana'): RichInline => ({ t: 'mention', ref, label })
const p = (...children: RichInline[]): RichDoc => [{ t: 'p', children }]
const span = (i: number | string, body = '@Ana') => `<span data-tayet-mention="${i}">${body}</span>`
const event = (content: Record<string, unknown>) => new MatrixEvent({
  event_id: '$target', type: 'm.room.message', room_id: '!room:local', sender: '@sender:local',
  origin_server_ts: 1000, content: { msgtype: 'm.text', ...content },
})
const formatted = (html: string, entries: unknown = [person]) => ({
  body: 'fallback', format: 'org.matrix.custom.html', formatted_body: html, [key]: entries,
})
const read = (content: Record<string, unknown>) => eventToMessage(event(content), ctx)?.body

describe('structural mention anchors', () => {
  it('round-trips colliding group and person labels, typing and repetition in chip order', () => {
    const chips = [{ group }, { user: user as UserId }, { group }]
    const rich = p(text('@backend x'), ref(0, 'backend'), text(' '), ref(1, 'backend'), text(' '), ref(2, 'backend'))
    const anchored = anchorMentions(rich, chips, [{ id: group, name: 'Backend', handle: 'backend', description: null, active: true, members: [] }])
    const content = buildTextContent('@backend x@backend @backend @backend', anchored.rich, undefined, undefined, undefined, anchored.mark)
    expect(content).toHaveProperty([key], [groupEntry, { user, label: 'backend' }, groupEntry])
    expect(content.formatted_body).toBe(`<p>@backend x${span(0, '@backend')} ${span(1, '@backend')} ${span(2, '@backend')}</p>`)
    const pill = { t: 'mention', group, handle: 'backend' } as const
    expect(read(content)).toHaveProperty('rich', p(text('@backend x'), pill, text(' '), ref(1, 'backend'), text(' '), pill))
    expect(read(content)).not.toHaveProperty([key])
    expect(content).not.toHaveProperty(['io.tayet.mention_groups'])
    expect(richFromContent(content)).toEqual(flattenGroupMentions(p(text('@backend x'), pill, text(' '), ref(1, 'backend'), text(' '), pill)))
  })

  it('formats a chip-only message and leaves plain sends, edits, approvals and panels free of anchors', () => {
    const rich = p(ref(0))
    expect(isInlineEmpty([ref(0)])).toBe(false)
    expect(buildTextContent('@Ana', rich, undefined, undefined, undefined, [person]).formatted_body).toBe(`<p>${span(0)}</p>`)
    expect(JSON.stringify(buildTextContent('@Ana'))).toBe('{"msgtype":"m.text","body":"@Ana"}')
    for (const content of [buildEditContent('@Ana', rich, '$target'), buildApprovalContent('@Ana', rich, []), buildPanelContent('@Ana', rich, undefined, '$room')]) {
      const json = JSON.stringify(content)
      expect(json).toContain('@Ana')
      expect(json).not.toMatch(/data-tayet-mention|io\.tayet\.mentions/)
    }
  })

  it('keeps the 64th chip and degrades the 65th through readback', () => {
    const children = Array.from({ length: 65 }, (_, i) => ref(i))
    const anchored = anchorMentions(p(...children), children.map(() => ({ user: user as UserId })), [])
    const content = buildTextContent('@Ana'.repeat(65), anchored.rich, undefined, undefined, undefined, anchored.mark)
    expect(anchored.mark).toHaveLength(64)
    expect(content.formatted_body).toContain(span(63))
    expect(content.formatted_body).not.toContain(span(64))
    expect(read(content)).toHaveProperty('rich', p(...children.slice(0, 64), text('@Ana')))
  })

  it('rejects invalid entries without renumbering and refuses oversized or non-array marks', () => {
    const invalid = [Object.create({ user, label: 'Ana' }), { ...person, ...groupEntry }, { ...person, at: 0 },
      { user: 'ana', label: 'Ana' }, { user, label: '' }, { user, label: 'x'.repeat(257) },
      { group: group.toUpperCase(), handle: 'backend' }, { group, handle: 'Backend' }]
    for (const entry of invalid) {
      expect(read(formatted(`<p>${span(0)}${span(1)}</p>`, [entry, person]))).toHaveProperty('rich', p(text('@Ana'), ref(1)))
    }
    expect(readMentionsMark({ [key]: {} })).toEqual([])
    expect(readMentionsMark({ [key]: Array.from({ length: 65 }, () => person) })).toEqual([])
  })

  it.each([
    span('01'), span('-1'), span('64'), span('x'), span(0, '@Another'),
    '<span data-tayet-mention="0" title="">@Ana</span>',
    '<span data-tayet-mention="0" data-tayet-mention="0">@Ana</span>',
    '<span data-tayet-mention="0" constructor>@Ana</span>',
    '<span data-tayet-mention="0" 123>@Ana</span>',
    span(0, '<strong>@Ana</strong>'), span(0, '<u>@Ana</u>'), span(0, span(0)),
    `<a href="https://example.com">${span(0)}</a>`, `<a href="unsafe">${span(0)}</a>`,
    `<code>${span(0)}</code>`, `<pre><code>${span(0)}</code></pre>`, `<u><pre>${span(0)}</pre></u>`,
  ])('leaves an invalid or ineligible anchor unconsumed (%s)', (html) => {
    const body = read(formatted(`<p>${html}</p><p>${span(0)}${span(0)}</p>`))
    expect(body).toMatchObject({ rich: [expect.anything(), ...p(ref(0), text('@Ana'))] })
    const rich = (body as { rich: RichDoc }).rich
    expect(JSON.stringify(rich[0])).not.toContain('"mention"')
  })

  it('handles typed names, accents, equal labels, adjacent text, lists and quotes by position', () => {
    const body = read(formatted(
      `<blockquote><p>@Ana ${span(0)} @Ana</p></blockquote><ul><li><p>${span(1)} ${span(2, '@Élia')}end ${span(3, '@Ana  Maria')}</p></li></ul>`,
      [person, { user: '@another:local', label: 'Ana' }, { user, label: 'Élia' }, { user, label: 'Ana  Maria' }],
    ))
    expect(body).toHaveProperty('rich', [
      { t: 'quote', children: p(text('@Ana '), ref(0), text(' @Ana')) },
      { t: 'ul', items: [p(ref(1), text(' '), ref(2, 'Élia'), text('end '), text('@Ana Maria'))] },
    ])
  })

  it('drops the over-depth passage and falls back to the plain body when no rich survives', () => {
    const deep = '<blockquote>'.repeat(102) + `<p>${span(0)}</p>` + '</blockquote>'.repeat(102)
    expect(read(formatted('<p>kept</p>' + deep))).toHaveProperty('rich', p(text('kept')))
    expect(read(formatted(deep))).toEqual({ kind: 'text', text: 'fallback' })
  })

  it('edits of anchored messages lose all pills, with legacy reads left intact', () => {
    const original = event({ ...legacy, ...formatted(`<p>${span(0, '@backend')}</p>`, [groupEntry]) })
    expect(read({ ...legacy, ...formatted('<p>@backend</p>', []) })).toHaveProperty('rich', p(text('@backend')))
    for (const body of ['@backend', '', '@backend ops @Ana']) {
      const edit = event(buildEditContent(body, undefined, '$target'))
      expect(editToMessage(edit, '$target', ctx, original).body).toEqual({ kind: 'text', text: body })
    }
    const edit = event(buildEditContent('@backend', undefined, '$target'))
    expect(editToMessage(edit, '$target', ctx, event({ body: '@backend', ...legacy })).body)
      .toHaveProperty('rich', p({ t: 'mention', ...groupEntry }))
    const editedAnchor = event({ 'm.new_content': { msgtype: 'm.text', ...formatted(`<p>${span(0)}</p>`) } })
    expect(editToMessage(editedAnchor, '$target', ctx, original).body).toHaveProperty('rich', p(text('@Ana')))
  })
})
