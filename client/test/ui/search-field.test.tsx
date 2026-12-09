// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import type { Acl, ChannelId } from '@tayet/client'
import { SearchField } from '../../src/ui/components/SearchField'
import { useSearch } from '../../src/ui/useSearch'

// Manifest workspace.md §8 items 1–3 (U3/U7): the field, the ⌘K/Ctrl+K focus, the scope chip, ✕ and
// Esc, the focus hint. Driven through useSearch, as the App wires it.

const acl = { searchMessages: async () => [], getMembers: async () => [] } as unknown as Acl

function Harness({ current, onSubmit }: { current?: ChannelId; onSubmit?: () => void }) {
  const s = useSearch(acl, current)
  return (
    <SearchField
      query={s.query}
      onQuery={s.setQuery}
      scoped={s.scoped}
      onToggleScope={s.toggleScope}
      onClear={s.clear}
      onSubmit={onSubmit}
    />
  )
}

const field = () => screen.getByRole('textbox', { name: 'Buscar mensagens' }) as HTMLInputElement

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('search field (workspace.md §8 items 1–3)', () => {
  it('at rest: placeholder and the shortcut hint, no chip, no clear', () => {
    render(<Harness current={'c1' as ChannelId} />)
    expect(field().placeholder).toBe('buscar')
    expect(document.querySelector('.search__kbd')?.textContent).toMatch(/^(⌘K|Ctrl K)$/)
    expect(screen.queryByRole('button', { name: /nesta conversa/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Limpar busca' })).toBeNull()
  })

  it('⌘K and Ctrl+K focus the field from anywhere, and the browser default is prevented', () => {
    render(
      <>
        <button type="button">elsewhere</button>
        <Harness />
      </>,
    )
    screen.getByRole('button', { name: 'elsewhere' }).focus()
    const meta = fireEvent.keyDown(document.body, { key: 'k', metaKey: true })
    expect(meta).toBe(false)
    expect(document.activeElement).toBe(field())
    screen.getByRole('button', { name: 'elsewhere' }).focus()
    fireEvent.keyDown(document.body, { key: 'K', ctrlKey: true })
    expect(document.activeElement).toBe(field())
    // A plain k is typing, not the shortcut.
    screen.getByRole('button', { name: 'elsewhere' }).focus()
    expect(fireEvent.keyDown(document.body, { key: 'k' })).toBe(true)
  })

  it('focused without text shows the hint; typing replaces it', () => {
    render(<Harness />)
    expect(screen.queryByText('Busque em todas as suas conversas')).toBeNull()
    fireEvent.focus(field())
    expect(screen.getByText('Busque em todas as suas conversas')).toBeTruthy()
    fireEvent.change(field(), { target: { value: 'pr' } })
    expect(screen.queryByText('Busque em todas as suas conversas')).toBeNull()
    expect(document.querySelector('.search__kbd')).toBeNull()
  })

  it('with text and an open conversation: the chip toggles the scope', () => {
    render(<Harness current={'c1' as ChannelId} />)
    fireEvent.change(field(), { target: { value: 'protótipo' } })
    const chip = screen.getByRole('button', { name: 'nesta conversa' })
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(chip)
    const on = screen.getByRole('button', { name: 'nesta conversa ✓' })
    expect(on.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(on)
    expect(screen.getByRole('button', { name: 'nesta conversa' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('no chip without an open conversation', () => {
    render(<Harness />)
    fireEvent.change(field(), { target: { value: 'protótipo' } })
    expect(screen.queryByRole('button', { name: /nesta conversa/ })).toBeNull()
  })

  it('✕ and Esc clear the term and the scope', () => {
    render(<Harness current={'c1' as ChannelId} />)
    fireEvent.change(field(), { target: { value: 'protótipo' } })
    fireEvent.click(screen.getByRole('button', { name: 'nesta conversa' }))
    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }))
    expect(field().value).toBe('')
    fireEvent.change(field(), { target: { value: 'protótipo' } })
    expect(screen.getByRole('button', { name: 'nesta conversa' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(field().value).toBe('')
  })

  it('Enter submits (opens the first result)', () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    fireEvent.change(field(), { target: { value: 'protótipo' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})

// The hint sits above the list: its exit must not move the list under a press that blurred the field, or
// the release lands elsewhere and the row's click is lost (fix/search-hint-click, SH1).
describe('search hint exit around a press', () => {
  const HINT = 'Busque em todas as suas conversas'
  const hint = () => screen.queryByText(HINT)
  const tick = () => act(() => vi.advanceTimersByTime(0))

  function setup() {
    vi.useFakeTimers()
    render(
      <>
        <button type="button">row</button>
        <Harness />
      </>,
    )
    act(() => field().focus())
    expect(hint()).toBeTruthy()
    return screen.getByRole('button', { name: 'row' })
  }

  // A press on the row while the field is focused, then the blur its default action causes.
  function pressAndBlur(target: HTMLElement, pointerId = 1) {
    fireEvent.pointerDown(target, { pointerId })
    act(() => field().blur())
  }

  it('a blur by keyboard hides the hint at once', () => {
    setup()
    act(() => field().blur())
    expect(hint()).toBeNull()
  })

  it('a blur during a press keeps the hint until the release, and it goes one macrotask later', () => {
    const row = setup()
    pressAndBlur(row)
    tick()
    expect(hint()).toBeTruthy()
    // Another pointer's release does not end this press.
    fireEvent.pointerUp(row, { pointerId: 2 })
    tick()
    expect(hint()).toBeTruthy()
    fireEvent.pointerUp(row, { pointerId: 1 })
    expect(hint()).toBeTruthy()
    tick()
    expect(hint()).toBeNull()
  })

  it('a cancelled press ends the wait the same way', () => {
    const row = setup()
    pressAndBlur(row)
    fireEvent.pointerCancel(row, { pointerId: 1 })
    expect(hint()).toBeTruthy()
    tick()
    expect(hint()).toBeNull()
  })

  it('a press released while the field keeps the focus does not delay a later blur', () => {
    const row = setup()
    fireEvent.pointerDown(row, { pointerId: 1 })
    fireEvent.pointerUp(row, { pointerId: 1 })
    act(() => field().blur())
    expect(hint()).toBeNull()
  })

  it('the focus back on the field before the end cancels the exit', () => {
    const row = setup()
    pressAndBlur(row)
    act(() => field().focus())
    fireEvent.pointerUp(row, { pointerId: 1 })
    tick()
    expect(hint()).toBeTruthy()
    // Also between the release and the macrotask.
    pressAndBlur(row)
    fireEvent.pointerUp(row, { pointerId: 1 })
    act(() => field().focus())
    tick()
    expect(hint()).toBeTruthy()
    // And the field still leaves normally afterwards.
    act(() => field().blur())
    expect(hint()).toBeNull()
  })

  it("the window's blur ends the wait (the release may never come)", () => {
    const row = setup()
    pressAndBlur(row)
    expect(hint()).toBeTruthy()
    act(() => {
      window.dispatchEvent(new FocusEvent('blur'))
    })
    expect(hint()).toBeNull()
  })

  it('unmounting in the middle leaves no listener and no timer', () => {
    const docAdd = vi.spyOn(document, 'addEventListener')
    const docRemove = vi.spyOn(document, 'removeEventListener')
    const winAdd = vi.spyOn(window, 'addEventListener')
    const winRemove = vi.spyOn(window, 'removeEventListener')
    const row = setup()
    pressAndBlur(row)
    cleanup()
    // A release after the unmount schedules nothing.
    const schedule = vi.spyOn(globalThis, 'setTimeout')
    fireEvent.pointerUp(document.body, { pointerId: 1 })
    expect(schedule).not.toHaveBeenCalled()
    // Every listener this component added is removed (the same function, the same phase).
    const balanced = (add: typeof docAdd, remove: typeof docRemove, type: string) => {
      const added = add.mock.calls.filter((c) => c[0] === type)
      const removed = remove.mock.calls.filter((c) => c[0] === type)
      for (const a of added) expect(removed.some((r) => r[1] === a[1] && Boolean(r[2]) === Boolean(a[2]))).toBe(true)
      return added.length
    }
    expect(balanced(docAdd, docRemove, 'pointerup')).toBeGreaterThan(0)
    expect(balanced(docAdd, docRemove, 'pointercancel')).toBeGreaterThan(0)
    expect(balanced(docAdd, docRemove, 'pointerdown')).toBeGreaterThan(0)
    expect(balanced(winAdd, winRemove, 'blur')).toBeGreaterThan(0)
    balanced(docAdd, docRemove, 'keydown')
  })

  it('unmounting between the release and the macrotask clears the timer', () => {
    const row = setup()
    pressAndBlur(row)
    const schedule = vi.spyOn(globalThis, 'setTimeout')
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    fireEvent.pointerUp(row, { pointerId: 1 })
    // The release schedules the exit, and only it.
    expect(schedule).toHaveBeenCalledTimes(1)
    const id = schedule.mock.results[0]?.value as unknown
    cleanup()
    expect(clear).toHaveBeenCalledWith(id)
  })
})
