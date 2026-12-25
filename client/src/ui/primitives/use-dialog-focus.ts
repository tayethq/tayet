import { useLayoutEffect, useRef, useState } from 'react'

const openers = new WeakMap<HTMLElement, HTMLElement | null>()

function usable(element: HTMLElement): boolean {
  return element.isConnected && !element.matches(':disabled') && !element.closest('[inert]')
}

export function useDialogFocus(returnFocus?: HTMLElement | null) {
  const surface = useRef<HTMLDivElement>(null)
  const mount = useRef(0)
  const [opener] = useState(() => {
    if (returnFocus !== undefined) return returnFocus
    const active = document.activeElement
    if (!(active instanceof HTMLElement)) return null
    const previous = active.closest<HTMLElement>('.ui-dialog')
    const inherited = previous ? openers.get(previous) : undefined
    return inherited === undefined ? active : inherited
  })

  useLayoutEffect(() => {
    const card = surface.current!
    const run = ++mount.current
    openers.set(card, opener)
    if (!card.contains(document.activeElement)) card.focus({ preventScroll: true })
    let last = document.activeElement as HTMLElement | null
    let restore: HTMLElement | null = null
    const remember = (event: FocusEvent) => {
      const target = event.target
      if (target === document.body) return
      last = target instanceof HTMLElement && card.contains(target) ? target : null
      restore = null
    }
    const observer = new MutationObserver(() => {
      const active = document.activeElement
      if (last && (active === document.body || (active instanceof HTMLElement && card.contains(active) && !usable(active)))) {
        const lost = last
        card.focus({ preventScroll: true })
        restore = lost !== card && lost.isConnected ? lost : null
      } else if (restore && active === card && usable(restore)) {
        const control = restore
        restore = null
        control.focus({ preventScroll: true })
      }
    })
    document.addEventListener('focusin', remember)
    observer.observe(card, { childList: true, subtree: true, attributeFilter: ['disabled', 'inert'] })
    return () => {
      observer.disconnect()
      document.removeEventListener('focusin', remember)
      const canReturn = () => document.activeElement === document.body || card.contains(document.activeElement)
      if (!canReturn()) return
      // Recheck after the commit. A successor may have focused its own control, or
      // StrictMode may have replayed this effect on the same card.
      queueMicrotask(() => {
        if (run === mount.current && canReturn() && opener?.isConnected) opener.focus({ preventScroll: true })
      })
    }
  }, [opener])

  return surface
}
