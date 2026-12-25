// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import type { CardBlock, MentionGroupId, Message, User } from '../../src/acl'
import { Timeline } from '../../src/ui/components/Timeline'
import { copy, fill } from '../support/copy'

const agent: User = { id: 'agent' as User['id'], displayName: 'Relatório', kind: 'agent', agentColor: 'ocre' }
const usersById = { [agent.id]: agent }
const makeRow = (blocks: CardBlock[]): Message => ({
  id: 'card' as Message['id'], channelId: 'channel' as Message['channelId'], author: agent.id,
  body: { kind: 'card', text: 'Resumo alternativo', blocks },
  sentAt: 1 as Message['sentAt'], reactions: [], mine: false, mentionsMe: false,
})
const container = (title: string, collapsible = true) => ({
  kind: 'container' as const, title, subtitle: 'Dois itens', collapsible, collapsed: true,
  blocks: [{ kind: 'section' as const, text: { text: 'Detalhes publicados' } }],
})
const address = 'https://example.org'
const view = (blocks: CardBlock[]) => <Timeline messages={[makeRow(blocks)]} usersById={usersById} />
afterEach(cleanup)

it('renders native headings, links and alert semantics, and keeps plain and rich line breaks', () => {
  const levels = [1, 2, 3, 4, undefined] as const
  const alerts = ['default', 'info', 'success', 'warning', 'error'] as const
  const r = render(view([
    { kind: 'header', text: `Relatório ${address}` },
    ...levels.map((level, i) => ({ kind: 'header' as const, text: `Seção ${i} ${address}`, level })),
    ...alerts.map((level) => ({ kind: 'alert' as const, level, text: `Primeira linha\n${address}` })),
    { kind: 'section', text: { text: 'Uma linha\nOutra linha' } },
    { kind: 'section', text: { text: 'Texto rico', rich: [{ t: 'p', children: [{ t: 'text', text: 'Uma quebra\nRica' }] }] } },
    { kind: 'context', items: [{ kind: 'image', alt: 'Gráfico da semana' }, { kind: 'text', text: address }] },
    container(address),
    container('Seção fixa', false),
  ]))
  const card = r.getByRole('group', { name: `Relatório ${address}` })
  expect(card.getAttribute('aria-live')).toBe('off')
  const ui = within(card)
  expect(ui.getByRole('heading', { name: `Relatório ${address}`, level: 3 }).tagName).toBe('H3')
  levels.forEach((level, i) => expect(ui.getByRole('heading', {
    name: `Seção ${i} ${address}`, level: Math.min((level ?? 1) + 3, 6),
  }).querySelector('a')?.getAttribute('href')).toBe(address))
  const notes = ui.getAllByRole('note')
  alerts.forEach((level, i) => {
    const note = notes[i]!
    const prefix = level === 'default' ? '' : copy.card[level] + ' '
    expect(note.textContent).toBe(`${prefix}Primeira linha\n${address}`)
    expect(note.querySelector('svg')?.getAttribute('aria-hidden')).toBe(level === 'default' ? undefined : 'true')
    const link = within(note).getByRole('link', { name: address })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow')
  })
  expect(ui.getByText('Uma linha Outra linha').textContent).toBe('Uma linha\nOutra linha')
  expect(card.querySelector('.rich__p br')?.nextSibling?.textContent).toBe('Rica')
  expect(ui.getByText('Gráfico da semana').closest('.card__context')?.querySelectorAll('a')).toHaveLength(1)
  expect(card.querySelector('img')).toBeNull()
  expect(ui.getByRole('heading', { name: `${address} Dois itens`, level: 4 }).querySelector('a')).toBeNull()
  expect(ui.getByRole('heading', { name: 'Seção fixa Dois itens', level: 4 }).querySelector('button')).toBeNull()
})

it('uses the catalog names for untitled messages, draws plans, and falls back as a whole for an unknown block', () => {
  const r = render(view([{ kind: 'alert', level: 'error', text: 'Publicação interrompida' }]))
  expect(r.getByRole('group', { name: fill(copy.card.noticeFrom, { agent: agent.displayName }) })).toBeTruthy()
  r.rerender(view([container('Detalhes')]))
  expect(r.getByRole('group', { name: fill(copy.card.from, { agent: agent.displayName }) })).toBeTruthy()
  expect(r.queryByText('Detalhes publicados')).toBeNull()
  r.rerender(view([container('Detalhes'), { kind: 'plan', title: 'Plano', tasks: [] },
    { kind: 'task', task: { id: 'a', title: 'Etapa solta', status: 'pending' } }]))
  expect(r.queryByText('Resumo alternativo')).toBeNull()
  expect(r.getByRole('heading', { name: 'Plano', level: 4 })).toBeTruthy()
  expect(r.getByText('Etapa solta')).toBeTruthy()
  expect(r.getByRole('button', { name: /Detalhes/ })).toBeTruthy()
  r.rerender(view([container('Detalhes'), { kind: 'unknown' } as unknown as CardBlock]))
  expect(r.getByText('Resumo alternativo')).toBeTruthy()
  expect(r.queryByText('Detalhes')).toBeNull()
})

it('quiets the plain card group after the mount, not only in its final state (TB7)', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const observer = new MutationObserver(() => {})
  observer.observe(host, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['aria-live'] })
  const r = render(view([{ kind: 'header', text: 'Relatório' }, { kind: 'plan', title: 'Plano', tasks: [] }]), { container: host })
  const card = r.getByRole('group', { name: 'Relatório' })
  const records = observer.takeRecords()
  observer.disconnect()
  expect(records.some((record) => record.target === card && record.oldValue === null)).toBe(true)
  expect(card.getAttribute('aria-live')).toBe('off')
})

it('keeps the choice on a text edit and discards it on A → B → A without a click at B', () => {
  const r = render(view([container('Detalhes')]))
  const button = () => r.getByRole('button', { name: /Detalhes/ })
  expect(button().getAttribute('aria-expanded')).toBe('false')
  expect(r.queryByText('Detalhes publicados')).toBeNull()
  fireEvent.click(button())
  expect(button().getAttribute('aria-expanded')).toBe('true')
  expect(r.getByText('Detalhes publicados')).toBeTruthy()
  r.rerender(view([container('Detalhes editados')]))
  expect(button().getAttribute('aria-expanded')).toBe('true')
  r.rerender(view([container('Detalhes fixos', false)]))
  r.rerender(view([container('Detalhes editados')]))
  expect(button().getAttribute('aria-expanded')).toBe('false')
  expect(r.queryByText('Detalhes publicados')).toBeNull()
})

it('uses the message group-mention renderer in a split field name and value', () => {
  const group = 'reviews' as MentionGroupId
  const mention = { t: 'mention' as const, group, handle: 'revisao' }
  const message = makeRow([{ kind: 'section', fields: [{ text: 'Campo', rich: [
    { t: 'p', children: [{ t: 'strong', children: [mention] }, { t: 'text', text: '\n' }, mention] },
  ] }] }])
  const r = render(<Timeline messages={[message]} usersById={usersById} />)
  const pills = r.container.querySelectorAll('.card__fields .group-mention')
  expect(pills).toHaveLength(2)
  expect(pills[0]!.closest('.card__field-name')).toBeTruthy()
  expect(pills[0]!.closest('strong')).toBeNull()
  expect(pills[1]!.closest('.rich')).toBeTruthy()
})
