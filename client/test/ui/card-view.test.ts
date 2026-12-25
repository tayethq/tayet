import { describe, expect, it } from 'vitest'
import type { CardBlock, RichBlock, RichInline } from '../../src/acl'
import {
  canOpen, cardView, containerSignature, fieldParts, isOpen, listOpen, planCount, planCounts, shortSteps, stepOpen, syncChoices,
  syncList, type ListChoices, type StepChoices,
} from '../../src/ui/card-view'

const header = (text: string): Extract<CardBlock, { kind: 'header' }> => ({ kind: 'header', text })
const alert: CardBlock = { kind: 'alert', level: 'default', text: 'Aviso da publicação' }
const container = (title: string, collapsible = true): Extract<CardBlock, { kind: 'container' }> =>
  ({ kind: 'container', title, collapsible, collapsed: true, blocks: [header(title)] })
const text = (value: string): RichInline => ({ t: 'text', text: value })
const strong = (value: string): RichInline => ({ t: 'strong', children: [text(value)] })
const p = (...children: RichInline[]): RichBlock => ({ t: 'p', children })
const parts = (...rich: RichBlock[]) => fieldParts({ text: 'Fallback independente', rich })

describe('cardView', () => {
  it('uses only the very first header as title and groups runs of containers', () => {
    const [a, b, c] = [container('Um'), container('Dois'), container('Três')]
    const second = header('Seção')
    expect(cardView([header('Título'), second, a!, b!, alert, c!])).toEqual({
      title: 'Título',
      items: [second, { kind: 'containers', blocks: [a, b] }, alert, { kind: 'containers', blocks: [c] }],
    })
    expect(cardView([alert, second])).toEqual({ items: [alert, second] })
    expect(cardView([header('Título')])).toEqual({ title: 'Título', items: [] })
  })

  it('omits empty context and fields and falls back when no block can be drawn', () => {
    const empty: CardBlock[] = [{ kind: 'context', items: [] }, { kind: 'section', fields: [] }]
    expect(cardView(empty)).toBeUndefined()
    expect(cardView([...empty, alert])).toEqual({ items: [alert] })
    expect(cardView([empty[0]!, header('Seção')])).toEqual({ items: [header('Seção')] })
    expect(cardView([alert, { kind: 'unknown' } as unknown as CardBlock])).toBeUndefined()
  })

  it('draws a plan by its title and numbers the plans', () => {
    const [first, second] = [plan([task('a', 'done')]), plan([])]
    expect(cardView([first, alert, second])).toEqual({ items: [
      { kind: 'plan', title: 'Plano', position: 0, steps: [{ task: task('a', 'done'), key: 'p:0:a' }] },
      alert,
      { kind: 'plan', title: 'Plano', position: 1, steps: [] },
    ] })
  })

  it('groups loose tasks by source adjacency (TP6)', () => {
    const [a, b] = [loose('a'), loose('b')]
    const lists = (blocks: CardBlock[]) => cardView(blocks)!.items.filter((item) => item.kind === 'tasks')
    expect(lists([a, b])).toEqual([{ kind: 'tasks', steps: [{ task: a.task, key: 't:a:0' }, { task: b.task, key: 't:b:0' }] }])
    expect(lists([a, alert, b])).toHaveLength(2)
    expect(lists([a, { kind: 'context', items: [] }, b])).toHaveLength(2)
    expect(lists([a, { kind: 'section', fields: [] }, b])).toHaveLength(2)
    expect(lists([a, alert, a]).map((list) => list.kind === 'tasks' && list.steps[0]!.key)).toEqual(['t:a:0', 't:a:1'])
  })
})

type Task = Extract<CardBlock, { kind: 'task' }>['task']
const task = (id: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({ id, title: `Etapa ${id}`, status, ...extra })
const plan = (tasks: Task[]): CardBlock => ({ kind: 'plan', title: 'Plano', tasks })
const loose = (id: string, status: Task['status'] = 'pending'): Extract<CardBlock, { kind: 'task' }> => ({ kind: 'task', task: task(id, status) })
const steps = (statuses: Task['status'][]) => statuses.map((status, i) => ({ task: task(String(i), status), key: String(i) }))
const ids = (result: { steps: { key: string }[] }) => result.steps.map(({ key }) => key)

describe('planCounts', () => {
  it('counts only done steps, for each state and for none', () => {
    expect(planCounts([task('a', 'done'), task('b', 'running'), task('c', 'error'), task('d', 'pending'), task('e', 'done')]))
      .toEqual({ done: 2, total: 5 })
    for (const status of ['running', 'error', 'pending'] as const) expect(planCounts([task('a', status)])).toEqual({ done: 0, total: 1 })
    expect(planCounts([task('a', 'done')])).toEqual({ done: 1, total: 1 })
    expect(planCounts([])).toEqual({ done: 0, total: 0 })
  })
})

describe('shortSteps', () => {
  it('keeps up to seven steps whole, without the button', () => {
    const seven = steps(['done', 'done', 'running', 'pending', 'pending', 'pending', 'pending'])
    expect(shortSteps(seven)).toEqual({ steps: seven, more: false })
  })

  it('above seven keeps errors, running steps and the first pending one, in order', () => {
    const eight = steps(['done', 'done', 'running', 'pending', 'pending', 'pending', 'error', 'pending'])
    expect(shortSteps(eight).more).toBe(true)
    expect(ids(shortSteps(eight))).toEqual(['2', '3', '6'])
    const mixed = steps(['error', 'done', 'running', 'done', 'error', 'pending', 'running', 'pending', 'error'])
    expect(ids(shortSteps(mixed))).toEqual(['0', '2', '4', '5', '6', '8'])
  })

  it('is empty with every step done, adds nothing without a pending one, and drops the button when nothing is left out', () => {
    expect(shortSteps(steps(Array(9).fill('done')))).toEqual({ steps: [], more: true })
    expect(ids(shortSteps(steps(['done', 'running', 'done', 'done', 'done', 'error', 'done', 'done'])))).toEqual(['1', '5'])
    const running = steps(Array(9).fill('running'))
    expect(shortSteps(running)).toEqual({ steps: running, more: false })
  })
})

describe('step choices (TP4, TP5, PL8)', () => {
  const details = { text: 'Detalhes' }
  const choose = (key: string, open: boolean, status: Task['status']): StepChoices => new Map([[key, { open, status }]])
  const keyOf = (blocks: CardBlock[], title: string) => cardView(blocks)!.items.flatMap((item) =>
    item.kind === 'plan' || item.kind === 'tasks' ? item.steps : []).find((step) => step.task.title === title)!.key

  it('opens error and running steps by default and closes done and pending ones', () => {
    for (const status of ['error', 'running'] as const) expect(stepOpen(new Map(), 'k', task('a', status, { details }))).toBe(true)
    for (const status of ['done', 'pending'] as const) expect(stepOpen(new Map(), 'k', task('a', status, { output: details }))).toBe(false)
    expect(stepOpen(new Map(), 'k', task('a', 'error'))).toBe(false)
    expect(canOpen(task('a', 'running'))).toBe(false)
  })

  it('follows the step by its key through title edits, insertions and reorders', () => {
    const target = task('alvo', 'running', { details })
    const before = [plan([task('a', 'done'), target])]
    const key = keyOf(before, target.title)
    const choices = choose(key, false, 'running')
    const renamed = { ...target, title: 'Título novo' }
    for (const blocks of [
      [plan([task('a', 'done'), renamed])],
      [plan([task('novo', 'pending'), task('a', 'done'), renamed])],
      [plan([renamed, task('a', 'done')])],
    ]) {
      expect(keyOf(blocks, 'Título novo')).toBe(key)
      expect(stepOpen(choices, key, renamed)).toBe(false)
    }
  })

  it('drops the choice on a state change or without content, and keeps it again on the stored state', () => {
    const choices = choose('k', false, 'running')
    expect(stepOpen(choices, 'k', task('a', 'error', { details }))).toBe(true)
    expect(stepOpen(choices, 'k', task('a', 'running', { details }))).toBe(false)
    expect(stepOpen(choose('k', true, 'done'), 'k', task('a', 'done'))).toBe(false)
  })

  it('does not share a choice between repeated loose ids nor the same id in two plans', () => {
    const repeated = [loose('a'), alert, loose('a')]
    const keys = cardView(repeated)!.items.flatMap((item) => item.kind === 'tasks' ? item.steps.map((step) => step.key) : [])
    expect(new Set(keys).size).toBe(2)
    const plans = cardView([plan([task('a', 'done')]), plan([task('a', 'done')])])!.items
      .flatMap((item) => item.kind === 'plan' ? item.steps.map((step) => step.key) : [])
    expect(plans).toEqual(['p:0:a', 'p:1:a'])
    const choices = choose(plans[0]!, true, 'done')
    expect(stepOpen(choices, plans[1]!, task('a', 'done', { details }))).toBe(false)
  })

  it('applies a choice to the first of two open loose steps with the same id and leaves the second on its default', () => {
    for (const status of ['running', 'error'] as const) {
      const blocks: CardBlock[] = [
        { kind: 'task', task: task('a', status, { details }) },
        { kind: 'task', task: task('a', status, { output: details }) },
      ]
      const [first, second] = cardView(blocks)!.items.flatMap((item) => item.kind === 'tasks' ? item.steps : [])
      const opened = (choices: StepChoices) => [first!, second!].map((step) => stepOpen(choices, step.key, step.task))
      expect(opened(new Map())).toEqual([true, true])
      expect(opened(choose(first!.key, false, status))).toEqual([false, true])
    }
  })
})

describe('whole-list choice (TP3)', () => {
  it('holds while the number of plans holds, and only above seven steps', () => {
    const state: ListChoices = { plans: 1, open: [true] }
    expect(syncList(state, planCount([plan([]), alert]))).toBe(state)
    expect(listOpen(state, 1, 0, 20)).toBe(true)
    expect(listOpen(state, 1, 0, 7)).toBe(false)
    const two = syncList(state, 2)
    expect(listOpen(two, 2, 0, 20)).toBe(false)
    expect(syncList(two, 1)).toEqual({ plans: 1, open: [] })
  })
})

describe('fieldParts', () => {
  it('keeps the value structure after a text newline or a name paragraph', () => {
    const mention: RichInline = { t: 'mention', ref: 0, label: 'Marina' }
    const link: RichInline = { t: 'link', href: 'https://example.org', children: [text('Conferir')] }
    const next = p(link)
    expect(parts(p(text(' '), strong('Nome '), strong('completo'), text(' \nValor '), mention), next)).toEqual({
      name: [text('Nome '), text('completo')], value: [p(text('Valor '), mention), next],
    })
    expect(parts(p(strong('Nome')), p(mention, link))).toEqual({
      name: [text('Nome')], value: [p(mention, link)],
    })
    expect(parts(p(strong('Nome'), text('\n')), next)).toEqual({ name: [text('Nome')], value: [next] })
  })

  it('keeps other fields whole', () => {
    const value = p(text('Valor'))
    for (const first of [
      p(strong('Só parte'), text(' da linha\nValor')),
      p({ t: 'em', children: [text('Nome')] }),
      p(strong('Com\nquebra'), text('\nValor')),
      p(strong(' ')),
      { t: 'ul', items: [[p(strong('Nome'))]] } satisfies RichBlock,
    ]) expect(parts(first, value)).toBeUndefined()
    expect(parts(p(strong('Nome')))).toBeUndefined()
    expect(parts(p(strong('Nome'), text('\n ')))).toBeUndefined()
    expect(fieldParts({ text: 'Nome\nValor' })).toBeUndefined()
  })
})

it('keys choices to the ordered collapsibility list and drops them on every signature change', () => {
  const first = containerSignature([container('Um'), container('Dois', false), container('Três')])
  const edited = containerSignature([container('Editado'), container('Dois', false),
    { ...container('Três'), collapsed: false }])
  expect(first).toBe('101')
  expect(edited).toBe(first)
  const state = { signature: first, choices: [true] }
  expect(syncChoices(state, edited)).toBe(state)
  expect(isOpen(state, edited, 0, true)).toBe(true)
  expect(isOpen(state, edited, 0, false)).toBe(true)
  expect(isOpen(state, edited, 2, true)).toBe(false)
  expect(isOpen(state, edited, 2, false)).toBe(true)
  expect(isOpen(state, edited + '1', 0, true)).toBe(false)
  const swapped = containerSignature([container('Um', false), container('Dois'), container('Três')])
  expect(swapped).toBe('011')
  expect(isOpen(state, swapped, 0, true)).toBe(false)
  expect(isOpen(syncChoices(syncChoices(state, swapped), first), first, 0, true)).toBe(false)
})
