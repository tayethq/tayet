import { expect, it } from 'vitest'
import { placeSubmenu } from '../../src/ui/components/ConversationMenu'

const root = { left: 20, top: 30, width: 1000, height: 600 }
const menu = { left: 200, top: 120, width: 232, height: 80 }
const item = { left: 204, top: 160, width: 224, height: 36 }
const size = { width: 232, height: 160 }

it('overlaps the right edge of the menu and starts a gap above the item', () => {
  expect(placeSubmenu(item, menu, root, size, 4)).toEqual({ left: 408, top: 126 })
})

it('lifts the submenu at the bottom, limited by the root top', () => {
  expect(placeSubmenu({ ...item, top: 590 }, menu, root, size, 4)).toEqual({ left: 408, top: 440 })
  expect(placeSubmenu(item, menu, { ...root, height: 100 }, size, 4)).toEqual({ left: 408, top: 0 })
})

it('opens left when the submenu would overflow right', () => {
  expect(placeSubmenu(item, { ...menu, left: 700 }, root, size, 4)).toEqual({ left: 452, top: 126 })
})
