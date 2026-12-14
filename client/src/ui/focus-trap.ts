// Shared modal focus trap. Esc closes the overlay. Tab and Shift+Tab wrap between the last and
// first tabbable descendants in DOM order, leaving interior navigation to the browser.
export const TRAP_BUTTONS = 'button:not([disabled])'
export const TRAP_TABBABLE =
  ':is(button,input,textarea,select,a[href],[tabindex]):not(:disabled,input[type="hidden"],[tabindex="-1"])'

export function trapFocusKeyDown(
  e: React.KeyboardEvent,
  root: HTMLElement | null,
  onEscape: () => void,
  selector: string = TRAP_TABBABLE,
): void {
  if (e.key === 'Escape') {
    e.stopPropagation()
    onEscape()
    return
  }
  if (e.key !== 'Tab' || !root) return
  const focusables = root.querySelectorAll<HTMLElement>(selector)
  if (focusables.length === 0) return
  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
  const active = document.activeElement
  if (e.shiftKey && active === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}
