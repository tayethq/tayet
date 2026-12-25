// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import type { CardBlock, MentionGroupId, Message, RichDoc, User } from '../../src/acl'
import { Timeline } from '../../src/ui/components/Timeline'
import { applyLocale } from '../../src/ui/i18n'
import { en } from '../../src/ui/i18n/en'
import { copy, fill } from '../support/copy'

// C3b (PLANO-CARTAO.md §8.15; workspace.md §58.6): plans and steps in an agent card.

type Task = Extract<CardBlock, { kind: 'task' }>['task']
const agent: User = { id: 'agent' as User['id'], displayName: 'Relatório', kind: 'agent', agentColor: 'ocre' }
const row = (blocks: CardBlock[]): Message => ({
  id: 'card' as Message['id'], channelId: 'channel' as Message['channelId'], author: agent.id,
  body: { kind: 'card', text: 'Resumo alternativo', blocks },
  sentAt: 1 as Message['sentAt'], reactions: [], mine: false, mentionsMe: false,
})
const view = (blocks: CardBlock[]) => <Timeline messages={[row(blocks)]} usersById={{ [agent.id]: agent }} />
const title = 'Publicação da versão 2.4'
const address = 'https://vega.example/registros'
const task = (id: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({ id, title: `Etapa ${id}`, status, ...extra })
const plan = (tasks: Task[], name = 'Etapas'): CardBlock => ({ kind: 'plan', title: name, tasks })
const nineteen = (extra: Partial<Task> = {}) => [
  ...Array.from({ length: 9 }, (_, i) => task(`c${i}`, 'done', i === 0 ? { details: { text: 'Pacote gerado' } } : {})),
  task('run', 'running', { details: { text: 'Conferindo as três cópias do serviço.' }, ...extra }),
  ...Array.from({ length: 9 }, (_, i) => task(`p${i}`, 'pending')),
]
const names = { done: copy.card.stepDone, running: copy.card.stepRunning, error: copy.card.stepError, pending: copy.card.stepPending }

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
})

it('draws each state with a hidden icon and name, and a button only where something opens', () => {
  const statuses = ['done', 'running', 'error', 'pending'] as const
  const r = render(view([{ kind: 'header', text: title }, plan([
    ...statuses.map((status) => task(status, status, { details: { text: `Detalhes ${status}` } })),
    task('bare-error', 'error'), task('bare-running', 'running'),
  ])]))
  const items = r.container.querySelectorAll('.card__steps > li')
  expect(items).toHaveLength(6)
  statuses.forEach((status, i) => {
    const item = items[i]!
    const icon = item.querySelector('svg')!
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect([icon.getAttribute('viewBox'), icon.getAttribute('stroke-width'), icon.getAttribute('width')]).toEqual(['0 0 24 24', '1.75', '16'])
    expect(icon.querySelectorAll('circle')).toHaveLength(status === 'error' ? 0 : 1)
    expect(icon.querySelectorAll('path')).toHaveLength({ done: 1, running: 1, error: 3, pending: 0 }[status])
    const name = item.querySelector('.card__step-title')!
    expect(name.firstElementChild?.className).toBe('card__hidden')
    expect(name.textContent).toBe(`${names[status]} Etapa ${status}`)
    const line = item.firstElementChild!
    expect(line.tagName).toBe('BUTTON')
    expect(line.className).toContain(`card__step-line--${status}`)
    expect(line.getAttribute('aria-expanded')).toBe(String(status === 'error' || status === 'running'))
    const content = item.querySelector('.card__step-content')
    if (status === 'error' || status === 'running') {
      expect(content?.previousElementSibling).toBe(line)
      expect(content?.textContent).toBe(`Detalhes ${status}`)
    } else {
      expect(content).toBeNull()
      expect(r.queryByText(`Detalhes ${status}`)).toBeNull()
    }
  })
  for (const item of [items[4]!, items[5]!]) {
    expect(item.querySelector('button')).toBeNull()
    expect(item.querySelector('[aria-expanded]')).toBeNull()
    expect(item.firstElementChild?.className).toMatch(/card__step-line--(error|running)/)
  }
  fireEvent.click(within(items[0] as HTMLElement).getByRole('button'))
  expect(items[0]!.querySelector('.card__step-content')?.textContent).toBe('Detalhes done')
})

it('styles the pending title muted and the running title medium (58.9 state colours)', () => {
  // jsdom does not cascade styles.css; the browser spec asserts the computed values, this pins the rules.
  const css = readFileSync(join(__dirname, '..', '..', 'src', 'ui', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    expect(at, selector).toBeGreaterThanOrEqual(0)
    return css.slice(at, css.indexOf('}', at))
  }
  expect(rule('.card__step-line--pending > .card__step-title')).toMatch(/\bcolor:\s*var\(--color-muted\);/)
  expect(rule('.card__step-line--running > .card__step-title')).toMatch(/font-weight:\s*var\(--font-weight-medium\);/)
})

it('shows the bar for the whole plan, the count with its hidden word, and no live region', () => {
  const r = render(view([{ kind: 'header', text: title }, plan(nineteen())]))
  const card = r.getByRole('group', { name: title })
  const bar = card.querySelector('.card__plan-bar')!
  const states = () => Array.from(bar.children, (segment) => segment.className.replace('card__plan-segment card__plan-segment--', ''))
  const expected = [...Array(9).fill('done'), 'running', ...Array(9).fill('pending')]
  expect(bar.getAttribute('aria-hidden')).toBe('true')
  expect(states()).toEqual(expected)
  const count = card.querySelector('.card__plan-count')!
  expect(count.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  expect(count.firstElementChild?.textContent).toBe(fill(copy.card.planCount, { done: 9, total: 19 }))
  expect(count.querySelector('.card__hidden')?.textContent).toBe(fill(copy.card.planCountSpoken, { done: 9, total: 19 }))
  expect(card.querySelector('.card__plan [aria-live]')).toBeNull()
  expect(within(card).getByRole('heading', { name: 'Etapas', level: 4 })).toBeTruthy()
  fireEvent.click(within(card).getByRole('button', { name: fill(copy.card.planAll, { n: 19 }) }))
  expect(states()).toEqual(expected)
})

it('gives an error step its own bar segment with the list short and whole', () => {
  const tasks = nineteen().map((t) => t.id === 'c4' ? { ...t, status: 'error' as const } : t)
  const r = render(view([plan(tasks)]))
  const states = () => Array.from(r.container.querySelector('.card__plan-bar')!.children,
    (segment) => segment.className.replace('card__plan-segment card__plan-segment--', ''))
  const expected = [...Array(4).fill('done'), 'error', ...Array(4).fill('done'), 'running', ...Array(9).fill('pending')]
  expect(r.container.querySelectorAll('.card__steps > li')).toHaveLength(3)
  expect(states()).toEqual(expected)
  fireEvent.click(r.getByRole('button', { name: fill(copy.card.planAll, { n: 19 }) }))
  expect(r.container.querySelectorAll('.card__steps > li')).toHaveLength(19)
  expect(states()).toEqual(expected)
})

it('uses the English count and button copy', () => {
  applyLocale('en')
  const r = render(view([{ kind: 'header', text: title }, plan(nineteen())]))
  const count = r.container.querySelector('.card__plan-count')!
  expect(count.firstElementChild?.textContent).toBe(fill(en.card.planCount, { done: 9, total: 19 }))
  expect(count.lastElementChild?.textContent).toBe(fill(en.card.planCountSpoken, { done: 9, total: 19 }))
  const button = r.getByRole('button', { name: fill(en.card.planAll, { n: 19 }) })
  fireEvent.click(button)
  expect(button.textContent).toBe(en.card.planLess)
  expect(r.container.querySelector('.card__step-title .card__hidden')?.textContent).toBe(`${en.card.stepDone} `)
})

it('opens the whole list below with the same button, which keeps the focus', () => {
  const r = render(view([{ kind: 'header', text: title }, plan(nineteen())]))
  const items = () => r.container.querySelectorAll('.card__steps > li')
  const button = r.getByRole('button', { name: fill(copy.card.planAll, { n: 19 }) })
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(Array.from(items(), (li) => li.querySelector('.card__step-title')?.lastChild?.textContent)).toEqual(['Etapa run', 'Etapa p0'])
  expect(r.getByText('Conferindo as três cópias do serviço.')).toBeTruthy()
  button.focus()
  fireEvent.click(button)
  expect(items()).toHaveLength(19)
  expect(r.getByRole('button', { name: copy.card.planLess })).toBe(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(button.previousElementSibling?.tagName).toBe('UL')
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  expect(items()).toHaveLength(2)
  expect(document.activeElement).toBe(button)
})

it('keeps the whole list through a step added and drops it when a plan is added', () => {
  const r = render(view([plan(nineteen())]))
  fireEvent.click(r.getByRole('button', { name: fill(copy.card.planAll, { n: 19 }) }))
  r.rerender(view([plan([...nineteen(), task('novo', 'pending')])]))
  expect(r.getByRole('button', { name: copy.card.planLess })).toBeTruthy()
  expect(r.container.querySelectorAll('.card__steps > li')).toHaveLength(20)
  r.rerender(view([plan([...nineteen(), task('novo', 'pending')]), plan([task('x', 'done')], 'Outro')]))
  expect(r.getByRole('button', { name: fill(copy.card.planAll, { n: 20 }) }).getAttribute('aria-expanded')).toBe('false')
  r.rerender(view([plan([...nineteen(), task('novo', 'pending')])]))
  expect(r.getByRole('button', { name: fill(copy.card.planAll, { n: 20 }) }).getAttribute('aria-expanded')).toBe('false')
})

it('follows a step choice by its id through an edit and drops it on a state change', () => {
  const r = render(view([plan(nineteen())]))
  const running = () => r.getByText('Etapa run').closest('button')!
  expect(running().textContent).toBe(`${copy.card.stepRunning} Etapa run`)
  fireEvent.click(running())
  expect(running().getAttribute('aria-expanded')).toBe('false')
  r.rerender(view([plan([task('novo', 'pending'), ...nineteen()].map((t) => t.id === 'c1' ? { ...t, title: 'Outro título' } : t))]))
  expect(running().getAttribute('aria-expanded')).toBe('false')
  r.rerender(view([plan(nineteen({ status: 'error' }))]))
  expect(running().textContent).toBe(`${copy.card.stepError} Etapa run`)
  expect(running().getAttribute('aria-expanded')).toBe('true')
})

it('keeps title, count, bar and button with every step done, and only the title without steps', () => {
  const r = render(view([plan(Array.from({ length: 9 }, (_, i) => task(`c${i}`, 'done')))]))
  expect(r.container.querySelector('.card__steps')).toBeNull()
  expect(r.container.querySelector('.card__plan-count')).toBeTruthy()
  expect(r.container.querySelector('.card__plan-bar')?.children).toHaveLength(9)
  expect(r.getByRole('button', { name: fill(copy.card.planAll, { n: 9 }) })).toBeTruthy()
  r.rerender(view([plan([], 'Sem etapas')]))
  const only = r.container.querySelector('.card__plan')!
  expect(Array.from(only.querySelectorAll('*'), (el) => el.tagName)).toEqual(['DIV', 'H4'])
  expect(only.textContent).toBe('Sem etapas')
})

it('keeps plain output in one pre with its breaks and links, code literal, and titles as text (TP1, TP9)', () => {
  const rich: RichDoc = [
    { t: 'p', children: [{ t: 'text', text: `Leia ${address} ` }, { t: 'code', text: address }] },
    { t: 'codeblock', text: `saída ${address}` },
  ]
  const r = render(view([plan([
    task('plain', 'error', { title: `Publicar ${address}`, details: { text: `Linha um\n${address}` }, output: { text: `conexão recusada\n${address}` } }),
    task('rich', 'running', { details: { text: 'rico', rich }, output: { text: 'rico', rich } }),
  ], `Plano ${address}`)]))
  const [plain, formatted] = Array.from(r.container.querySelectorAll('.card__steps > li'))
  const pres = plain!.querySelectorAll('pre')
  expect(pres).toHaveLength(1)
  expect(pres[0]!.textContent).toBe(`conexão recusada\n${address}`)
  expect(pres[0]!.querySelector('a.message-link')?.getAttribute('href')).toBe(address)
  expect(pres[0]!.querySelector('div, p, br')).toBeNull()
  expect(plain!.querySelector('.card__step-text')?.textContent).toBe(`Linha um\n${address}`)
  expect(plain!.querySelector('.card__step-text a')?.getAttribute('href')).toBe(address)
  const content = formatted!.querySelector('.card__step-content')!
  expect(content.querySelectorAll('.rich')).toHaveLength(2)
  expect(content.querySelectorAll('pre')).toHaveLength(2)
  for (const rendered of content.querySelectorAll('.rich')) {
    expect(rendered.closest('pre')).toBeNull()
    expect(rendered.querySelector('.rich__p a')?.getAttribute('href')).toBe(address)
    expect(rendered.querySelector('.rich__code')?.textContent).toBe(address)
    expect(rendered.querySelector('pre')?.textContent).toBe(`saída ${address}`)
    expect(rendered.querySelectorAll('a')).toHaveLength(1)
  }
  expect(r.getByRole('heading', { name: `Plano ${address}`, level: 4 }).querySelector('a')).toBeNull()
  expect(r.container.querySelector('.card__step-title a, button a')).toBeNull()
})

it('draws loose tasks as the same lines without bar or count, and renders group mentions in rich details', () => {
  const group = 'reviews' as MentionGroupId
  const r = render(view([
    { kind: 'task', task: task('a', 'done', { details: { text: '@revisao', rich: [{ t: 'p', children: [{ t: 'mention', group, handle: 'revisao' }] }] } }) },
    { kind: 'task', task: task('b', 'running') },
  ]))
  expect(r.container.querySelectorAll('.card__steps')).toHaveLength(1)
  expect(r.container.querySelector('.card__plan-bar, .card__plan-count')).toBeNull()
  const done = r.getByText('Etapa a').closest('button')!
  expect(done.textContent).toBe(`${copy.card.stepDone} Etapa a`)
  fireEvent.click(done)
  expect(r.container.querySelector('.card__step-content .group-mention')).toBeTruthy()
})
