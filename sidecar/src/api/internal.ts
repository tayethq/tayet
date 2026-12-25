import type { ApiMessage } from './contract'

// Plain data so the mark survives cursor and cache copies. Strip it at message-bearing API exits.
export type SlackPersonMark = { path: number[]; mention: number }
export type MarkedMessage = ApiMessage & {
  groupMention?: true
  mentionsKey?: true
  slackPersons?: SlackPersonMark[]
  // A card, or an approval request stored with blocks, whose blocks cannot be read: `text` is its fallback.
  blocksUnread?: true
}

// Whether `text` is only the fallback of a structured content, with its blocks beside it or unreadable.
export const isFallbackText = (message: ApiMessage): boolean =>
  message.blocks !== undefined || (Object.hasOwn(message, 'blocksUnread') && (message as MarkedMessage).blocksUnread === true)

export function slackMentionMode(message: ApiMessage): boolean | readonly SlackPersonMark[] {
  const marked = message as MarkedMessage
  return Object.hasOwn(marked, 'mentionsKey') && marked.mentionsKey === true
    ? marked.slackPersons ?? []
    : hasGroupMention(message)
}

const INTERNAL_KEYS = ['groupMention', 'mentionsKey', 'slackPersons', 'blocksUnread']

export function hasGroupMention(message: ApiMessage): boolean {
  return Object.hasOwn(message, 'groupMention') && (message as MarkedMessage).groupMention === true
}

export function dropInternal<T>(value: T): T {
  if (Array.isArray(value)) {
    const items = value.map(dropInternal)
    return (INTERNAL_KEYS.some((key) => Object.hasOwn(value, key)) || items.some((item, i) => !Object.is(item, value[i])) ? items : value) as T
  }
  if (value === null || typeof value !== 'object') return value
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value

  const record = value as Record<string, unknown>
  let copy: Record<string, unknown> | undefined
  for (const [key, child] of Object.entries(record)) {
    if (INTERNAL_KEYS.includes(key)) {
      copy ??= { ...record }
      delete copy[key]
    } else {
      const clean = dropInternal(child)
      if (!Object.is(clean, child)) {
        copy ??= { ...record }
        copy[key] = clean
      }
    }
  }
  return (copy ?? value) as T
}
