// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SectionMenu } from '../../src/ui/components/SectionMenu'
import { copy, fill } from '../support/copy'

const L = copy.list
const name = 'Clientes'
const label = fill(L.sectionOptions, { name })
const itemNames = [L.renameSection, L.moveSectionUp, L.moveSectionDown, L.deleteSection]
afterEach(cleanup)

function mount(narrow = false, canMoveUp = true, canMoveDown = true) {
  const origin = render(<nav className="channel-list"><button type="button">Clientes</button><button type="button">⋯</button></nav>)
  const anchor = origin.getByRole('button', { name: '⋯' })
  const returnFocus = origin.getByRole('button', { name })
  const handlers = { onRename: vi.fn(), onMove: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() }
  const w = render(<SectionMenu {...handlers} {...{ name, anchor, returnFocus, narrow, canMoveUp, canMoveDown }} />)
  const surface = within(w.getByRole(narrow ? 'dialog' : 'menu', { name: label }))
  const items = surface.getAllByRole(narrow ? 'button' : 'menuitem')
  return { ...w, ...handlers, surface, items, anchor, origin }
}

it.each([false, true])('presents four commands in order (sheet: %s)', (narrow) => {
  const w = mount(narrow)
  expect(w.items.map((item) => item.textContent)).toEqual(itemNames)
  expect(w.surface.queryAllByRole('separator')).toHaveLength(narrow ? 0 : 1)
  expect(w.items.map((item) => item.querySelector('svg')?.getAttribute('width'))).toEqual(Array(4).fill(narrow ? '20' : undefined))
  expect(document.activeElement).toBe(w.items[0])
  for (const item of w.items) fireEvent.click(item)
  expect(w.onRename).toHaveBeenCalledOnce()
  expect(w.onMove.mock.calls).toEqual([['up'], ['down']])
  expect(w.onDelete).toHaveBeenCalledOnce()
})

it.each([
  [false, false, true], [false, true, false], [false, false, false],
  [true, false, true], [true, true, false], [true, false, false],
])('guards unavailable commands (sheet %s, up %s, down %s)', (narrow, up, down) => {
  const w = mount(narrow, up, down)
  for (const [i, enabled] of [up, down].entries()) {
    const item = w.items[i + 1]!
    expect(item.getAttribute('aria-disabled')).toBe(enabled ? null : 'true')
    if (enabled) continue
    expect(item.hasAttribute('disabled')).toBe(false)
    fireEvent.click(item)
    for (const key of ['Enter', ' ']) fireEvent.keyDown(item, { key })
  }
  expect(w.onMove).not.toHaveBeenCalled()
  expect(w.onClose).not.toHaveBeenCalled()
})

it('walks the disabled items and distinguishes Escape from Tab', () => {
  const w = mount(false, false, false)
  for (const [key, expected] of [['ArrowDown', 1], ['ArrowDown', 2], ['End', 3], ['ArrowDown', 0], ['ArrowUp', 3], ['Home', 0]] as const) {
    fireEvent.keyDown(document.activeElement!, { key })
    expect(document.activeElement).toBe(w.items[expected])
  }
  fireEvent.keyDown(w.items[0]!, { key: 'Escape' })
  expect(w.onClose).toHaveBeenLastCalledWith(true)
  fireEvent.keyDown(w.items[0]!, { key: 'Tab' })
  expect(w.onClose).toHaveBeenLastCalledWith(false)
})

it('leaves the menu open on its own anchor and closes on outside press, list scroll or resize', () => {
  const w = mount()
  fireEvent.pointerDown(w.anchor)
  fireEvent.pointerDown(w.items[0]!)
  expect(w.onClose).not.toHaveBeenCalled()
  fireEvent.pointerDown(document.body)
  fireEvent.scroll(w.origin.getByRole('navigation'))
  fireEvent.resize(window)
  expect(w.onClose.mock.calls).toEqual([[false], [false], [false]])
})
