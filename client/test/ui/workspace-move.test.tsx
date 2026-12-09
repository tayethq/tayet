// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, SectionId, Sections } from '../../src/acl'
import { Workspace } from '../../src/ui/components/Workspace'
import { optionsLabel } from '../../src/ui/components/ConversationMenu'
import { copy } from '../support/copy'

const L = copy.list
const alfa = 'section-alfa' as SectionId
const beta = 'section-beta' as SectionId
const channel: Channel = { id: 'conversation' as ChannelId, name: '#solto', kind: 'public', memberCount: 1, unread: { count: 0, mentions: 0 } }
const muted: Channel = { ...channel, id: 'other' as ChannelId, name: '#outro', muted: true }
const base: Sections = { sections: [{ id: alfa, name: 'Alfa' }, { id: beta, name: 'Beta' }], placement: {}, collapsed: [] }
afterEach(cleanup)

function pendingWrite<T>() {
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((_, fail) => { reject = fail })
  return { promise, reject }
}

function mount({ narrow, initial = base }: { narrow?: boolean; initial?: Sections } = {}) {
  const move = pendingWrite<void>()
  const create = pendingWrite<SectionId>()
  const collapse = pendingWrite<void>()
  const mute = pendingWrite<void>()
  const unmute = pendingWrite<void>()
  let show!: (portrait: Sections) => void
  const onMove = vi.fn((id: ChannelId, to: SectionId | null) => {
    show({ ...initial, placement: to ? { [id]: to } : {} })
    return move.promise
  })
  const onCreate = vi.fn((name: string, opts?: { move?: ChannelId }) => {
    const id = 'section-new' as SectionId
    show({ ...initial, sections: [...initial.sections, { id, name }], placement: opts?.move ? { [opts.move]: id } : {} })
    return create.promise
  })
  const onCollapse = vi.fn(() => collapse.promise)
  function Live({ channels }: { channels: Channel[] }) {
    const [sections, setSections] = useState(initial)
    show = setSections
    return <Workspace narrow={narrow} channels={channels} sections={sections} messages={[]}
      usersById={{}} connection="connected" onSelectChannel={vi.fn()} onSend={vi.fn()}
      onSetSectionCollapsed={onCollapse} onMoveConversation={onMove} onCreateSection={onCreate}
      onMuteConversation={() => mute.promise} onUnmuteConversation={() => unmute.promise} />
  }
  const w = render(<Live channels={[channel, muted]} />)
  const open = (row = channel) => fireEvent.click(w.getByRole('button', { name: optionsLabel(row) }))
  const moveTo = () => {
    open()
    fireEvent.click(w.getByText(L.moveTo))
    return within(w.getByRole('menu', { name: L.moveToMenu }))
  }
  const row = (section: string) => within(w.getByRole('region', { name: section })).getByRole('button', { name: '#solto' })
  const field = () => {
    fireEvent.click(moveTo().getByRole('menuitem', { name: L.newSection }))
    return w.getByRole('textbox', { name: L.sectionName })
  }
  return { ...w, open, moveTo, row, field, onMove, onCreate, move, create, collapse, mute, unmute, show, Live }
}

it.each([false, true])('moves and focuses the new row while the write pends (narrow = %s)', (narrow) => {
  const w = mount({ narrow })
  fireEvent.click(w.moveTo().getByRole('menuitemradio', { name: 'Beta' }))
  expect(w.onMove).toHaveBeenCalledExactlyOnceWith(channel.id, beta)
  expect(w.queryByRole('menu')).toBeNull()
  expect(w.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(w.row('Beta'))
})

it('focuses an already mounted collapsed label on move', () => {
  const w = mount({ initial: { ...base, collapsed: [beta] } })
  const label = w.getByRole('button', { name: 'Beta' })
  fireEvent.click(w.moveTo().getByRole('menuitemradio', { name: 'Beta' }))
  expect(document.activeElement).toBe(label)
})

it('reports a failed move on the restored row and returns lost focus to it', async () => {
  const w = mount()
  fireEvent.click(w.moveTo().getByRole('menuitemradio', { name: 'Alfa' }))
  act(() => w.show(base))
  expect(document.activeElement).toBe(document.body)
  await act(async () => w.move.reject(new Error('move')))
  expect(document.activeElement).toBe(w.row(L.channels))
  expect(w.getByRole('status').textContent).toBe(L.sectionSaveFailed)
  expect(w.getByRole('status').parentElement).toBe(w.row(L.channels).parentElement)
})

it('focuses the field from a sheet, moves on submit, then reports a failed create on the restored row', async () => {
  const w = mount({ narrow: true })
  const field = w.field()
  expect(w.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(field)
  fireEvent.change(field, { target: { value: 'Terceira' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(w.onCreate).toHaveBeenCalledExactlyOnceWith('Terceira', { move: channel.id })
  expect(w.queryByRole('textbox')).toBeNull()
  expect(document.activeElement).toBe(w.row('Terceira'))
  await act(async () => {
    w.show(base)
    w.create.reject(new Error('create'))
  })
  expect(w.queryByRole('region', { name: 'Terceira' })).toBeNull()
  expect(document.activeElement).toBe(w.row(L.channels))
  expect(w.getByRole('status').textContent).toBe(L.sectionSaveFailed)
  expect(w.getByRole('status').parentElement).toBe(w.row(L.channels).parentElement)
})

it('cancels create when other options open or the conversation leaves', () => {
  const w = mount()
  w.field()
  w.open(muted)
  expect(w.queryByRole('textbox')).toBeNull()
  fireEvent.keyDown(w.getByRole('menu'), { key: 'Escape' })
  w.field()
  w.rerender(<w.Live channels={[muted]} />)
  expect(w.queryByRole('textbox')).toBeNull()
})

it('shares failure notes between labels and rows and ignores an older rejection', async () => {
  const w = mount()
  w.open()
  fireEvent.click(w.getByRole('menuitem', { name: L.mute }))
  const label = w.getByRole('button', { name: 'Alfa' })
  fireEvent.click(label)
  await act(async () => w.collapse.reject(new Error('collapse')))
  const note = w.getByRole('status')
  expect(note.textContent).toBe(L.sectionSaveFailed)
  expect(note.closest('section')).toBe(label.closest('section'))
  await act(async () => w.mute.reject(new Error('older mute')))
  expect(w.getAllByRole('status')).toEqual([note])
  w.open(muted)
  expect(w.queryByRole('status')).toBeNull()
  fireEvent.click(w.getByRole('menuitem', { name: L.unmute }))
  await act(async () => w.unmute.reject(new Error('unmute')))
  expect(w.getByRole('status').textContent).toBe(L.unmuteFailed)
  fireEvent.click(w.row(L.channels))
  expect(w.queryByRole('status')).toBeNull()
})

it('clears a rejected move note when toggling a section', async () => {
  const w = mount()
  fireEvent.click(w.moveTo().getByRole('menuitemradio', { name: 'Alfa' }))
  await act(async () => w.move.reject(new Error('move')))
  await waitFor(() => expect(w.getByRole('status').textContent).toBe(L.sectionSaveFailed))
  fireEvent.click(w.getByRole('button', { name: 'Alfa' }))
  expect(w.queryByRole('status')).toBeNull()
})
