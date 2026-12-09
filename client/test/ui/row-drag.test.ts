// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { ChannelId } from '../../src/acl'
import { createRowDrag } from '../../src/ui/row-drag'

const id = 'conversation' as ChannelId
const point = (clientX = 10, clientY = 40, pointerId = 1) => ({ pointerId, pointerType: 'mouse', button: 0, clientX, clientY })
const pointer = (type: string, x = 10, y = 40, id = 1) => new PointerEvent(type, { ...point(x, y, id), bubbles: true })
const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((clean) => clean())
  vi.restoreAllMocks()
})

function mount() {
  const button = document.createElement('button')
  const outside = document.createElement('div')
  const list = document.createElement('nav')
  list.append(button)
  document.body.append(list, outside)
  const order: string[] = []
  let captured = false
  button.setPointerCapture = vi.fn(() => { order.push('capture'); captured = true })
  button.hasPointerCapture = () => captured
  button.releasePointerCapture = vi.fn(() => {
    captured = false
    button.dispatchEvent(pointer('lostpointercapture'))
  })
  list.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
  Object.defineProperties(list, { scrollHeight: { value: 200 }, clientHeight: { value: 100 } })
  const frames = new Map<number, FrameRequestCallback>()
  let handle = 0
  const frame = {
    request: vi.fn((callback: FrameRequestCallback) => { frames.set(++handle, callback); return handle }),
    cancel: vi.fn((id: number) => { frames.delete(id) }),
  }
  const tick = () => {
    const next = frames.entries().next().value
    if (!next) throw new Error('no scheduled frame')
    frames.delete(next[0])
    next[1](0)
  }
  const allow = vi.fn(() => { order.push('allow'); return true })
  const hitTest = vi.fn<() => 'channels' | 'direct' | null>(() => 'channels')
  const canDrop = vi.fn(() => true)
  const onStart = vi.fn(() => order.push('start'))
  const onMove = vi.fn(() => order.push('move'))
  const onEnd = vi.fn(() => order.push('end'))
  const onDrop = vi.fn(() => order.push('drop'))
  const onTarget = vi.fn()
  const drag = createRowDrag({ document, window, frame, hitTest, canDrop, scroller: () => list, allow, onStart, onMove, onEnd, onDrop, onTarget })
  const down = (p = point()) => drag.down(p, id, button)
  const move = (x = 16, y = 40, id = 1) => outside.dispatchEvent(pointer('pointermove', x, y, id))
  const up = (id = 1) => outside.dispatchEvent(pointer('pointerup', 16, 40, id))
  const start = (y = 40) => { down(); move(16, y) }
  cleanups.push(() => { drag.cancel(); list.remove(); outside.remove() })
  return { button, outside, list, order, frames, frame, tick, drag, allow, hitTest, canDrop, onStart, onMove, onEnd, onDrop, onTarget, down, move, up, start }
}

it.each(['pointerup', 'pointercancel'])('releases an abandoned press on %s anywhere, without a click claim', (type) => {
  const d = mount()
  const remove = vi.spyOn(document, 'removeEventListener')
  d.down()
  d.move(13, 44)
  expect(d.onStart).not.toHaveBeenCalled()
  d.outside.dispatchEvent(pointer(type))
  expect(remove.mock.calls.map(([type]) => type)).toEqual(['pointermove', 'pointerup', 'pointercancel'])
  d.move()
  expect(d.onStart).not.toHaveBeenCalled()
  expect(d.drag.claimClick(1)).toBe(false)
})

it('filters presses, restarts an abandoned press and reads allow again past five pixels', () => {
  const d = mount()
  for (const p of [{ ...point(), pointerType: 'touch' }, { ...point(), pointerType: 'pen' }, { ...point(), button: 1 }]) {
    d.down(p)
    d.move()
  }
  d.allow.mockReturnValueOnce(false)
  d.down()
  d.move()
  expect(d.onStart).not.toHaveBeenCalled()
  d.down()
  d.down(point(10, 40, 2))
  d.move()
  d.allow.mockReturnValueOnce(false)
  d.move(16, 40, 2)
  d.move(18, 40, 2)
  expect(d.onStart).not.toHaveBeenCalled()
  d.order.length = 0
  d.start()
  expect(d.order).toEqual(['allow', 'allow', 'capture', 'start', 'move'])
  d.down(point(10, 40, 2))
  d.move(16, 40, 2)
  d.up(2)
  expect(d.onStart).toHaveBeenCalledOnce()
  expect(d.onEnd).not.toHaveBeenCalled()
  d.up()
  expect(d.order.slice(-2)).toEqual(['end', 'drop'])
  expect(d.onDrop).toHaveBeenCalledExactlyOnceWith('channels')
  expect(d.button.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1)
  expect(d.onEnd).toHaveBeenCalledOnce()
})

it('retargets only on change, including scroll and release validation', () => {
  const d = mount()
  d.start()
  d.move()
  expect(d.onTarget.mock.calls).toEqual([['channels']])
  d.hitTest.mockReturnValue('direct')
  d.list.dispatchEvent(new Event('scroll'))
  expect(d.onTarget.mock.calls).toEqual([['channels'], ['direct']])
  expect(d.onEnd).not.toHaveBeenCalled()
  d.canDrop.mockReturnValue(false)
  d.up()
  expect(d.onTarget.mock.calls).toEqual([['channels'], ['direct'], [null]])
  expect(d.onDrop).not.toHaveBeenCalled()
})

it.each(['Escape', 'Tab', 'pointercancel', 'lostpointercapture', 'blur', 'hidden', 'resize', 'disabled'])(
  'cancels and removes every listener and frame on %s', (cause) => {
    const d = mount()
    const targets = [document, window, d.button, d.list]
    const adds = targets.map((target) => vi.spyOn(target, 'addEventListener'))
    const removes = targets.map((target) => vi.spyOn(target, 'removeEventListener'))
    d.start(90)
    expect(d.frames.size).toBe(1)
    if (cause === 'Escape' || cause === 'Tab') {
      const key = new KeyboardEvent('keydown', { key: cause, bubbles: true, cancelable: true })
      const bubble = vi.fn()
      d.outside.addEventListener('keydown', bubble)
      d.outside.dispatchEvent(key)
      expect(key.defaultPrevented).toBe(cause === 'Escape')
      expect(bubble.mock.calls).toHaveLength(cause === 'Escape' ? 0 : 1)
    } else if (cause === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
    } else if (cause === 'blur' || cause === 'resize') {
      if (cause === 'resize') {
        window.dispatchEvent(new Event('resize'))
        expect(d.onEnd).not.toHaveBeenCalled()
        d.allow.mockReturnValue(false)
      }
      window.dispatchEvent(new Event(cause))
    } else if (cause === 'disabled') {
      d.drag.cancel()
    } else {
      d.button.dispatchEvent(pointer(cause))
    }
    expect(d.frames.size).toBe(0)
    expect(d.button.releasePointerCapture).toHaveBeenCalledOnce()
    expect(d.onTarget).toHaveBeenLastCalledWith(null)
    expect(d.onEnd).toHaveBeenCalledOnce()
    for (const [index, add] of adds.entries()) {
      for (const [type, listener] of add.mock.calls) {
        expect(removes[index]?.mock.calls.some(([removed, fn]) => removed === type && listener === fn)).toBe(true)
      }
    }
    d.up()
    expect(d.onDrop).not.toHaveBeenCalled()
    expect(d.drag.claimClick(0)).toBe(false)
    expect(d.drag.claimClick(1)).toBe(true)
    expect(d.drag.claimClick(1)).toBe(false)
  },
)

it('scrolls both edge bands by eight, retargets and stops at the limits or outside a band', () => {
  const d = mount()
  d.list.scrollTop = 91
  d.start(90)
  d.tick()
  expect(d.list.scrollTop).toBe(99)
  d.hitTest.mockReturnValue('direct')
  d.tick()
  expect(d.list.scrollTop).toBe(100)
  expect(d.onTarget).toHaveBeenLastCalledWith('direct')
  expect(d.frames.size).toBe(0)
  d.move(16, 90)
  expect(d.frames.size).toBe(0)
  d.move(16, 10)
  d.tick()
  expect(d.list.scrollTop).toBe(92)
  d.move()
  expect(d.frames.size).toBe(0)
  d.list.scrollTop = 3
  d.move(16, 10)
  d.tick()
  expect(d.list.scrollTop).toBe(0)
  expect(d.frames.size).toBe(0)
})

it('clears an unclaimed pointer click on the next down', () => {
  const d = mount()
  d.start()
  d.drag.cancel()
  d.down()
  d.up()
  expect(d.drag.claimClick(1)).toBe(false)
})
