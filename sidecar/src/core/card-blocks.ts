import { parseCompose, type CardBlock, type CardInnerBlock, type CardTask, type CardText } from '@tayet/shared'
import { mapRichMentions, readCardBlocks, richTextContent, type CardProblem } from '@tayet/shared/internal'
import type { ApiCardBlock, ApiCardInnerBlock, ApiCardTask, ApiCardText, ApiRich } from '../api/contract'

type RecordValue = Record<string, unknown>
const isRecord = (v: unknown): v is RecordValue => v !== null && typeof v === 'object' && !Array.isArray(v)

// Drop the wrapper inserted for a caller's string. A context item's text already has a key; its formatted text
// is beside it.
export function cardInputPath(path: string): string {
  return path.replace(/(\.elements\[\d+\])\.rich(?:(?:\.|\[).*)?$/, '$1.text').replace(/^(blocks\[\d+\](?:\.child_blocks\[\d+\]|\.tasks\[\d+\])?\.(?:text|fields\[\d+\]|details|output))\.(?:text|rich)(?:(?:\.|\[).*)?$/, '$1')
}

export function cardBlocksOf(raw: unknown, markdown: boolean): { blocks: CardBlock[] } | { problem: CardProblem } {
  let contextProblem: string | undefined
  const wrap = (text: unknown) => {
    if (!markdown || typeof text !== 'string') return { text }
    const { format, formatted_body } = richTextContent(text, parseCompose(text).rich)
    return { text, ...(format !== undefined && { format, formatted_body }) }
  }
  const task = (v: unknown): unknown => isRecord(v) ? {
    ...v,
    ...(Object.hasOwn(v, 'details') && { details: wrap(v.details) }),
    ...(Object.hasOwn(v, 'output') && { output: wrap(v.output) }),
  } : v
  const block = (v: unknown, path: string, inner = false): unknown => {
    if (!isRecord(v)) return v
    switch (v.type) {
      case 'section':
        return {
          ...v,
          ...(Object.hasOwn(v, 'text') && { text: wrap(v.text) }),
          ...(Array.isArray(v.fields) && { fields: v.fields.map(wrap) }),
        }
      case 'context':
        if (!Array.isArray(v.elements)) return v
        return { ...v, elements: v.elements.map((entry: unknown, i: number) => {
          if (!isRecord(entry) || entry.type !== 'text') return entry
          if (Object.keys(entry).some((key) => key !== 'type' && key !== 'text')) {
            contextProblem ??= `${path}.elements[${i}]`
          }
          return Object.hasOwn(entry, 'text') ? { type: 'text', ...wrap(entry.text) } : entry
        }) }
      case 'container':
        return !inner && Array.isArray(v.child_blocks)
          ? { ...v, child_blocks: v.child_blocks.map((child: unknown, i: number) => block(child, `${path}.child_blocks[${i}]`, true)) }
          : v
      case 'plan':
        return !inner && Array.isArray(v.tasks) ? { ...v, tasks: v.tasks.map(task) } : v
      case 'task_card':
        return inner ? v : task(v)
      default:
        return v
    }
  }
  const wire = Array.isArray(raw) ? raw.map((v, i) => block(v, `blocks[${i}]`)) : raw
  if (contextProblem !== undefined) return { problem: { code: 'invalid', path: contextProblem } }
  const result = readCardBlocks(wire)
  return 'problem' in result && result.problem.code === 'invalid'
    ? { problem: { code: 'invalid', path: cardInputPath(result.problem.path) } }
    : result
}

const STATUS = { pending: 'pending', running: 'in_progress', done: 'complete', error: 'error' } as const

export function cardBlocksView(blocks: readonly CardBlock[]): ApiCardBlock[] {
  const richView = ({ text, rich }: CardText): ApiCardText => ({
    text,
    ...(rich !== undefined && {
      rich: mapRichMentions(rich, (node) => ({ t: 'text', text: '@' + ('group' in node ? node.handle : node.label) })) as unknown as ApiRich,
    }),
  })
  const taskView = ({ id, title, status, details, output }: CardTask): ApiCardTask => ({
    task_id: id, title, status: STATUS[status],
    ...(details !== undefined && { details: richView(details) }),
    ...(output !== undefined && { output: richView(output) }),
  })
  const innerView = (block: CardInnerBlock): ApiCardInnerBlock => {
    switch (block.kind) {
      case 'header':
        return { type: 'header', text: block.text, ...(block.level !== undefined && { level: block.level }) }
      case 'section':
        return { type: 'section', ...(block.text && { text: richView(block.text) }), ...(block.fields && { fields: block.fields.map(richView) }) }
      case 'context':
        return { type: 'context', elements: block.items.map((item) =>
          item.kind === 'image' ? { type: 'image', alt_text: item.alt } : { type: 'text', ...richView(item) }) }
    }
  }
  return blocks.map((block): ApiCardBlock => {
    switch (block.kind) {
      case 'alert':
        return { type: 'alert', text: block.text, level: block.level }
      case 'container':
        return {
          type: 'container', title: block.title, ...(block.subtitle !== undefined && { subtitle: block.subtitle }),
          child_blocks: block.blocks.map(innerView), ...(block.collapsible && { is_collapsible: true }),
          ...(block.collapsed && { default_collapsed: true }),
        }
      case 'task':
        return { type: 'task_card', ...taskView(block.task) }
      case 'plan':
        return { type: 'plan', title: block.title, tasks: block.tasks.map(taskView) }
      default:
        return innerView(block)
    }
  })
}
