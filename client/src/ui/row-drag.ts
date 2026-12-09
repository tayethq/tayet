import { useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, MouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { ChannelId, Sections } from '@tayet/client'
import { isNarrowWindow } from './narrow'

export const DRAG_START_PX = 5
export const DRAG_EDGE_PX = 32
export const DRAG_SCROLL_STEP_PX = 8

type Section = Sections['collapsed'][number]
type Point = { x: number; y: number }
type Pointer = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'button' | 'clientX' | 'clientY'>
type Press = { pointerId: number; button: HTMLButtonElement; id: ChannelId; start: Point; grab: Point }
type Gesture = Press & ({ phase: 'pressed' } | { phase: 'dragging'; last: Point; list: HTMLElement | null })

interface DragCoreOptions {
  document: Document
  window: Window
  frame: { request: (callback: FrameRequestCallback) => number; cancel: (id: number) => void }
  hitTest: (x: number, y: number) => Section | null
  canDrop: (key: Section) => boolean
  scroller: () => HTMLElement | null
  allow: () => boolean
  onStart: (id: ChannelId, button: HTMLButtonElement, grab: Point) => void
  onMove: (point: Point) => void
  onTarget: (key: Section | null) => void
  onDrop: (key: Section) => void
  onEnd: () => void
}

const pressEvents = ['pointermove', 'pointerup', 'pointercancel'] as const

export function createRowDrag(options: DragCoreOptions) {
  const { frame, hitTest, canDrop, scroller, allow, onStart, onMove, onTarget, onDrop, onEnd } = options
  let gesture: Gesture | null = null
  let target: Section | null = null
  let pending: number | null = null
  let click = false
  let finishing = false

  const retarget = (point: Point): void => {
    const key = hitTest(point.x, point.y)
    const next = key !== null && canDrop(key) ? key : null
    if (next === target) return
    target = next
    onTarget(next)
  }
  const scroll = (): void => {
    if (gesture?.phase === 'dragging') retarget(gesture.last)
  }
  const direction = ({ list, last }: Extract<Gesture, { phase: 'dragging' }>): number => {
    if (!list) return 0
    const { top, bottom } = list.getBoundingClientRect()
    if (last.y < top + DRAG_EDGE_PX && list.scrollTop > 0) return -1
    if (last.y > bottom - DRAG_EDGE_PX && list.scrollTop + list.clientHeight < list.scrollHeight) return 1
    return 0
  }
  const stopFrame = (): void => {
    if (pending !== null) frame.cancel(pending)
    pending = null
  }
  const edge = (): void => {
    if (gesture?.phase !== 'dragging' || direction(gesture) === 0) stopFrame()
    else if (pending === null) pending = frame.request(step)
  }
  const step = (): void => {
    pending = null
    if (gesture?.phase !== 'dragging' || !gesture.list) return
    const { list, last } = gesture
    const delta = direction(gesture) * DRAG_SCROLL_STEP_PX
    if (!delta) return
    list.scrollTop = Math.min(list.scrollHeight - list.clientHeight, Math.max(0, list.scrollTop + delta))
    retarget(last)
    edge()
  }

  const keydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
    }
    finish()
  }
  const lost = (e: PointerEvent): void => {
    if (e.pointerId === gesture?.pointerId) finish()
  }
  const hidden = (): void => { if (options.document.hidden) finish() }
  const resize = (): void => { if (!allow()) finish() }
  const listenForDrag = ({ button, list }: Extract<Gesture, { phase: 'dragging' }>, add: boolean): void => {
    const method = add ? 'addEventListener' : 'removeEventListener'
    options.document[method]('keydown', keydown as EventListener, true)
    options.document[method]('visibilitychange', hidden)
    options.window[method]('blur', finish)
    options.window[method]('resize', resize)
    button[method]('pointercancel', lost as EventListener)
    button[method]('lostpointercapture', lost as EventListener)
    list?.[method]('scroll', scroll)
  }

  function finish(): void {
    if (!gesture || finishing) return
    finishing = true
    if (gesture.phase === 'dragging') {
      const { button, pointerId } = gesture
      stopFrame()
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId)
      listenForDrag(gesture, false)
    }
    for (const type of pressEvents) options.document.removeEventListener(type, pointer, true)
    if (gesture.phase === 'dragging') {
      if (target !== null) {
        target = null
        onTarget(null)
      }
      onEnd()
    }
    gesture = null
    finishing = false
  }

  function pointer(e: PointerEvent): void {
    if (!gesture || finishing || e.pointerId !== gesture.pointerId) return
    if (e.type === 'pointercancel') return finish()
    if (e.type === 'pointerup') {
      if (gesture.phase === 'dragging') retarget(gesture.last)
      const dropped = target
      finish()
      if (dropped !== null) onDrop(dropped)
      return
    }
    const last = { x: e.clientX, y: e.clientY }
    if (gesture.phase === 'pressed') {
      const { button, start, grab, id, pointerId } = gesture
      if (Math.hypot(last.x - start.x, last.y - start.y) <= DRAG_START_PX) return
      if (!allow() || !button.isConnected) return finish()
      button.setPointerCapture(pointerId)
      click = true
      const active = gesture = { ...gesture, phase: 'dragging', last, list: scroller() }
      onStart(id, button, grab)
      if (gesture !== active) return
      listenForDrag(active, true)
    }
    gesture.last = last
    onMove(last)
    retarget(last)
    edge()
  }

  return {
    down(p: Pointer, id: ChannelId, button: HTMLButtonElement): void {
      if (gesture?.phase === 'dragging') return
      click = false
      finish()
      if (p.pointerType !== 'mouse' || p.button !== 0 || !allow()) return
      const { left, top } = button.getBoundingClientRect()
      const start = { x: p.clientX, y: p.clientY }
      gesture = { phase: 'pressed', pointerId: p.pointerId, id, button, start, grab: { x: start.x - left, y: start.y - top } }
      for (const type of pressEvents) options.document.addEventListener(type, pointer, { capture: true, passive: true })
    },
    claimClick(detail: number): boolean {
      if (detail <= 0 || !click) return false
      click = false
      return true
    },
    cancel: finish,
  }
}

type DragState = { id: ChannelId; target: Section | null; width: number }
type ListDragOptions = Pick<DragCoreOptions, 'hitTest' | 'scroller'> & {
  canDrop: (id: ChannelId, key: Section) => boolean
  onStart: () => void
  onDrop: (id: ChannelId, key: Section) => void
}

export function useRowDrag(enabled: boolean, options: ListDragOptions) {
  const [state, setState] = useState<DragState | null>(null)
  const latest = useRef({ enabled, options })
  const core = useRef<ReturnType<typeof createRowDrag> | null>(null)
  const origin = useRef<HTMLButtonElement | null>(null)
  const ghost = useRef<HTMLDivElement | null>(null)
  const position = useRef<Point | null>(null)
  const paint = (): void => {
    if (!ghost.current || !position.current) return
    ghost.current.style.left = `${position.current.x}px`
    ghost.current.style.top = `${position.current.y}px`
  }
  // A stable callback ref paints a ghost that mounts after the first move.
  const ghostRef = useRef((node: HTMLDivElement | null): void => { ghost.current = node; paint() }).current

  if (!core.current) {
    let id: ChannelId
    let grab: Point
    core.current = createRowDrag({
      get document() { return document },
      get window() { return window },
      frame: { request: (fn) => window.requestAnimationFrame(fn), cancel: (handle) => window.cancelAnimationFrame(handle) },
      hitTest: (x, y) => latest.current.options.hitTest(x, y),
      canDrop: (key) => latest.current.options.canDrop(id, key),
      scroller: () => latest.current.options.scroller(),
      allow: () => latest.current.enabled && !isNarrowWindow(),
      onStart: (dragged, button, offset) => {
        id = dragged
        grab = offset
        origin.current = button
        setState({ id, target: null, width: button.getBoundingClientRect().width })
        latest.current.options.onStart()
      },
      onMove: ({ x, y }) => { position.current = { x: x - grab.x, y: y - grab.y }; paint() },
      onTarget: (target) => setState((s) => s && { ...s, target }),
      onDrop: (key) => latest.current.options.onDrop(id, key),
      onEnd: () => { origin.current = null; position.current = null; setState(null) },
    })
  }
  const drag = core.current
  useLayoutEffect(() => {
    latest.current = { enabled, options }
    if (!enabled) drag.cancel()
  })
  useLayoutEffect(() => drag.cancel, [drag])
  if (!enabled) return undefined

  return {
    state, origin, ghostRef, cancel: drag.cancel,
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>, id: ChannelId) => drag.down(e, id, e.currentTarget),
    onClickCapture: (e: MouseEvent<HTMLButtonElement>) => {
      if (drag.claimClick(e.detail)) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    onDragStart: (e: DragEvent<HTMLButtonElement>) => { if (!isNarrowWindow()) e.preventDefault() },
  }
}
