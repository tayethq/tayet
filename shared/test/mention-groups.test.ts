import { describe, expect, it } from 'vitest'
import type { MentionGroupId, RichDoc, RichInline } from '../src'
import { flattenGroupMentions, groupMentionHandles, readMentionGroupsMarker, splitGroupMentions } from '../src/internal'

const id = (n: number) => `01234567-abcd-4321-8abc-${String(n).padStart(12, '0')}`
const backend = { id: id(1), handle: 'backend' }
const ops = { id: id(2), handle: 'ops' }
const mark = 'io.tayet.mention_groups'
const text = (value: string): RichInline => ({ t: 'text', text: value })
const para = (...children: RichInline[]): RichDoc => [{ t: 'p', children }]

describe('group mention marker', () => {
  it('keeps the first twenty valid, unique entries in order', () => {
    const valid = Array.from({ length: 24 }, (_, i) => ({ id: id(i + 3), handle: `group-${i}` }))
    expect(readMentionGroupsMarker({ [mark]: null })).toEqual([])
    expect(readMentionGroupsMarker({ [mark]: [
      null, 1, [], { ...backend, id: '@user:local' }, { ...backend, id: id(1).toUpperCase() },
      { ...backend, handle: 'Backend' }, backend, { ...ops, id: backend.id },
      { ...ops, handle: backend.handle }, ops, ...valid,
    ] })).toEqual([backend, ops, ...valid.slice(0, 18)])
  })
})

describe('visible group mentions', () => {
  it.each(['@backend', '(@backend)', '𐀀 @backend', '🙂@backend!'])('finds %s', (value) => {
    expect(groupMentionHandles(para(text(value)), [backend.handle])).toEqual(new Set(['backend']))
  })
  it.each(['x@backend', '𐀀@backend', '@backend-', '@backendz', '@backendX', '@backendé', '@backend𐀀', '@backends'])('rejects %s', (value) => {
    expect(groupMentionHandles(para(text(value)), [backend.handle])).toEqual(new Set())
  })
  it('reads the boundaries across formatting, but requires a full occurrence in one text node', () => {
    const strong: RichInline = { t: 'strong', children: [text('end')] }
    const code: RichInline = { t: 'code', text: '@backend' }
    expect(splitGroupMentions(para(text('@back'), strong, text(' '), code), [backend])).toBeUndefined()
    expect(splitGroupMentions(para(text('@backend'), strong), [backend])).toBeUndefined()
    expect(splitGroupMentions(para({ ...strong, children: [text('x')] }, text('@backend')), [backend])).toBeUndefined()
  })
  it('splits two occurrences and walks formatting and nested blocks without touching code or links', () => {
    const strong: RichInline = { t: 'strong', children: [text('@ops')] }
    const code: RichInline = { t: 'code', text: '@backend' }
    const link: RichInline = { t: 'link', href: 'https://example.com', children: [text('@ops')] }
    const block = { t: 'codeblock' as const, text: '@backend' }
    const doc: RichDoc = [{ t: 'quote', children: [{ t: 'ol', items: [para(text('@backend/'), strong, text(' @backend '), code, link)] }, block] }]
    const mention: RichInline = { t: 'mention', group: backend.id as MentionGroupId, handle: backend.handle }
    const split = splitGroupMentions(doc, [backend, ops])!
    expect(split).toEqual([{ t: 'quote', children: [{ t: 'ol', items: [para(
      mention, text('/'), { ...strong, children: [{ t: 'mention', group: ops.id as MentionGroupId, handle: 'ops' }] },
      text(' '), mention, text(' '), code, link,
    )] }, block] }])
    expect(flattenGroupMentions(split)).toEqual([{ t: 'quote', children: [{ t: 'ol', items: [para(
      text('@backend'), text('/'), strong, text(' '), text('@backend'), text(' '), code, link,
    )] }, block] }])
    expect(flattenGroupMentions(doc)).toBe(doc)
  })
})
