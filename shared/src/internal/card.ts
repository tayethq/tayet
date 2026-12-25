import type { CardBlock, CardInnerBlock, CardTask, CardText } from '../domain'
import { APPROVAL_BLOCK, APPROVAL_MSGTYPE, CARD_BLOCK } from './product-events'
import { isHtmlFormat, richFromContent, richTextContent, type MentionAnchor } from './rich-text'

export const CARD_MAX_BYTES = 32 * 1024
export const CARD_FALLBACK_MAX_BYTES = 4 * 1024
export const CARD_MAX_BLOCKS = 50

export type CardProblem =
  | { code: 'invalid'; path: string }
  | { code: 'too_large'; bytes: number; max: number }
  | { code: 'fallback_too_large'; bytes: number; max: number }

type RecordValue = Record<string, unknown>
const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const encoder = new TextEncoder()
const bytesOf = (text: string) => encoder.encode(text).length

class InvalidBlock {
  constructor(readonly path: string) {}
}

function invalid(path: string): never {
  throw new InvalidBlock(path)
}

function knownKeys(value: RecordValue, path: string, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid(path)
}

function textOf(value: unknown, path: string, max = Infinity): string {
  if (typeof value !== 'string' || !value.trim() || (max !== Infinity && [...value].length > max)) invalid(path)
  return value
}

function optional<T>(
  value: RecordValue, key: string, path: string, read: (raw: unknown, path: string) => T,
): T | undefined {
  return Object.hasOwn(value, key) ? read(value[key], path + '.' + key) : undefined
}

function booleanOf(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path)
  return value
}

function listOf<T>(
  value: unknown, path: string, min: number, max: number, read: (raw: unknown, path: string) => T,
): T[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(path)
  return Array.from(value, (entry, i) => read(entry, `${path}[${i}]`))
}

const RT_KEYS = ['text', 'format', 'formatted_body']
const TASK_KEYS = ['task_id', 'title', 'status', 'details', 'output']
const ALERT_LEVELS = ['default', 'info', 'warning', 'error', 'success'] as const
const STATUS_WIRE = { pending: 'pending', running: 'in_progress', done: 'complete', error: 'error' } as const
const STATUS_READ = { pending: 'pending', in_progress: 'running', complete: 'done', error: 'error' } as const

// A single reader owns the anchor so fields and nested blocks consume it in display order.
function blockReader(anchor?: MentionAnchor) {
  function richText(value: unknown, path: string, max = Infinity, context = false): CardText {
    if (!isRecord(value)) invalid(path)
    knownKeys(value, path, context ? ['type', ...RT_KEYS] : RT_KEYS)
    const text = textOf(value.text, path + '.text', max)
    const hasFormat = Object.hasOwn(value, 'format')
    const hasBody = Object.hasOwn(value, 'formatted_body')
    if (hasFormat || hasBody) {
      if (!hasFormat || !isHtmlFormat(value.format)) invalid(path + '.format')
      if (!hasBody || typeof value.formatted_body !== 'string') invalid(path + '.formatted_body')
    }
    const rich = hasFormat ? richFromContent(value, anchor) : undefined
    return { text, ...(rich && { rich }) }
  }

  function contextItem(value: unknown, path: string): Extract<CardInnerBlock, { kind: 'context' }>['items'][number] {
    if (!isRecord(value)) invalid(path)
    if (value.type === 'text') return { kind: 'text', ...richText(value, path, 3000, true) }
    if (value.type !== 'image') invalid(path + '.type')
    knownKeys(value, path, ['type', 'alt_text'])
    return { kind: 'image', alt: textOf(value.alt_text, path + '.alt_text') }
  }

  function task(value: unknown, path: string, ids?: Set<string>): CardTask {
    if (!isRecord(value)) invalid(path)
    knownKeys(value, path, ids ? TASK_KEYS : ['type', ...TASK_KEYS])
    const id = textOf(value.task_id, path + '.task_id')
    if (ids?.has(id)) invalid(path + '.task_id')
    ids?.add(id)
    const title = textOf(value.title, path + '.title')
    const status = value.status
    if (typeof status !== 'string' || !Object.hasOwn(STATUS_READ, status)) invalid(path + '.status')
    const details = optional(value, 'details', path, richText)
    const output = optional(value, 'output', path, richText)
    return { id, title, status: STATUS_READ[status as keyof typeof STATUS_READ], ...(details && { details }), ...(output && { output }) }
  }

  function inner(value: RecordValue, path: string): CardInnerBlock {
    switch (value.type) {
      case 'header': {
        knownKeys(value, path, ['type', 'text', 'level'])
        const text = textOf(value.text, path + '.text', 150)
        const level = value.level
        if (!Object.hasOwn(value, 'level')) return { kind: 'header', text }
        if (level !== 1 && level !== 2 && level !== 3 && level !== 4) invalid(path + '.level')
        return { kind: 'header', text, level }
      }
      case 'section': {
        knownKeys(value, path, ['type', 'text', 'fields'])
        const text = optional(value, 'text', path, (raw, at) => richText(raw, at, 3000))
        const fields = optional(value, 'fields', path, (raw, at) => listOf(raw, at, 0, 10, (field, fieldAt) => richText(field, fieldAt, 2000)))
        if (!text && !fields?.length) invalid(path)
        return { kind: 'section', ...(text && { text }), ...(fields && { fields }) }
      }
      case 'context':
        knownKeys(value, path, ['type', 'elements'])
        return { kind: 'context', items: listOf(value.elements, path + '.elements', 0, 10, contextItem) }
      default:
        return invalid(path + '.type')
    }
  }

  return (value: unknown, path: string): CardBlock => {
    if (!isRecord(value)) invalid(path)
    switch (value.type) {
      case 'alert': {
        knownKeys(value, path, ['type', 'text', 'level'])
        const text = textOf(value.text, path + '.text', 200)
        const level = Object.hasOwn(value, 'level') ? ALERT_LEVELS.find((level) => level === value.level) : 'default'
        if (level === undefined) invalid(path + '.level')
        return { kind: 'alert', text, level }
      }
      case 'container': {
        knownKeys(value, path, ['type', 'title', 'subtitle', 'child_blocks', 'is_collapsible', 'default_collapsed'])
        const title = textOf(value.title, path + '.title', 150)
        const subtitle = optional(value, 'subtitle', path, (raw, at) => textOf(raw, at, 150))
        const collapsible = optional(value, 'is_collapsible', path, booleanOf) ?? false
        const defaultCollapsed = optional(value, 'default_collapsed', path, booleanOf)
        const blocks = listOf(value.child_blocks, path + '.child_blocks', 1, 10, (child, at) => {
          if (!isRecord(child)) invalid(at)
          return inner(child, at)
        })
        return { kind: 'container', title, ...(subtitle && { subtitle }), collapsible, collapsed: collapsible && defaultCollapsed === true, blocks }
      }
      case 'task_card':
        return { kind: 'task', task: task(value, path) }
      case 'plan': {
        knownKeys(value, path, ['type', 'title', 'tasks'])
        const title = textOf(value.title, path + '.title')
        const ids = new Set<string>()
        const tasks = listOf(value.tasks, path + '.tasks', 0, 50, (entry, at) => task(entry, at, ids))
        return { kind: 'plan', title, tasks }
      }
      default:
        return inner(value, path)
    }
  }
}

export function readCardBlocks(raw: unknown, anchor?: MentionAnchor): { blocks: CardBlock[] } | { problem: CardProblem } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > CARD_MAX_BLOCKS) {
    return { problem: { code: 'invalid', path: 'blocks' } }
  }
  let bytes: number
  try {
    bytes = bytesOf(JSON.stringify(raw))
  } catch {
    return { problem: { code: 'invalid', path: 'blocks' } }
  }
  if (bytes > CARD_MAX_BYTES) return { problem: { code: 'too_large', bytes, max: CARD_MAX_BYTES } }
  const read = blockReader(anchor)
  try {
    return { blocks: Array.from(raw, (value, index) => read(value, `blocks[${index}]`)) }
  } catch (error) {
    if (error instanceof InvalidBlock) return { problem: { code: 'invalid', path: error.path } }
    throw error
  }
}

export function cardBlocksWire(blocks: readonly CardBlock[], opts?: { anchors?: boolean }): unknown[] {
  const richWire = ({ text, rich }: CardText) => {
    const first = rich?.[0]
    if (rich?.length === 1 && first?.t === 'p' &&
      first.children.every((node) => node.t === 'text') && first.children.map((node) => node.text).join('') === text) {
      return { text }
    }
    const { body: _body, ...format } = richTextContent(text, rich, opts)
    return { text, ...format }
  }

  const taskWire = ({ id, title, status, details, output }: CardTask) => ({
    task_id: id, title, status: STATUS_WIRE[status],
    ...(details && { details: richWire(details) }), ...(output && { output: richWire(output) }),
  })

  function wire(block: CardBlock): RecordValue {
    switch (block.kind) {
      case 'header':
        return { type: 'header', text: block.text, ...(block.level !== undefined && { level: block.level }) }
      case 'section':
        return { type: 'section', ...(block.text && { text: richWire(block.text) }), ...(block.fields && { fields: block.fields.map(richWire) }) }
      case 'context':
        return { type: 'context', elements: block.items.map((item) =>
          item.kind === 'image' ? { type: 'image', alt_text: item.alt } : { type: 'text', ...richWire(item) }) }
      case 'alert':
        return { type: 'alert', text: block.text, ...(block.level !== 'default' && { level: block.level }) }
      case 'container':
        return {
          type: 'container', title: block.title, ...(block.subtitle !== undefined && { subtitle: block.subtitle }),
          child_blocks: block.blocks.map(wire), ...(block.collapsible && { is_collapsible: true }),
          ...(block.collapsed && { default_collapsed: true }),
        }
      case 'task':
        return { type: 'task_card', ...taskWire(block.task) }
      case 'plan':
        return { type: 'plan', title: block.title, tasks: block.tasks.map(taskWire) }
    }
  }

  return blocks.map(wire)
}

const TASK_SYMBOL = { pending: '○', running: '…', done: '✓', error: '✕' }
const taskLine = (task: CardTask) => TASK_SYMBOL[task.status] + ' ' + task.title

function blockText(block: CardBlock): string {
  switch (block.kind) {
    case 'header':
    case 'alert':
      return block.text
    case 'section': {
      const fields = block.fields?.map(({ text }) => {
        const lines = text.split('\n', 3)
        return lines.length === 2 ? lines.join(': ') : text
      }) ?? []
      return [block.text?.text, ...fields].filter(Boolean).join('\n')
    }
    case 'context':
      return block.items.map((item) => item.kind === 'text' ? item.text : item.alt).join(' · ')
    case 'container': {
      const title = block.subtitle ? block.title + ' · ' + block.subtitle : block.title
      return [title, ...block.blocks.map(blockText)].filter(Boolean).join('\n')
    }
    case 'task':
      return taskLine(block.task)
    case 'plan':
      return [block.title, ...block.tasks.map(taskLine)].join('\n')
  }
}

export function cardFallbackText(blocks: readonly CardBlock[]): string {
  const text = blocks.map(blockText).filter(Boolean).join('\n\n')
  const suffix = '…'
  const budget = CARD_FALLBACK_MAX_BYTES - bytesOf(suffix)
  let bytes = 0
  let end = 0
  for (const point of text) {
    const code = point.codePointAt(0)!
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (bytes > CARD_FALLBACK_MAX_BYTES) return text.slice(0, end) + suffix
    if (bytes <= budget) end += point.length
  }
  return text
}

export function checkCardEdit(editContent: RecordValue): CardProblem | undefined {
  const next = editContent['m.new_content']
  if (!isRecord(next)) return { code: 'invalid', path: 'blocks' }
  const approval = next.msgtype === APPROVAL_MSGTYPE
  const block = next[approval ? APPROVAL_BLOCK : CARD_BLOCK]
  if (approval && (!isRecord(block) || !Object.hasOwn(block, 'blocks'))) return undefined
  const read = readCardBlocks(isRecord(block) ? block.blocks : undefined)
  if ('problem' in read) return read.problem
  const fallbackBytes = typeof next.body === 'string' ? bytesOf(next.body) : 0
  if (fallbackBytes > CARD_FALLBACK_MAX_BYTES) {
    return { code: 'fallback_too_large', bytes: fallbackBytes, max: CARD_FALLBACK_MAX_BYTES }
  }
  const bytes = bytesOf(JSON.stringify(editContent))
  if (bytes > CARD_MAX_BYTES) return { code: 'too_large', bytes, max: CARD_MAX_BYTES }
  return undefined
}
