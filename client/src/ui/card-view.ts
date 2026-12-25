import type { CardBlock, CardInnerBlock, CardText, RichBlock, RichDoc, RichInline } from '@tayet/client'

type Container = Extract<CardBlock, { kind: 'container' }>
export type CardTask = Extract<CardBlock, { kind: 'task' }>['task']
export type Step = { task: CardTask; key: string }
type CardItem = CardInnerBlock | Extract<CardBlock, { kind: 'alert' }> | { kind: 'containers'; blocks: Container[] }
  | { kind: 'plan'; title: string; position: number; steps: Step[] } | { kind: 'tasks'; steps: Step[] }
export type CardView = { title?: string; items: CardItem[] }

export function drawsInner(block: CardInnerBlock): boolean {
  switch (block.kind) {
    case 'context': return block.items.length > 0
    case 'section': return !!block.text || !!block.fields?.length
    case 'header': return true
  }
}

export function cardView(blocks: CardBlock[] = []): CardView | undefined {
  const [first] = blocks
  const title = first?.kind === 'header' ? first.text : undefined
  const items: CardItem[] = []
  // TP6: a task joins the open list only when the source block right before it was a task, so a
  // separator the view omits (an empty context, a section without fields) still splits two lists.
  let previousWasTask = false
  let plans = 0
  const seen = new Map<string, number>()
  for (const block of title === undefined ? blocks : blocks.slice(1)) {
    switch (block.kind) {
      case 'container': {
        const last = items.at(-1)
        if (last?.kind === 'containers') last.blocks.push(block)
        else items.push({ kind: 'containers', blocks: [block] })
        break
      }
      case 'task': {
        const { id } = block.task
        const occurrence = seen.get(id) ?? 0
        seen.set(id, occurrence + 1)
        const step = { task: block.task, key: `t:${id}:${occurrence}` }
        const last = items.at(-1)
        if (previousWasTask && last?.kind === 'tasks') last.steps.push(step)
        else items.push({ kind: 'tasks', steps: [step] })
        break
      }
      case 'plan': {
        const position = plans++
        items.push({ kind: 'plan', title: block.title, position,
          steps: block.tasks.map((task) => ({ task, key: `p:${position}:${task.id}` })) })
        break
      }
      case 'alert':
        items.push(block)
        break
      case 'header':
      case 'section':
      case 'context':
        if (drawsInner(block)) items.push(block)
        break
      default:
        return undefined
    }
    previousWasTask = block.kind === 'task'
  }
  if (title !== undefined) return { title, items }
  return items.length ? { items } : undefined
}

export function planCount(blocks: CardBlock[] = []): number {
  return blocks.filter((block) => block.kind === 'plan').length
}

export function planCounts(tasks: readonly CardTask[]): { done: number; total: number } {
  return { done: tasks.filter((task) => task.status === 'done').length, total: tasks.length }
}

// PL4 and TP2: up to 7 steps, all of them. Above, every error, every running step and the first pending
// one, in the agent's order; the button exists when that leaves a step out.
export function shortSteps<T extends { task: CardTask }>(steps: readonly T[]): { steps: T[]; more: boolean } {
  if (steps.length <= 7) return { steps: [...steps], more: false }
  const pending = steps.find(({ task }) => task.status === 'pending')
  const short = steps.filter((step) => step === pending || step.task.status === 'error' || step.task.status === 'running')
  return { steps: short, more: short.length < steps.length }
}

export const canOpen = (task: CardTask): boolean => !!task.details || !!task.output

// TP4 and PL8: a choice holds while the step with its key has the state it had when the person chose.
export type StepChoices = ReadonlyMap<string, { open: boolean; status: CardTask['status'] }>

export function stepOpen(choices: StepChoices, key: string, task: CardTask): boolean {
  if (!canOpen(task)) return false
  const choice = choices.get(key)
  if (choice?.status === task.status) return choice.open
  return task.status === 'error' || task.status === 'running'
}

// TP3: one choice per plan position, valid while the message holds the same number of plans.
export type ListChoices = { plans: number; open: ReadonlyArray<boolean | undefined> }

export function syncList(state: ListChoices, plans: number): ListChoices {
  return state.plans === plans ? state : { plans, open: [] }
}

export function listOpen(state: ListChoices, plans: number, position: number, total: number): boolean {
  return total > 7 && state.plans === plans && state.open[position] === true
}

function inlineText(node: RichInline): string {
  if ('text' in node) return node.text
  if ('children' in node) return node.children.map(inlineText).join('')
  return 'label' in node ? node.label : `@${node.handle}`
}

function hasVisibleText(block: RichBlock): boolean {
  switch (block.t) {
    case 'p': return block.children.some((node) => !!inlineText(node).trim())
    case 'codeblock': return !!block.text.trim()
    case 'quote': return block.children.some(hasVisibleText)
    case 'ul':
    case 'ol': return block.items.some((item) => item.some(hasVisibleText))
  }
}

export function fieldParts(field: CardText): { name: RichInline[]; value: RichDoc } | undefined {
  const [first, ...rest] = field.rich ?? []
  if (first?.t !== 'p') return
  const runs = first.children
  const newlineAt = runs.findIndex((node) => node.t === 'text' && node.text.includes('\n'))
  const prefix = newlineAt === -1 ? runs : runs.slice(0, newlineAt)
  const split = runs[newlineAt]
  const line = split?.t === 'text' ? split.text : ''
  const breakAt = line.indexOf('\n')
  if (line.slice(0, breakAt).trim()) return

  const name: RichInline[] = []
  for (const node of prefix) {
    if (node.t === 'text' && !node.text.trim()) continue
    if (node.t !== 'strong' || inlineText(node).includes('\n')) return
    name.push(...node.children)
  }
  if (!name.some((node) => !!inlineText(node).trim())) return

  const value = rest
  if (newlineAt !== -1) {
    const after = line.slice(breakAt + 1)
    const remainder = runs.slice(newlineAt + 1)
    if (after) remainder.unshift({ t: 'text', text: after })
    if (remainder.length) value.unshift({ t: 'p', children: remainder })
  }
  return value.some(hasVisibleText) ? { name, value } : undefined
}

export type ContainerChoices = { signature: string; choices: ReadonlyArray<boolean | undefined> }

export function containerSignature(blocks: CardBlock[]): string {
  return blocks.flatMap((block) => block.kind === 'container' ? [block.collapsible ? '1' : '0'] : []).join('')
}

export function syncChoices(state: ContainerChoices, signature: string): ContainerChoices {
  return state.signature === signature ? state : { signature, choices: [] }
}

export function isOpen(state: ContainerChoices, signature: string, index: number, collapsed: boolean): boolean {
  const choice = state.signature === signature ? state.choices[index] : undefined
  return choice ?? !collapsed
}
