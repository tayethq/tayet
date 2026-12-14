import { act, fireEvent } from '@testing-library/react'
import { expect } from 'vitest'
import { TRAP_TABBABLE } from '../../src/ui/focus-trap'

function candidates(control: HTMLElement): HTMLElement[] {
  const modal = control.closest('[aria-modal="true"]')!
  return [...modal.querySelectorAll<HTMLElement>(TRAP_TABBABLE)]
}

export function expectForwardTab(from: HTMLElement, to: HTMLElement): void {
  const controls = candidates(from)
  const index = controls.indexOf(from)
  expect(index).toBeGreaterThanOrEqual(0)
  expect(controls[index + 1]).toBe(to)

  // jsdom does not perform native Tab navigation. The trap must leave this step to the browser.
  act(() => from.focus())
  expect(document.activeElement).toBe(from)
  expect(fireEvent.keyDown(from, { key: 'Tab' })).toBe(true)
}

export function expectFieldWrap(field: HTMLElement, last: HTMLElement): void {
  const controls = candidates(last)
  const index = controls.indexOf(field)
  expect(index).toBeGreaterThanOrEqual(0)

  // Take the preceding controls out of the tab order so the real trap must wrap to the field.
  const preceding = controls.slice(0, index)
  const savedTabIndexes = preceding.map((control) => control.getAttribute('tabindex'))
  try {
    preceding.forEach((control) => control.setAttribute('tabindex', '-1'))
    act(() => last.focus())
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(field)
    expect(fireEvent.keyDown(field, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
  } finally {
    preceding.forEach((control, i) => {
      const tabIndex = savedTabIndexes[i]
      if (tabIndex == null) control.removeAttribute('tabindex')
      else control.setAttribute('tabindex', tabIndex)
    })
  }
}
