// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChannelList } from '../../src/ui/components/ChannelList'
import type { Channel, ChannelId, SectionId, Sections, UserId } from '../../src/acl'
import { ptBR } from '../../src/ui/i18n/pt-BR'
import { fill } from '../support/copy'

const copy = ptBR.list
const alfa = 's-secret-alfa' as SectionId
const empty = 's-secret-empty' as SectionId
const channel = (id: string, kind: Channel['kind'] = 'public', extra: Partial<Channel> = {}): Channel => ({
  id: id as ChannelId, name: id, kind, memberCount: 2, unread: { count: 0, mentions: 0 }, ...extra,
})
const a = channel('alfa', 'public', { name: '#alfa' })
const b = channel('Bela', 'dm', { peer: 'bela' as UserId })
const c = channel('Grupo', 'group')
const d = channel('solto', 'public', { name: '#solto' })
const old = channel('old', 'public', { archived: true })
const portrait: Sections = {
  sections: [{ id: alfa, name: 'Projeto Alfa' }, { id: empty, name: 'Vazia' }],
  placement: { [a.id]: alfa, [b.id]: alfa, [c.id]: alfa, [old.id]: alfa },
  collapsed: [],
}
afterEach(cleanup)

it('renders personal sections first, partitions the rows by kind and keeps archived rows out', () => {
  const onToggle = vi.fn()
  const view = render(<ChannelList channels={[b, c, a, d]} archived={[old]} sections={portrait} onToggleSection={onToggle} onSelect={() => {}} />)
  expect(view.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Projeto Alfa', 'Vazia', copy.channels, copy.dms, copy.archived])
  const region = within(view.getByRole('region', { name: 'Projeto Alfa' }))
  expect(region.getAllByRole('button').slice(1).map((row) => row.querySelector('.channel__name')?.textContent)).toEqual(['#alfa', 'Bela', 'Grupo'])
  expect(within(view.getByRole('region', { name: 'Vazia' })).getByText(copy.empty)).toBeTruthy()
  expect(within(view.getByRole('region', { name: copy.channels })).getByRole('button', { name: '#solto' })).toBeTruthy()
  expect(within(view.getByRole('region', { name: copy.dms })).getByText(copy.empty)).toBeTruthy()
  expect(view.container.innerHTML).not.toContain(alfa)
  expect(view.container.innerHTML).not.toContain(empty)
  const button = region.getByRole('button', { name: 'Projeto Alfa' })
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(button.querySelector('svg')?.getAttribute('width')).toBe('12')
  fireEvent.click(button)
  expect(onToggle).toHaveBeenCalledExactlyOnceWith(alfa, true)
})

it('consumes a move focus request when the row is in a different section', () => {
  const props = {
    channels: [a],
    sections: portrait,
    onToggleSection: vi.fn(),
    onSelect: vi.fn(),
    options: { onOpen: vi.fn() },
  }
  const view = render(<ChannelList {...props} />)
  const focused = view.getByRole('button', { name: copy.channels })
  focused.focus()

  const onDone = vi.fn()
  view.rerender(<ChannelList {...props} focusAfterMove={{ id: a.id, to: empty, onDone }} />)

  expect(onDone).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(focused)
})

it.each([
  [{ count: 1, mentions: 2 }, { count: 0, mentions: 3 }, false, '5 menções'],
  [{ count: 2, mentions: 0 }, { count: 0, mentions: 0 }, true, null],
  [{ count: 0, mentions: 0 }, { count: 4, mentions: 0 }, false, null],
] as const)('shows the collapsed aggregate (%j, %j)', (unread, mutedUnread, dot, pill) => {
  const view = render(<ChannelList
    channels={[{ ...a, unread }, { ...b, muted: true, unread: mutedUnread }]}
    sections={{ ...portrait, collapsed: [alfa] }}
    selectedId={a.id}
    onToggleSection={() => {}}
    onSelect={() => {}}
  />)
  const section = view.getByRole('region', { name: 'Projeto Alfa' })
  const region = within(section)
  expect(region.getByRole('button', { name: 'Projeto Alfa' }).getAttribute('aria-expanded')).toBe('false')
  expect(section.querySelector('.channel-list__section-chevron')).toBeTruthy()
  expect(region.getAllByRole('button')).toHaveLength(1)
  expect(region.queryByText(copy.empty)).toBeNull()
  expect(Boolean(region.queryByRole('img', { name: copy.unreadSome }))).toBe(dot)
  expect(section.querySelector('.badge--mention')?.getAttribute('aria-label') ?? null).toBe(pill)
})

it('keeps the bare headings and compose buttons', () => {
  const view = render(<ChannelList channels={[a]} onCompose={() => {}} onSelect={() => {}} />)
  const region = within(view.getByRole('region', { name: copy.channels }))
  expect(region.getByRole('heading', { name: copy.channels }).outerHTML).toBe('<h2 class="channel-list__section-title">Canais</h2>')
  expect(region.getByRole('button', { name: copy.newChannel })).toBeTruthy()
  expect(region.queryByRole('button', { name: copy.channels })).toBeNull()
})

it('offers options only on personal headers and claims the click from a long press', () => {
  vi.useFakeTimers()
  try {
    const onOpen = vi.fn()
    const onToggle = vi.fn()
    const props = { channels: [a], archived: [old], sections: portrait, onToggleSection: onToggle, onSelect: vi.fn() }
    const view = render(<ChannelList {...props} />)
    expect(view.queryByRole('button', { name: new RegExp(`^${fill(copy.sectionOptions, { name: '' })}`) })).toBeNull()
    view.rerender(<ChannelList {...props} sectionOptions={{ onOpen, openId: alfa, held: true }} />)
    const more = view.getByRole('button', { name: fill(copy.sectionOptions, { name: 'Projeto Alfa' }) })
    const label = view.getByRole('button', { name: 'Projeto Alfa' })
    expect(view.getAllByRole('button', { name: new RegExp(`^${fill(copy.sectionOptions, { name: '' })}`) })).toHaveLength(2)
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(more.parentElement?.hasAttribute('data-open')).toBe(true)
    expect(more.parentElement?.hasAttribute('data-held')).toBe(true)
    expect(more.querySelector('svg')?.getAttribute('width')).toBe('14')
    const press = (element: HTMLElement) => {
      fireEvent.pointerDown(element, { pointerId: 1, pointerType: 'touch', clientX: 3, clientY: 3 })
      vi.advanceTimersByTime(500)
      fireEvent.pointerUp(element, { pointerId: 1, pointerType: 'touch' })
      fireEvent.click(element, { detail: 1 })
    }
    press(label)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(alfa, more, label)
    expect(onToggle).not.toHaveBeenCalled()
    fireEvent.click(label)
    expect(onToggle).toHaveBeenCalledExactlyOnceWith(alfa, true)
    for (const name of [copy.channels, copy.dms, fill(copy.archivedCount, { n: 1 })]) {
      press(view.getByRole('button', { name }))
    }
    expect(onOpen).toHaveBeenCalledOnce()
    expect(view.container.innerHTML).not.toContain(alfa)
  } finally {
    vi.useRealTimers()
  }
})
