import type { MentionGroupId, RichDoc, RichInline } from '../domain'
import { MENTION_GROUP_HANDLE, MENTION_GROUPS_MARKER, MENTION_GROUPS_MAX } from './product-events'

type GroupMark = { id: string; handle: string }
export const MENTION_GROUP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function readMentionGroupsMarker(content: Record<string, unknown>): GroupMark[] {
  const value = content[MENTION_GROUPS_MARKER]
  if (!Array.isArray(value)) return []
  const groups: GroupMark[] = []
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue
    const proto: unknown = Object.getPrototypeOf(entry)
    if (proto !== Object.prototype && proto !== null) continue
    const { id, handle } = entry as Record<string, unknown>
    if (typeof id !== 'string' || !MENTION_GROUP_UUID.test(id) || typeof handle !== 'string' || !MENTION_GROUP_HANDLE.test(handle)) continue
    if (groups.some((g) => g.id === id || g.handle === handle)) continue
    groups.push({ id, handle })
    if (groups.length === MENTION_GROUPS_MAX) break
  }
  return groups
}

function mapBlocks(doc: RichDoc, paragraph: (nodes: RichInline[], path: number[]) => RichInline[], parent: number[] = []): RichDoc {
  return doc.map((b, i) => {
    const path = [...parent, i]
    switch (b.t) {
      case 'p': return { ...b, children: paragraph(b.children, path) }
      case 'quote': return { ...b, children: mapBlocks(b.children, paragraph, path) }
      case 'ul':
      case 'ol': return { ...b, items: b.items.map((item, j) => mapBlocks(item, paragraph, [...path, j])) }
      case 'codeblock': return b
    }
  })
}

function visibleText(nodes: RichInline[]): string {
  return nodes.map((n) => {
    if (n.t === 'text' || n.t === 'code') return n.text
    if (n.t === 'mention') return '@' + ('ref' in n ? n.label : n.handle)
    return visibleText(n.children)
  }).join('')
}

// Offsets count all visible inline text. Only eligible text nodes go through the replacement.
function mapOccurrences(doc: RichDoc, replace: (handle: string) => RichInline | undefined): RichDoc {
  return mapBlocks(doc, (paragraph) => {
    const visible = visibleText(paragraph)
    let offset = 0
    const walk = (nodes: RichInline[]): RichInline[] => nodes.flatMap((n): RichInline[] => {
      if (n.t === 'strong' || n.t === 'em' || n.t === 'strike') return [{ ...n, children: walk(n.children) }]
      if (n.t !== 'text') {
        offset += visibleText([n]).length
        return [n]
      }
      const start = offset
      offset += n.text.length
      const split: RichInline[] = []
      let cursor = 0
      for (const match of n.text.matchAll(/@([a-z0-9-]{2,30})/g)) {
        const from = start + match.index
        const to = from + match[0].length
        // Take up to two UTF-16 units at each edge so surrogate pairs count as one character.
        const before = Array.from(visible.slice(Math.max(0, from - 2), from)).at(-1) ?? ''
        if (/^[\p{L}\p{N}]/u.test(before) || /^[\p{L}\p{N}-]/u.test(visible.slice(to, to + 2))) continue
        const node = replace(match[1]!)
        if (!node) continue
        if (cursor < match.index) split.push({ t: 'text', text: n.text.slice(cursor, match.index) })
        split.push(node)
        cursor = match.index + match[0].length
      }
      if (split.length === 0) return [n]
      if (cursor < n.text.length) split.push({ t: 'text', text: n.text.slice(cursor) })
      return split
    })
    return walk(paragraph)
  })
}

export function groupMentionHandles(doc: RichDoc, handles: Iterable<string>): Set<string> {
  const wanted = new Set(handles)
  const found = new Set<string>()
  mapOccurrences(doc, (handle) => {
    if (wanted.has(handle)) found.add(handle)
    return undefined
  })
  return found
}

export function splitGroupMentions(doc: RichDoc, groups: GroupMark[]): RichDoc | undefined {
  const byHandle = new Map(groups.map(({ id, handle }) => [handle, id as MentionGroupId]))
  let changed = false
  const split = mapOccurrences(doc, (handle) => {
    const group = byHandle.get(handle)
    if (group === undefined) return undefined
    changed = true
    return { t: 'mention', group, handle }
  })
  return changed ? split : undefined
}

type Mention = Extract<RichInline, { t: 'mention' }>

// Paths follow block, item and inline array indices. Replacing leaves keeps those paths stable.
export function mapRichMentions(doc: RichDoc, replace: (node: Mention, path: number[]) => RichInline): RichDoc {
  let changed = false
  const walk = (nodes: RichInline[], parent: number[]): RichInline[] => nodes.map((n, i) => {
    const path = [...parent, i]
    if (n.t === 'mention') {
      const next = replace(n, path)
      changed ||= next !== n
      return next
    }
    return 'children' in n ? { ...n, children: walk(n.children, path) } : n
  })
  const mapped = mapBlocks(doc, walk)
  return changed ? mapped : doc
}

export function flattenGroupMentions(doc: RichDoc): RichDoc {
  return mapRichMentions(doc, (n) => ({ t: 'text', text: '@' + ('ref' in n ? n.label : n.handle) }))
}
