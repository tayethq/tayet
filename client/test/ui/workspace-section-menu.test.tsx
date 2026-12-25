// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, SectionId, Sections } from '../../src/acl'
import { Workspace } from '../../src/ui/components/Workspace'
import { optionsLabel } from '../../src/ui/components/ConversationMenu'
import { copy, fill } from '../support/copy'

const L = copy.list
const alfa = 'section-a' as SectionId
const beta = 'section-b' as SectionId
const empty = 'section-empty' as SectionId
const channel: Channel = { id: 'alfa' as ChannelId, name: '#alfa', kind: 'public', memberCount: 2, unread: { count: 0, mentions: 0 } }
const another: Channel = { ...channel, id: 'extra' as ChannelId, name: '#extra' }
const third: Channel = { ...channel, id: 'beta' as ChannelId, name: '#beta' }
const archived: Channel = { ...channel, id: 'old' as ChannelId, name: '#old', archived: true }
const base: Sections = {
  sections: [{ id: alfa, name: 'Alfa' }, { id: beta, name: 'Beta' }, { id: empty, name: 'Vazia' }],
  placement: { [channel.id]: alfa, [another.id]: alfa, [third.id]: beta, [archived.id]: beta },
  collapsed: [],
}
afterEach(cleanup)

function mount(narrow = false) {
  let show!: (sections: Sections) => void
  let fail!: (error: Error) => void
  const write = (sections: Sections) => {
    show(sections)
    return new Promise<void>((_, reject) => { fail = reject })
  }
  const rename = vi.fn((id: SectionId, name: string) => write({
    ...base, sections: base.sections.map((section) => section.id === id ? { id, name } : section),
  }))
  const remove = vi.fn((id: SectionId) => write({ ...base, sections: base.sections.filter((section) => section.id !== id) }))
  const move = vi.fn((_: SectionId, _direction: 'up' | 'down') => write({ ...base, sections: [base.sections[1]!, base.sections[0]!, base.sections[2]!] }))
  const toggle = vi.fn(async () => {})
  function Live({ enabled = true }: { enabled?: boolean }) {
    const [sections, setSections] = useState(base)
    show = setSections
    return <Workspace narrow={narrow} channels={[channel, another, third, archived]} sections={sections} messages={[]}
      usersById={{}} connection="connected" onSelectChannel={vi.fn()} onSend={vi.fn()}
      onSetSectionCollapsed={toggle} onMuteConversation={async () => {}} onUnmuteConversation={async () => {}}
      onMoveConversation={async () => {}} onCreateSection={async () => empty}
      onRenameSection={rename} onDeleteSection={remove} onMoveSection={enabled ? move : undefined} />
  }
  const w = render(<Live />)
  const label = (name: string) => w.getByRole('button', { name })
  const region = (name: string) => within(w.getByRole('region', { name }))
  const open = (name = 'Beta') => fireEvent.click(label(fill(L.sectionOptions, { name })))
  const item = (name: string) => w.getByRole(narrow ? 'button' : 'menuitem', { name })
  const pick = (itemName: string, section = 'Beta') => { open(section); fireEvent.click(item(itemName)) }
  const input = () => w.getByRole('textbox', { name: L.sectionName })
  const confirm = () => w.getByRole('alertdialog')
  const openRow = () => fireEvent.click(label(optionsLabel(channel)))
  const rollback = () => act(async () => { show(base); fail(new Error('offline')) })
  return { ...w, label, region, open, item, pick, input, confirm, openRow, rollback, show, rename, remove, move, toggle, Live }
}

it('gates options on all three verbs and returns label focus on Escape', () => {
  const w = mount()
  w.rerender(<w.Live enabled={false} />)
  expect(w.queryByRole('button', { name: fill(L.sectionOptions, { name: 'Beta' }) })).toBeNull()
  w.rerender(<w.Live />)
  w.open()
  fireEvent.keyDown(w.getByRole('menu'), { key: 'Escape' })
  expect(w.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(w.label('Beta'))
})

it('places a rename in the header, focuses the new label before saving and reports a rollback there', async () => {
  const w = mount()
  w.pick(L.renameSection)
  expect(w.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(w.input())
  fireEvent.change(w.input(), { target: { value: 'Novo' } })
  fireEvent.keyDown(w.input(), { key: 'Enter' })
  expect(w.rename).toHaveBeenCalledExactlyOnceWith(beta, 'Novo')
  expect(w.queryByRole('textbox')).toBeNull()
  expect(document.activeElement).toBe(w.label('Novo'))
  await w.rollback()
  expect(w.getAllByRole('status')).toEqual([w.region('Beta').getByRole('status')])
  expect(w.getByRole('status').textContent).toBe(L.sectionSaveFailed)
})

it('focuses the label on rename Escape and preserves focus on blur to another control', () => {
  const w = mount()
  w.pick(L.renameSection)
  fireEvent.keyDown(w.input(), { key: 'Escape' })
  expect(document.activeElement).toBe(w.label('Beta'))
  w.pick(L.renameSection)
  const other = w.label('Alfa')
  act(() => other.focus())
  expect(w.queryByRole('textbox')).toBeNull()
  expect(document.activeElement).toBe(other)
  w.pick(L.renameSection)
  act(() => w.input().blur())
  expect(document.activeElement).toBe(w.label('Beta'))
  expect(w.rename).not.toHaveBeenCalled()
})

it('focuses a moved section immediately and ignores its rejection after the next action', async () => {
  const w = mount()
  w.pick(L.moveSectionUp)
  expect(w.move).toHaveBeenCalledExactlyOnceWith(beta, 'up')
  expect(w.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(w.label('Beta'))
  fireEvent.click(w.label('Alfa'))
  await w.rollback()
  expect(w.queryByRole('status')).toBeNull()
})

it('reports a failed move under its own label and preserves newer focus', async () => {
  const w = mount()
  w.pick(L.moveSectionUp)
  const other = w.label('Alfa')
  other.focus()
  await w.rollback()
  expect(w.getAllByRole('status')).toEqual([w.region('Beta').getByRole('status')])
  expect(document.activeElement).toBe(other)
})

it.each([
  ['Vazia', L.deleteSectionEmpty], ['Beta', L.deleteSectionBody.one],
  ['Alfa', fill(L.deleteSectionBody.other, { n: 2 })],
])('counts visible conversations for the delete confirm of %s', (section, text) => {
  const w = mount()
  w.pick(L.deleteSection, section)
  const confirm = w.getByRole('alertdialog', { name: fill(L.deleteSectionTitle, { name: section }) })
  expect(confirm.textContent).toContain(text)
  expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: copy.channel.cancel }))
})

it.each([false, true])('cancels without deleting and follows the scrim behavior at each width (narrow: %s)', async (narrow) => {
  const w = mount(narrow)
  w.open()
  const menuItem = w.item(L.deleteSection)
  menuItem.focus()
  fireEvent.click(menuItem)
  fireEvent.click(w.container.querySelector(narrow ? '.ui-sheet__scrim' : '.ui-dialog__scrim')!)
  if (narrow) {
    expect(w.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(w.label('Beta'))
    w.pick(L.deleteSection)
  }
  fireEvent.keyDown(w.confirm(), { key: 'Escape' })
  expect(w.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(w.label('Beta')))
  w.pick(L.deleteSection)
  fireEvent.click(within(w.confirm()).getByRole('button', { name: copy.channel.cancel }))
  expect(w.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(w.label('Beta')))
  expect(w.remove).not.toHaveBeenCalled()
})

it.each([['Beta', 'Vazia', beta], ['Vazia', L.channels, empty]])('deletes %s while saving, focuses %s and labels the rollback', async (section, next, id) => {
  const w = mount(true)
  w.pick(L.deleteSection, section)
  fireEvent.click(within(w.confirm()).getByRole('button', { name: L.deleteSection }))
  expect(w.remove).toHaveBeenCalledExactlyOnceWith(id)
  expect(w.queryByRole('alertdialog')).toBeNull()
  expect(w.queryByRole('region', { name: section })).toBeNull()
  expect(document.activeElement).toBe(w.label(next))
  await w.rollback()
  expect(w.getAllByRole('status')).toEqual([w.region(section).getByRole('status')])
  expect(document.activeElement).toBe(w.label(next))
})

it('restores focus to the restored label when a rejected delete leaves it on the body', async () => {
  const w = mount()
  w.pick(L.deleteSection)
  fireEvent.click(within(w.confirm()).getByRole('button', { name: L.deleteSection }))
  w.label('Vazia').blur()
  await w.rollback()
  expect(document.activeElement).toBe(w.label('Beta'))
})

it('shows a single list surface and closes each section surface when its section leaves', () => {
  const w = mount()
  w.openRow()
  w.open('Beta')
  expect(w.getAllByRole('menu')).toHaveLength(1)
  w.openRow()
  fireEvent.click(w.item(L.moveTo))
  fireEvent.click(w.item(L.newSection))
  expect(w.input()).toBeTruthy()
  w.open('Beta')
  expect(w.queryByRole('textbox')).toBeNull()
  fireEvent.click(w.item(L.renameSection))
  w.openRow()
  expect(w.queryByRole('textbox')).toBeNull()
  w.pick(L.deleteSection)
  w.openRow()
  expect(w.queryByRole('alertdialog')).toBeNull()
  for (const surface of ['menu', 'textbox', 'alertdialog'] as const) {
    w.open('Beta')
    if (surface === 'textbox') fireEvent.click(w.item(L.renameSection))
    if (surface === 'alertdialog') fireEvent.click(w.item(L.deleteSection))
    act(() => w.show({ ...base, sections: base.sections.filter(({ id }) => id !== beta) }))
    expect(w.queryByRole(surface)).toBeNull()
    act(() => w.show(base))
    expect(w.queryByRole(surface)).toBeNull()
  }
})
