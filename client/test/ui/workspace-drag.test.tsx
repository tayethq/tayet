// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, SectionId, Sections } from '../../src/acl'
import { Workspace } from '../../src/ui/components/Workspace'
import { optionsLabel } from '../../src/ui/components/ConversationMenu'
import { copy, fill } from '../support/copy'

const L = copy.list
const dest = 'section-dest' as SectionId
const channel: Channel = { id: 'conversation' as ChannelId, name: '#solto', kind: 'public', memberCount: 1, unread: { count: 0, mentions: 0 } }
const base: Sections = { sections: [{ id: dest, name: 'Destino' }], placement: {}, collapsed: [] }

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function mount(initial = base) {
  let restore!: () => void
  let reject!: (error: Error) => void
  const pending = new Promise<void>((_, fail) => { reject = fail })
  const collapse = vi.fn(async () => { throw new Error('collapse') })
  const onSelect = vi.fn()
  let apply!: (id: ChannelId, to: SectionId | null) => void
  const move = vi.fn((id: ChannelId, to: SectionId | null) => { apply(id, to); return pending })
  function Live() {
    const [sections, setSections] = useState(initial)
    restore = () => setSections(initial)
    apply = (id, to) => setSections({ ...initial, placement: to ? { [id]: to } : {} })
    return <Workspace narrow={false} channels={[channel]} sections={sections} messages={[]}
      usersById={{}} connection="connected" onSelectChannel={onSelect} onSend={vi.fn()}
      onSetSectionCollapsed={collapse} onMoveConversation={move} onCreateSection={async () => dest}
      onMuteConversation={async () => {}} onUnmuteConversation={async () => {}}
      onRenameSection={async () => {}} onDeleteSection={async () => {}} onMoveSection={async () => {}} />
  }
  const w = render(<Live />)
  const row = (name: string = L.channels) => within(w.getByRole('region', { name })).getByRole<HTMLButtonElement>('button', { name: '#solto' })
  const label = () => w.getByRole('button', { name: 'Destino' })
  const start = () => {
    const origin = row()
    origin.setPointerCapture = vi.fn()
    origin.hasPointerCapture = () => false
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => w.getByRole('region', { name: 'Destino' }) })
    fireEvent.pointerDown(origin, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 5, clientY: 5 })
    fireEvent.pointerMove(document, { pointerId: 1, clientX: 30, clientY: 30 })
    expect(w.container.querySelector('.channel-drag-ghost')).toBeTruthy()
  }
  const rowMenu = () => fireEvent.click(w.getByRole('button', { name: optionsLabel(channel) }))
  const sectionMenu = () => fireEvent.click(w.getByRole('button', { name: fill(L.sectionOptions, { name: 'Destino' }) }))
  const command = (name: string) => fireEvent.click(w.getByRole('menuitem', { name }))
  return { ...w, row, label, start, move, rowMenu, sectionMenu, command, restore, reject, onSelect }
}

it.each(['row menu', 'create', 'section menu', 'rename', 'delete'])('closes the %s at the start of a drag', (surface) => {
  const w = mount()
  let panel: HTMLElement
  if (surface === 'row menu' || surface === 'create') {
    w.rowMenu()
    if (surface === 'create') {
      fireEvent.click(w.getByText(L.moveTo))
      w.command(L.newSection)
    }
  } else {
    w.sectionMenu()
    if (surface === 'rename') w.command(L.renameSection)
    if (surface === 'delete') w.command(L.deleteSection)
  }
  if (surface === 'create' || surface === 'rename') panel = w.getByRole('textbox', { name: L.sectionName })
  else if (surface === 'delete') panel = w.getByRole('alertdialog')
  else panel = w.getByRole('menu')
  w.start()
  expect(panel.isConnected).toBe(false)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(w.move).not.toHaveBeenCalled()
})

it('clears the latest list note on drag start', async () => {
  const w = mount()
  await act(async () => { fireEvent.click(w.label()) })
  expect(w.getByRole('status').textContent).toBe(L.sectionSaveFailed)
  w.start()
  expect(w.queryByRole('status')).toBeNull()
})

it.each([false, true])('drops through pickMove and focuses the destination (collapsed = %s)', (collapsed) => {
  const w = mount({ ...base, collapsed: collapsed ? [dest] : [] })
  w.start()
  fireEvent.pointerUp(document, { pointerId: 1 })
  expect(w.move).toHaveBeenCalledExactlyOnceWith(channel.id, dest)
  expect(document.activeElement).toBe(collapsed ? w.label() : w.row('Destino'))
  expect(w.onSelect).not.toHaveBeenCalled()
})

it('restores focus and the note when the latest drop fails', async () => {
  const w = mount()
  w.start()
  fireEvent.pointerUp(document, { pointerId: 1 })
  await act(async () => { w.restore(); w.reject(new Error('offline')) })
  expect(document.activeElement).toBe(w.row())
  expect(w.getByRole('status').parentElement).toBe(w.row().parentElement)
  expect(w.getByRole('status').textContent).toBe(L.sectionSaveFailed)
})
