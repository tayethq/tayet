// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MentionGroup, Person, RichInline, UserId } from '../../src/acl'
import { GroupMention } from '../../src/ui/components/GroupMention'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const id = '01234567-abcd-4321-8abc-000000000001' as MentionGroup['id']
const node: Extract<RichInline, { group: MentionGroup['id'] }> = { t: 'mention', group: id, handle: 'backend' }
const people: Person[] = ['Zoe', 'Daniel', 'Chloe', 'Ana', 'Eva', 'Bia'].map((displayName) => ({
  user: { id: displayName as UserId, displayName, kind: 'member' }, pending: false, self: false,
}))
const group: MentionGroup = {
  id, active: true, handle: 'platform', name: 'Platform', members: people.map((p) => p.user.id), description: 'Deploys',
}

function open() {
  const view = render(<><GroupMention node={node} context={{ groups: [group], people }} /><button type="button">Outside</button></>)
  const pill = view.getByRole('button', { name: '@backend' })
  expect(pill.getAttribute('aria-haspopup')).toBe('dialog')
  pill.focus()
  fireEvent.click(pill)
  return { ...view, pill, detail: view.getByRole('dialog', { name: 'Grupo @platform' }) }
}

it.each([undefined, { ...group, active: false }])('renders recorded text when the group is unavailable (%j)', (entry) => {
  const view = render(<GroupMention node={node} context={{ groups: entry ? [entry] : [] }} />)
  expect(view.getByText('@backend').tagName).toBe('SPAN')
  expect(view.queryByRole('button')).toBeNull()
})

it('opens the portal with current group data, sorted members and focus, and Escape restores the pill', () => {
  const view = open()
  expect(view.detail.parentElement).toBe(document.body)
  expect(document.activeElement).toBe(view.detail)
  expect(view.getAllByRole('listitem').map((item) => item.lastChild?.textContent)).toEqual(['Ana', 'Bia', 'Chloe', 'Daniel', 'Eva'])
  expect(view.getByText('6 pessoas')).toBeTruthy()
  expect(view.getByText('e mais 1')).toBeTruthy()
  expect(document.body.innerHTML).not.toContain(id)
  fireEvent.keyDown(view.detail, { key: 'Escape' })
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(view.pill)
})

it('does not trap Tab and closes when focus moves away', () => {
  const view = open()
  expect(fireEvent.keyDown(view.detail, { key: 'Tab' })).toBe(true)
  const outside = view.getByRole('button', { name: 'Outside' })
  act(() => outside.focus())
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(outside)
})

it('closes when focus returns to the pill and then leaves the wrapper', () => {
  const view = open()
  act(() => view.pill.focus())
  expect(view.queryByRole('dialog')).not.toBeNull()
  act(() => view.getByRole('button', { name: 'Outside' }).focus())
  expect(view.queryByRole('dialog')).toBeNull()
})

it('closes on an outside mousedown', () => {
  const view = open()
  fireEvent.mouseDown(view.getByRole('button', { name: 'Outside' }))
  expect(view.queryByRole('dialog')).toBeNull()
})

it('keeps focus in the popover until a second pill click closes it', () => {
  const view = open()
  // WebKit can blur the panel on mousedown without focusing the button.
  if (fireEvent.mouseDown(view.pill, { button: 0, cancelable: true })) act(() => view.detail.blur())
  expect(document.activeElement).toBe(view.detail)
  fireEvent.click(view.pill)
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(view.pill)
})

it.each([{ top: 650, max: '' }, { top: 500, max: '492px' }])('opens above at the viewport edge ($top)', ({ top, max }) => {
  const height = max ? 1000 : 180
  const mock = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('group-mention__popover')
      ? new DOMRect(0, 0, 280, height)
      : new DOMRect(1000, top, 30, 20)
  })
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720)
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1180)
  document.documentElement.style.setProperty('--space-8', '8px')
  try {
    const view = open()
    expect(view.detail.style.left).toBe('900px')
    expect(view.detail.style.top).toBe('')
    expect(view.detail.style.bottom).toBe(`${720 - top + 8}px`)
    expect(view.detail.style.maxHeight).toBe(max)
  } finally {
    document.documentElement.style.removeProperty('--space-8')
    mock.mockRestore()
  }
})

it('closes when the scroll ancestor moves, and allows scrolling the detail itself', () => {
  const view = render(<div className="thread-panel__root"><GroupMention node={node} context={{ groups: [group], people }} /></div>)
  fireEvent.click(view.getByRole('button', { name: '@backend' }))
  fireEvent.scroll(view.getByRole('dialog'))
  expect(view.queryByRole('dialog')).not.toBeNull()
  fireEvent.scroll(view.container.querySelector('.thread-panel__root')!)
  expect(view.queryByRole('dialog')).toBeNull()
})
