// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, SectionId } from '../../src/acl'
import { ConversationMenu, optionsLabel } from '../../src/ui/components/ConversationMenu'
import { copy } from '../support/copy'

const L = copy.list
const alfa = 'section-alfa' as SectionId
const beta = 'section-beta' as SectionId
const personal = [{ id: alfa, name: 'Alfa' }, { id: beta, name: 'Beta' }]
const channel: Channel = { id: 'alfa' as ChannelId, name: '#alfa', kind: 'public', memberCount: 1, unread: { count: 0, mentions: 0 } }
afterEach(cleanup)

function mount({ current = null, sections = personal, wired = true }: { current?: SectionId | null; sections?: typeof personal; wired?: boolean } = {}) {
  const list = document.createElement('nav')
  list.className = 'channel-list'
  const anchor = list.appendChild(document.createElement('button'))
  document.body.appendChild(list)
  const move = { sections, current, onMove: vi.fn(), onCreate: vi.fn() }
  const view = render(<ConversationMenu channel={channel} anchor={anchor} pending={false} onPick={vi.fn()}
    onClose={() => view.unmount()} move={wired ? move : undefined} />)
  const main = view.getByRole('menu', { name: optionsLabel(channel) })
  const submenu = () => view.getByRole('menu', { name: L.moveToMenu })
  const opener = () => within(main).getByRole('menuitem', { name: L.moveTo })
  return { ...view, list, main, move, submenu, opener }
}

afterEach(() => document.querySelectorAll('body > .channel-list').forEach((list) => list.remove()))
const key = (value: string) => fireEvent.keyDown(document.activeElement!, { key: value })

it('keeps the one-item menu when moving is unwired', () => {
  const w = mount({ wired: false })
  expect(within(w.main).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([L.mute])
})

it.each([null, alfa])('renders the radios in portrait order and marks the current placement %s', (current) => {
  const w = mount({ current })
  expect(within(w.main).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([L.mute, L.moveTo])
  expect(w.opener().getAttribute('aria-haspopup')).toBe('menu')
  expect(w.opener().getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(w.opener())
  expect(w.opener().getAttribute('aria-expanded')).toBe('true')
  const sub = within(w.submenu())
  expect(w.submenu().parentElement).toBe(w.main.parentElement)
  expect(sub.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['Alfa', 'Beta', L.defaultSection])
  expect(sub.getByRole('menuitemradio', { checked: true }).textContent).toBe(current === alfa ? 'Alfa' : L.defaultSection)
  expect(sub.getByRole('separator')).toBeTruthy()
  expect(sub.getByRole('menuitem', { name: L.newSection })).toBeTruthy()
  expect(w.container.innerHTML).not.toContain(alfa)
})

it('omits the separator and scrolling group with no personal section', () => {
  const w = mount({ sections: [] })
  fireEvent.click(w.opener())
  expect(within(w.submenu()).queryByRole('separator')).toBeNull()
  expect(w.submenu().querySelector('.conversation-move__sections')).toBeNull()
  expect(within(w.submenu()).getByRole('menuitemradio', { checked: true }).textContent).toBe(L.defaultSection)
})

it.each(['ArrowRight', 'Enter', ' '])('opens with %s and navigates the full submenu', (activation) => {
  const w = mount()
  key('ArrowDown')
  expect(document.activeElement).toBe(w.opener())
  key(activation)
  const sub = within(w.submenu())
  expect(document.activeElement).toBe(sub.getByRole('menuitemradio', { name: L.defaultSection }))
  key('ArrowDown')
  expect(document.activeElement).toBe(sub.getByRole('menuitem', { name: L.newSection }))
  key('ArrowDown')
  expect(document.activeElement).toBe(sub.getByRole('menuitemradio', { name: 'Alfa' }))
  key('ArrowUp')
  expect(document.activeElement).toBe(sub.getByRole('menuitem', { name: L.newSection }))
  key('Home')
  expect(document.activeElement).toBe(sub.getByRole('menuitemradio', { name: 'Alfa' }))
  key('End')
  expect(document.activeElement).toBe(sub.getByRole('menuitem', { name: L.newSection }))
  key('ArrowLeft')
  expect(w.queryByRole('menu', { name: L.moveToMenu })).toBeNull()
  expect(document.activeElement).toBe(w.opener())
  key('ArrowRight')
  key('Escape')
  expect(w.queryByRole('menu', { name: L.moveToMenu })).toBeNull()
  expect(document.activeElement).toBe(w.opener())
  key('ArrowRight')
  key('Tab')
  expect(w.queryByRole('menu')).toBeNull()
})

it('opens by mouse without moving focus, and closes on entering mute', () => {
  const w = mount()
  const mute = within(w.main).getByRole('menuitem', { name: L.mute })
  fireEvent.pointerOver(w.opener(), { pointerType: 'mouse' })
  expect(w.submenu()).toBeTruthy()
  expect(document.activeElement).toBe(mute)
  fireEvent.pointerOver(mute, { pointerType: 'mouse' })
  expect(w.queryByRole('menu', { name: L.moveToMenu })).toBeNull()
})

it.each(['outside', 'scroll', 'resize'])('closes both menus on %s', (event) => {
  const w = mount()
  fireEvent.click(w.opener())
  fireEvent.pointerDown(w.submenu())
  expect(w.submenu()).toBeTruthy()
  if (event === 'outside') fireEvent.pointerDown(document.body)
  if (event === 'scroll') fireEvent.scroll(w.list)
  if (event === 'resize') fireEvent(window, new Event('resize'))
  expect(w.queryByRole('menu')).toBeNull()
})

it.each([['Beta', beta], [L.defaultSection, null]] as const)('hands off the selected destination %s', (name, id) => {
  const w = mount({ current: alfa })
  fireEvent.click(w.opener())
  fireEvent.click(within(w.submenu()).getByRole('menuitemradio', { name }))
  expect(w.move.onMove).toHaveBeenCalledExactlyOnceWith(id)
})

it('closes without calling the move verb when the checked item is picked', () => {
  const w = mount({ current: alfa })
  fireEvent.click(w.opener())
  fireEvent.click(within(w.submenu()).getByRole('menuitemradio', { checked: true }))
  expect(w.move.onMove).not.toHaveBeenCalled()
  expect(w.queryByRole('menu')).toBeNull()
})
