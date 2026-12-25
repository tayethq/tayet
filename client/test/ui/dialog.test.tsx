// @vitest-environment jsdom
import { StrictMode, useEffect, useRef } from 'react'
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

function EffectFocus() {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return <button ref={ref}>Effect</button>
}

describe.each([false, true])('Dialog (StrictMode: %s)', (strict) => {
  function setup() {
    const ui = render(<StrictModeWrapper><button>Opener</button></StrictModeWrapper>)
    const close = vi.fn()
    const show = (content: React.ReactNode, keepOpener = true) =>
      ui.rerender(<StrictModeWrapper>{keepOpener && <button>Opener</button>}{content}</StrictModeWrapper>)
    function StrictModeWrapper({ children }: { children: React.ReactNode }) {
      return strict ? <StrictMode>{children}</StrictMode> : children
    }
    const trigger = ui.getByText('Opener')
    trigger.focus()
    return { ui, opener: trigger, close, show }
  }

  it.each(['card', 'autofocus', 'effect'])('keeps initial %s focus through layout replay', async (initial) => {
    const { ui, opener, close, show } = setup()
    show(<Dialog title="Dialog" onClose={close}>
      {initial === 'autofocus' && <button autoFocus>Auto</button>}
      {initial === 'effect' && <EffectFocus />}
    </Dialog>)
    const target = initial === 'card' ? ui.getByRole('dialog') : ui.getByText(initial === 'autofocus' ? 'Auto' : 'Effect')
    await act(async () => {})
    expect(document.activeElement).toBe(target)
    expect(fireEvent.mouseDown(ui.getByRole('dialog').parentElement!)).toBe(false)
    expect(fireEvent.mouseDown(ui.getByRole('dialog'))).toBe(true)
    show(null)
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })

  it('inherits the opener across replacements and preserves each successor’s focus', async () => {
    const { ui, opener, close, show } = setup()
    for (const key of ['first', 'second', 'third']) {
      show(<Dialog key={key} title={key} onClose={close}><button autoFocus>{key} control</button></Dialog>)
      await act(async () => {})
      expect(document.activeElement).toBe(ui.getByText(`${key} control`))
    }
    show(null)
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })

  it.each(['removed', 'explicit', 'null', 'outside'])('handles a %s return target', async (kind) => {
    const { ui, opener, close, show } = setup()
    const outside = document.createElement('button')
    document.body.append(outside)
    try {
      show(<Dialog title="Dialog" onClose={close}
        returnFocus={kind === 'explicit' ? outside : kind === 'null' ? null : undefined}>Content</Dialog>)
      if (kind === 'outside') outside.focus()
      expect(document.activeElement).toBe(kind === 'outside' ? outside : ui.getByRole('dialog'))
      show(null, kind !== 'removed')
      await act(async () => {})
      expect(document.activeElement).toBe(['explicit', 'outside'].includes(kind) ? outside : document.body)
      expect(opener.isConnected).toBe(kind !== 'removed')
    } finally {
      outside.remove()
    }
  })

  it.each(['removed', 'disabled', 'inert'])('recovers from a %s control', async (kind) => {
    const { ui, close, show } = setup()
    function update(blocked: boolean) {
      show(<Dialog title="Dialog" onClose={close}>
        <div inert={kind === 'inert' && blocked}>
          {(kind !== 'removed' || !blocked) && <button disabled={kind === 'disabled' && blocked}>Save</button>}
        </div>
      </Dialog>)
    }
    update(false)
    const save = ui.getByText('Save')
    save.focus()
    update(true)
    // jsdom leaves a disabled button focused. Simulate Chromium's native focus loss.
    if (kind === 'disabled') save.blur()
    const card = ui.getByRole('dialog')
    await waitFor(() => expect(document.activeElement).toBe(card))
    update(false)
    await waitFor(() => expect(document.activeElement).toBe(kind === 'removed' ? card : save))
  })

  it.each(['another control', 'the card again', 'outside'])('abandons recovery after choosing %s', async (choice) => {
    const { ui, opener, close, show } = setup()
    const update = (disabled: boolean) => show(<Dialog title="Dialog" onClose={close}>
      <button disabled={disabled}>Save</button><button>Other</button>
    </Dialog>)
    update(false)
    ui.getByText('Save').focus()
    update(true)
    const card = ui.getByRole('dialog')
    await waitFor(() => expect(document.activeElement).toBe(card))
    const target = choice === 'outside' ? opener : ui.getByText('Other')
    target.focus()
    if (choice === 'the card again') card.focus()
    update(false)
    await act(async () => {})
    expect(document.activeElement).toBe(choice === 'the card again' ? card : target)
  })

  it('contains Tab on an empty card and preserves wrapping with controls', () => {
    const { ui, close, show } = setup()
    show(<Dialog title="Dialog" onClose={close}>Empty</Dialog>)
    const card = ui.getByRole('dialog')
    expect(fireEvent.keyDown(card, { key: 'Tab' })).toBe(false)
    expect(fireEvent.keyDown(card, { key: 'Tab', shiftKey: true })).toBe(false)
    show(<Dialog title="Dialog" onClose={close}><button>First</button><button>Last</button></Dialog>)
    expect(fireEvent.keyDown(card, { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(card, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(ui.getByText('Last'))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(ui.getByText('First'))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(ui.getByText('Last'))
  })

  it('routes Escape to Back when present and leaves the close button on Close', () => {
    const { ui, close, show } = setup()
    const back = vi.fn()
    show(<Dialog title="Dialog" onClose={close}>Content</Dialog>)
    fireEvent.keyDown(ui.getByRole('dialog'), { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
    show(<Dialog title="Dialog" onClose={close} onBack={back} closeLabel="Close">Content</Dialog>)
    fireEvent.keyDown(ui.getByRole('dialog'), { key: 'Escape' })
    expect(back).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledTimes(1)
    fireEvent.click(ui.getByRole('button', { name: 'Close' }))
    expect(close).toHaveBeenCalledTimes(2)
  })
})

it('styles the focused card and shares the wide and touch targets with Back', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8')
  expect(css).toMatch(/\.ui-dialog:focus\s*\{\s*outline: none;/)
  expect(css).toMatch(/\.ui-dialog\s*\{[^}]*28px/)
  expect(css).toMatch(/@media \(pointer: coarse\), \(width < 728px\)\s*\{(?:(?!@media)[\s\S])*?\.ui-dialog__hit\s*\{[^}]*var\(--density-touch-floor\)/)
})
