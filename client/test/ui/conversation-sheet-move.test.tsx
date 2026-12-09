// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, SectionId } from '../../src/acl'
import { ConversationSheet } from '../../src/ui/components/ConversationMenu'
import { copy } from '../support/copy'

const L = copy.list
const alfa = 'section-alfa' as SectionId
const beta = 'section-beta' as SectionId
const channel: Channel = { id: 'alfa' as ChannelId, name: '#alfa', kind: 'public', memberCount: 1, unread: { count: 0, mentions: 0 } }
afterEach(cleanup)

function mount(sections = [{ id: alfa, name: 'Alfa' }, { id: beta, name: 'Beta' }]) {
  const move = { sections, current: sections.length ? alfa : null, onMove: vi.fn(), onCreate: vi.fn() }
  const view = render(<ConversationSheet channel={channel} pending={false} onPick={vi.fn()} onClose={vi.fn()}
    returnFocus={null} move={move} />)
  const dialog = view.getByRole('dialog')
  const sheet = within(dialog)
  const open = () => fireEvent.click(sheet.getByRole('button', { name: L.moveTo }))
  const menu = () => within(sheet.getByRole('menu', { name: L.moveToMenu }))
  return { ...view, move, dialog, sheet, open, menu }
}

it('switches screens in one dialog, explicitly focuses the checked row and opener, and traps Tab on both screens', () => {
  const w = mount()
  expect(w.sheet.getAllByRole('button').map((button) => button.textContent)).toEqual([L.mute, L.moveTo])
  w.open()
  expect(w.getByRole('dialog')).toBe(w.dialog)
  expect(w.sheet.getByText(L.moveTo)).toBeTruthy()
  const back = w.sheet.getByRole('button', { name: L.back })
  const menu = w.menu()
  expect(menu.getAllByRole('menuitemradio').map((row) => row.textContent)).toEqual(['Alfa', 'Beta', L.defaultSection])
  expect(menu.getByRole('separator')).toBeTruthy()
  expect(document.activeElement).toBe(menu.getByRole('menuitemradio', { name: 'Alfa', checked: true }))
  const create = menu.getByRole('menuitem', { name: L.newSection })
  back.focus()
  expect(fireEvent.keyDown(back, { key: 'Tab', shiftKey: true })).toBe(false)
  expect(document.activeElement).toBe(create)
  expect(fireEvent.keyDown(create, { key: 'Tab' })).toBe(false)
  expect(document.activeElement).toBe(back)
  fireEvent.click(back)
  expect(w.sheet.queryByRole('menu')).toBeNull()
  const opener = w.sheet.getByRole('button', { name: L.moveTo })
  expect(document.activeElement).toBe(opener)
  expect(fireEvent.keyDown(opener, { key: 'Tab' })).toBe(false)
  expect(document.activeElement).toBe(w.sheet.getByRole('button', { name: L.mute }))
})

it.each([['Beta', beta], [L.defaultSection, null]] as const)('hands off the destination %s', (name, id) => {
  const w = mount()
  w.open()
  fireEvent.click(w.menu().getByRole('menuitemradio', { name }))
  expect(w.move.onMove).toHaveBeenCalledExactlyOnceWith(id)
})

it('omits the separator with no sections and invokes create', () => {
  const w = mount([])
  w.open()
  expect(w.menu().queryByRole('separator')).toBeNull()
  expect(w.menu().getByRole('menuitemradio', { checked: true }).textContent).toBe(L.defaultSection)
  fireEvent.click(w.menu().getByRole('menuitem', { name: L.newSection }))
  expect(w.move.onCreate).toHaveBeenCalledOnce()
})
