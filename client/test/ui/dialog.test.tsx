// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import { Dialog } from '../../src/ui/primitives'

afterEach(cleanup)

describe('Dialog role', () => {
  it('is a dialog by default', () => {
    const { getByRole, queryByRole } = render(
      <Dialog title="Título" onClose={() => {}}>
        corpo
      </Dialog>,
    )
    expect(getByRole('dialog', { name: 'Título' })).toBeTruthy()
    expect(queryByRole('alertdialog')).toBeNull()
  })

  it('takes alertdialog, and nothing else changes', () => {
    const { getByRole, queryByRole } = render(
      <Dialog role="alertdialog" title="Título" onClose={() => {}}>
        corpo
      </Dialog>,
    )
    const surface = getByRole('alertdialog', { name: 'Título' })
    expect(surface.getAttribute('aria-modal')).toBe('true')
    expect(queryByRole('dialog')).toBeNull()
  })
})

describe('Dialog focus and busy state', () => {
  it.each([undefined, 'Close'])('wraps at the first control with close label %s', (closeLabel) => {
    const ui = render(
      <Dialog title="Title" onClose={() => {}} closeLabel={closeLabel} footer={<button>Last</button>}>
        <input aria-label="Name" />
      </Dialog>,
    )
    const first = closeLabel
      ? ui.getByRole('button', { name: closeLabel })
      : ui.getByRole('textbox', { name: 'Name' })
    const last = ui.getByRole('button', { name: 'Last' })
    first.focus()
    expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(first)
  })

  it('sets and clears aria-busy on the surface', () => {
    const close = () => {}
    const ui = render(<Dialog title="Title" onClose={close} busy>Body</Dialog>)
    const dialog = ui.getByRole('dialog', { name: 'Title' })
    expect(dialog.getAttribute('aria-busy')).toBe('true')
    ui.rerender(<Dialog title="Title" onClose={close} busy={false}>Body</Dialog>)
    expect(dialog.getAttribute('aria-busy')).toBeNull()
  })
})
