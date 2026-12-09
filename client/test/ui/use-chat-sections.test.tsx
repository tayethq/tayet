// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useChat } from '../../src/ui/useChat'
import type { Acl, ChannelId, DomainEvent, SectionId, Sections } from '../../src/acl'

const id = 'section-alfa' as SectionId
const empty: Sections = { sections: [], placement: {}, collapsed: [] }
const initial: Sections = { ...empty, sections: [{ id, name: 'Alfa' }] }

function session(before: Sections, after = before) {
  let portrait = before
  let subscriptions = 0
  let emit: (event: DomainEvent) => void = () => {}
  const setSectionCollapsed = vi.fn(async () => {})
  const createSection = vi.fn<Acl['createSection']>(async () => id)
  const moveConversation = vi.fn<Acl['moveConversation']>(async () => {})
  const renameSection = vi.fn<Acl['renameSection']>(async () => {})
  const deleteSection = vi.fn<Acl['deleteSection']>(async () => {})
  const moveSection = vi.fn<Acl['moveSection']>(async () => {})
  const acl = {
    getConnectionState: () => 'connected',
    getSections: () => portrait,
    setSectionCollapsed,
    createSection,
    moveConversation,
    renameSection,
    deleteSection,
    moveSection,
    getOrgProfile: () => ({ name: null, logoUrl: null }),
    getAgentPolicy: () => 'admins',
    listMentionGroups: () => [],
    getChannels: async () => [],
    getArchivedChannels: async () => [],
    getDevices: async () => [],
    currentUser: async () => null,
    subscribe: (listener: (event: DomainEvent) => void) => {
      // The hook first subscribes to organization changes, then to the conversation list.
      if (++subscriptions === 2) {
        portrait = after
        emit = listener
      }
      return () => { emit = () => {} }
    },
  } as unknown as Acl
  return { acl, setSectionCollapsed, createSection, moveConversation, renameSection, deleteSection, moveSection, emit: (sections: Sections) => emit({ t: 'sections.changed', sections }) }
}

afterEach(cleanup)

it('reads after subscribing, adopts the event, delegates the section gestures, and clears when the session is replaced', async () => {
  const active = session(empty, initial)
  const { result, rerender } = renderHook(({ acl }) => useChat(acl), { initialProps: { acl: active.acl } })
  expect(result.current.sections).toEqual(initial)
  const collapsed: Sections = { ...initial, collapsed: [id] }
  act(() => active.emit(collapsed))
  expect(result.current.sections).toEqual(collapsed)
  await act(async () => result.current.setSectionCollapsed(id, false))
  expect(active.setSectionCollapsed).toHaveBeenCalledExactlyOnceWith(id, false)
  const channel = 'conversation' as ChannelId
  const created = result.current.createSection('Alfa', { move: channel })
  expect(active.createSection).toHaveBeenCalledExactlyOnceWith('Alfa', { move: channel })
  expect(created).toBe(active.createSection.mock.results[0]?.value)
  const moved = result.current.moveConversation(channel, null)
  expect(active.moveConversation).toHaveBeenCalledExactlyOnceWith(channel, null)
  expect(moved).toBe(active.moveConversation.mock.results[0]?.value)
  await result.current.renameSection(id, 'Nova')
  expect(active.renameSection).toHaveBeenCalledExactlyOnceWith(id, 'Nova')
  await result.current.moveSection(id, 'up')
  expect(active.moveSection).toHaveBeenCalledExactlyOnceWith(id, 'up')
  await result.current.deleteSection(id)
  expect(active.deleteSection).toHaveBeenCalledExactlyOnceWith(id)
  await act(async () => rerender({ acl: session(empty).acl }))
  expect(result.current.sections).toEqual(empty)
  act(() => active.emit(collapsed))
  expect(result.current.sections).toEqual(empty)
})
