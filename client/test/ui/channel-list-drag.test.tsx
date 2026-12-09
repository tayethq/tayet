// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, MediaRef, SectionId, Sections, UserId } from '../../src/acl'
import { ChannelList } from '../../src/ui/components/ChannelList'
import { copy } from '../support/copy'

vi.mock('../../src/ui/MediaContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/ui/MediaContext')>(),
  useMedia: (ref?: MediaRef) => ({ url: ref ? 'blob:photo' : undefined }),
}))

const source = 'section-source' as SectionId
const dest = 'section-destination' as SectionId
const channel: Channel = { id: 'one' as ChannelId, name: '#sala', kind: 'public', memberCount: 2, muted: true, unread: { count: 1, mentions: 1 } }
const dm: Channel = { ...channel, id: 'two' as ChannelId, name: 'edna', kind: 'dm', peer: 'person' as UserId, peerAvatar: 'photo' as MediaRef }
const group: Channel = { ...channel, id: 'three' as ChannelId, name: 'Grupo', kind: 'group' }
const archived = { ...channel, id: 'four' as ChannelId, archived: true }
const portrait: Sections = {
  sections: [{ id: source, name: 'Origem' }, { id: dest, name: 'Destino' }],
  placement: { [channel.id]: source, [dm.id]: source, [group.id]: source },
  collapsed: [dest],
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

function mount(overrides: Partial<ComponentProps<typeof ChannelList>> = {}) {
  let hit: Element | null = null
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit })
  const props = {
    channels: [channel, dm, group, archived], archived: [archived], sections: portrait,
    onSelect: vi.fn(), onDragStart: vi.fn(), onDropConversation: vi.fn(), onToggleSection: vi.fn(),
    options: { onOpen: vi.fn() }, presenceOf: () => 'online' as const,
  }
  const w = render(<ChannelList {...props} {...overrides} />)
  const update = (next: typeof overrides) => w.rerender(<ChannelList {...props} {...next} />)
  const region = (name: string) => w.getByRole('region', { name })
  const row = (c: Channel) => {
    const name = [...w.container.querySelectorAll('.channel-row .channel__name')].find((element) => element.textContent === c.name)
    const button = name?.closest('button')
    if (!button) throw new Error(`missing row for ${c.name}`)
    return button
  }
  const ghost = () => w.container.querySelector<HTMLDivElement>('.channel-drag-ghost')
  const start = (origin: HTMLButtonElement, target: Element, pressed: Element = origin, y = 50) => {
    hit = target.firstElementChild ?? target
    origin.getBoundingClientRect = () => new DOMRect(5, 10, 220, 32)
    origin.setPointerCapture = vi.fn()
    origin.hasPointerCapture = () => true
    origin.releasePointerCapture = vi.fn()
    fireEvent.pointerDown(pressed, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 15, clientY: 20 })
    fireEvent.pointerMove(document, { pointerId: 1, clientX: 45, clientY: y })
  }
  const up = () => fireEvent.pointerUp(document, { pointerId: 1 })
  return { ...w, ...props, update, region, row, ghost, start, up }
}

it.each([
  { onDragStart: undefined }, { onDropConversation: undefined }, { options: undefined },
  { onToggleSection: undefined }, { sections: undefined }, { results: <div>Busca</div> },
])('omits the gesture when a prerequisite is missing (%o)', (overrides) => {
  const w = mount(overrides)
  const row = w.container.querySelector<HTMLButtonElement>('.channel-row > .channel')
  if (row) {
    expect(fireEvent.dragStart(row)).toBe(true)
    w.start(row, w.container)
    expect(row.setPointerCapture).not.toHaveBeenCalled()
  }
  expect(w.onDragStart).not.toHaveBeenCalled()
  expect(w.container.querySelector('[data-dragging], [data-drop-target], .channel-drag-ghost')).toBeNull()
})

it.each([
  [channel, '', '.channel__name'], [dm, 'channel--dm', '.ui-avatar__img'], [group, 'channel--group', '[data-group-block]'],
] as const)('renders the positioned ghost and safe drag attributes for $name', (c, kind, mark) => {
  const w = mount()
  const row = w.row(c)
  const from = row.closest('li')
  const to = w.region('Destino')
  const pressed = row.querySelector('img') ?? row
  expect(fireEvent.dragStart(pressed)).toBe(false)
  w.start(row, to, pressed)
  expect(w.onDragStart).toHaveBeenCalledOnce()
  expect(w.getByRole('navigation').hasAttribute('data-dragging')).toBe(true)
  expect(from?.hasAttribute('data-dragging')).toBe(true)
  expect(to.hasAttribute('data-drop-target')).toBe(true)
  expect(w.ghost()?.style.cssText).toBe('width: 220px; left: 35px; top: 40px;')
  expect(w.ghost()?.getAttribute('aria-hidden')).toBe('true')
  expect(w.ghost()?.textContent).toContain(c.name)
  expect(w.ghost()?.querySelector(mark)).toBeTruthy()
  if (kind) expect(w.ghost()?.classList.contains(kind)).toBe(true)
  expect(w.ghost()?.querySelector('.ui-avatar-wrap, .badge, .channel__unread-dot, .channel__muted, .channel-row__more')).toBeNull()
  expect(w.container.innerHTML).not.toContain(source)
  expect(w.container.innerHTML).not.toContain(dest)
  w.up()
  expect(w.onDropConversation).toHaveBeenCalledExactlyOnceWith(c.id, dest)
  expect(w.container.querySelector('[data-dragging], [data-drop-target], .channel-drag-ghost')).toBeNull()
  fireEvent.click(row, { detail: 1 })
  expect(w.onSelect).not.toHaveBeenCalled()
  fireEvent.click(row, { detail: 0 })
  expect(w.onSelect).toHaveBeenCalledExactlyOnceWith(c.id)
})

it.each([
  [channel, 'Origem', false], [channel, copy.list.archived, false], [channel, copy.list.dms, false],
  [dm, copy.list.channels, false], [channel, copy.list.channels, true], [dm, copy.list.dms, true],
  [group, copy.list.dms, true],
] as const)('validates $name against target %s (%s)', (c, name, valid) => {
  const w = mount()
  const target = w.region(name)
  w.start(w.row(c), target)
  expect(target.hasAttribute('data-drop-target')).toBe(valid)
  w.up()
  if (valid) expect(w.onDropConversation).toHaveBeenCalledExactlyOnceWith(c.id, null)
  else expect(w.onDropConversation).not.toHaveBeenCalled()
})

it('revalidates a destination removed after the last move', () => {
  const w = mount()
  w.start(w.row(channel), w.region('Destino'))
  w.update({ sections: { ...portrait, sections: [{ id: source, name: 'Origem' }] } })
  w.up()
  expect(w.onDropConversation).not.toHaveBeenCalled()
})

it.each([
  { channels: [dm] }, { results: <div>Busca</div> }, { onDropConversation: undefined },
  { sections: { ...portrait, collapsed: [source] } }, { sections: { ...portrait, placement: {} } },
])('cancels and cleans up when the origin disappears or is replaced (%o)', (overrides) => {
  const w = mount()
  const row = w.row(channel)
  const list = w.getByRole('navigation')
  list.getBoundingClientRect = () => new DOMRect(0, 0, 240, 100)
  Object.defineProperties(list, { scrollHeight: { value: 200 }, clientHeight: { value: 100 } })
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42)
  const cancel = vi.spyOn(window, 'cancelAnimationFrame')
  const remove = vi.spyOn(document, 'removeEventListener')
  w.start(row, w.region('Destino'), row, 90)
  expect(w.ghost()).toBeTruthy()
  expect(request).toHaveBeenCalledOnce()
  const calls = remove.mock.calls.length
  w.update(overrides)
  expect(w.ghost()).toBeNull()
  expect(row.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1)
  expect(cancel).toHaveBeenCalledExactlyOnceWith(42)
  expect(remove.mock.calls.slice(calls).map(([type]) => type)).toEqual(expect.arrayContaining([
    'pointermove', 'pointerup', 'pointercancel', 'visibilitychange', 'keydown',
  ]))
  w.up()
  expect(w.onDropConversation).not.toHaveBeenCalled()
})

it('keeps touch long press active with the mouse gesture wired', () => {
  vi.useFakeTimers()
  const w = mount()
  const row = w.row(channel)
  fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch' })
  vi.advanceTimersByTime(500)
  fireEvent.pointerUp(row, { pointerId: 1, pointerType: 'touch' })
  fireEvent.click(row, { detail: 1 })
  expect(w.options.onOpen).toHaveBeenCalledOnce()
  expect(w.onSelect).not.toHaveBeenCalled()
  expect(w.onDragStart).not.toHaveBeenCalled()
})
