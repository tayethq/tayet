import { createContext } from 'react'

// The timeline can release its bottom anchor before the toggle and settle after the DOM commits.
export const CardToggleContext = createContext<((line: HTMLButtonElement) => () => void) | null>(null)

// The boxes that scroll a card: the conversation, the thread and Aguardando você (narrow).
export const CARD_SCROLLERS = '.timeline, .thread-panel__root, .thread-panel__replies, .awaiting-screen__body'

// TP3: after "Ver menos", bring the element back into its scroller with the smallest move, never animated.
export function revealInScroller(el: Element): void {
  const scroller = el.closest<HTMLElement>(CARD_SCROLLERS) ?? (document.scrollingElement as HTMLElement | null)
  if (!scroller) return
  const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop
  const bottom = top + (scroller === document.scrollingElement ? window.innerHeight : scroller.clientHeight)
  const box = el.getBoundingClientRect()
  const delta = box.top < top ? box.top - top : box.bottom > bottom ? Math.min(box.bottom - bottom, box.top - top) : 0
  if (delta !== 0) scroller.scrollTop = scroller.scrollTop + delta
}
