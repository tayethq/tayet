import type { MentionGroupId, RichDoc, UserId } from '../domain'
import { flattenGroupMentions, groupMentionHandles, mapRichMentions, MENTION_GROUP_UUID } from './mention-groups'
import { MENTION_GROUP_HANDLE, MENTION_GROUPS_MAX, MENTIONS_MARKER, MENTIONS_MAX } from './product-events'
import { userIdToRaw } from './protocol-ids'
import type { MentionAnchor } from './rich-text'

export type MentionMark = { user: string; label: string } | { group: string; handle: string }

const validUser = (id: string) => id.length <= 255 && /^@[^:\s]+:\S+$/.test(id)
const validLabel = (label: string) => label.length > 0 && label.length <= 256

export function readMentionsMark(content: Record<string, unknown>): Array<MentionMark | undefined> {
  const value = content[MENTIONS_MARKER]
  if (!Array.isArray(value) || value.length > MENTIONS_MAX) return []
  return (value as unknown[]).map((entry) => {
    if (entry === null || typeof entry !== 'object') return undefined
    const proto: unknown = Object.getPrototypeOf(entry)
    if (proto !== Object.prototype && proto !== null) return undefined
    const keys = Reflect.ownKeys(entry)
    const { user, label, group, handle } = entry as Record<string, unknown>
    if (keys.length !== 2) return undefined
    if (keys.includes('user') && keys.includes('label') && typeof user === 'string' && validUser(user) &&
        typeof label === 'string' && validLabel(label)) return { user, label }
    if (keys.includes('group') && keys.includes('handle') && typeof group === 'string' && MENTION_GROUP_UUID.test(group) &&
        typeof handle === 'string' && MENTION_GROUP_HANDLE.test(handle)) return { group, handle }
    return undefined
  })
}

export function mentionAnchorOf(content: Record<string, unknown>): MentionAnchor {
  const entries = readMentionsMark(content)
  const used = new Set<number>()
  return (ref, text) => {
    const entry = entries[ref]
    if (entry === undefined || used.has(ref) || text !== '@' + ('user' in entry ? entry.label : entry.handle)) return undefined
    used.add(ref)
    return 'user' in entry
      ? { t: 'mention', ref, label: entry.label }
      : { t: 'mention', group: entry.group as MentionGroupId, handle: entry.handle }
  }
}

export function anchorMentions<Group extends { id: MentionGroupId; active: boolean; handle: string }>(
  doc: RichDoc | undefined,
  chips: readonly ({ user: UserId } | { group: MentionGroupId })[] | undefined,
  groups: readonly Group[],
) {
  const mark: MentionMark[] | undefined = chips?.length ? [] : undefined
  const kept = new Map<MentionGroupId, Group>()
  if (!doc || !chips || !mark) return { rich: doc && flattenGroupMentions(doc), mark, kept }

  const listed = new Map(groups.filter((g) => g.active).map((g) => [g.id, g]))
  const handles = listed.size > 0
    ? groupMentionHandles(flattenGroupMentions(doc), [...listed.values()].map((g) => g.handle))
    : new Set<string>()
  const used = new Set<number>()
  const rich = mapRichMentions(doc, (node) => {
    const label = 'ref' in node ? node.label : node.handle
    const fallback = { t: 'text' as const, text: '@' + label }
    if (!('ref' in node) || !Number.isInteger(node.ref) || used.has(node.ref) || mark.length >= MENTIONS_MAX) return fallback
    const chip = chips[node.ref]
    if (!chip) return fallback
    if ('group' in chip) {
      const group = listed.get(chip.group)
      if (!group || label !== group.handle || !handles.has(label) || !MENTION_GROUP_UUID.test(group.id) ||
          (!kept.has(group.id) && kept.size >= MENTION_GROUPS_MAX)) return fallback
      kept.set(group.id, group)
      mark.push({ group: group.id, handle: label })
    } else {
      const user = userIdToRaw(chip.user)
      if (!validUser(user) || !validLabel(label)) return fallback
      mark.push({ user, label })
    }
    used.add(node.ref)
    return { t: 'mention', ref: mark.length - 1, label }
  })
  return { rich, mark, kept }
}
