// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { trapFocusKeyDown, TRAP_TABBABLE } from '../../src/ui/focus-trap'

afterEach(cleanup)

const excludedControls = `
  <button id="disabled" disabled tabindex="0">Disabled</button>
  <button id="programmatic" tabindex="-1">Programmatic</button>
  <input id="hidden" type="hidden" tabindex="0">
`

function mount(markup: string) {
  const onEscape = vi.fn()
  const { container } = render(createElement('div', {
    dangerouslySetInnerHTML: { __html: markup },
    onKeyDown: (event) => trapFocusKeyDown(event, event.currentTarget, onEscape),
  }))
  return { root: container.firstElementChild!, onEscape }
}

it('wraps between textarea and button and closes once on Escape', () => {
  const { root, onEscape } = mount(`
    <textarea aria-label="Notes"></textarea>
    <select aria-label="Choice"><option>One</option></select>
    ${excludedControls}
    <a href="#help">Help</a>
    <button>Done</button>
  `)
  const notes = root.querySelector('textarea')!
  const choice = root.querySelector('select')!
  const help = root.querySelector('a')!
  const done = root.lastElementChild as HTMLButtonElement

  done.focus()
  expect(fireEvent.keyDown(done, { key: 'Tab' })).toBe(false)
  expect(document.activeElement).toBe(notes)
  expect(fireEvent.keyDown(notes, { key: 'Tab', shiftKey: true })).toBe(false)
  expect(document.activeElement).toBe(done)
  expect([...root.querySelectorAll(TRAP_TABBABLE)]).toEqual([notes, choice, help, done])
  fireEvent.keyDown(done, { key: 'Escape' })
  expect(onEscape).toHaveBeenCalledOnce()
})

it('excludes disabled, hidden and programmatic controls at the edges', () => {
  const { root } = mount(`
    ${excludedControls}
    <a id="help" href="#help">Help</a>
    <span id="custom" tabindex="0">Custom control</span>
    <input type="hidden" tabindex="0">
    <select disabled tabindex="0"><option>Disabled</option></select>
    <textarea tabindex="-1"></textarea>
  `)
  const help = root.querySelector<HTMLAnchorElement>('#help')!
  const custom = root.querySelector<HTMLElement>('#custom')!

  help.focus()
  expect(fireEvent.keyDown(help, { key: 'Tab', shiftKey: true })).toBe(false)
  expect(document.activeElement).toBe(custom)
  expect(fireEvent.keyDown(custom, { key: 'Tab' })).toBe(false)
  expect(document.activeElement).toBe(help)
  expect([...root.querySelectorAll(TRAP_TABBABLE)]).toEqual([help, custom])
})
