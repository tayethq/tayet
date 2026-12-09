// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'
import { useChat } from '../../src/ui/useChat'
import type { Acl, Channel, ChannelId, DomainEvent, Message, MessageId, PageCursor, UserId } from '../../src/acl'

// Mute in useChat, against a fake Acl with a controllable stream: the two verbs forward to the Acl, and the
// notifier reads the mute state the Acl has just published — a message delivered right after its conversation's
// channel.changed, before React commits, is judged by the new state.

const cid = (s: string): ChannelId => s as unknown as ChannelId
const uid = (s: string): UserId => s as unknown as UserId

const ch = (id: string, name: string, kind: Channel['kind']): Channel => ({
  id: cid(id),
  name,
  kind,
  memberCount: 2,
  unread: { count: 0, mentions: 0 },
})

const ORG = ch('!org:tayet.local', '#all', 'public')
const DM = ch('!dm:tayet.local', 'alice', 'dm')
const CONTROL = ch('!ctl:tayet.local', 'bruno', 'dm')

let seq = 0
const received = (channelId: ChannelId): DomainEvent => ({
  t: 'message.received',
  channelId,
  message: {
    id: `$m${++seq}` as unknown as MessageId,
    channelId,
    author: uid('@alice:tayet.local'),
    body: { kind: 'text', text: 'oi' },
    sentAt: 0 as unknown as Message['sentAt'],
    reactions: [],
    mine: false,
    mentionsMe: false,
  },
})

function fakeAcl(emitRef: { emit?: (e: DomainEvent) => void }, verbs: Partial<Pick<Acl, 'muteConversation' | 'unmuteConversation'>> = {}): Acl {
  const noopUnsub = () => {}
  return {
    getChannels: async () => [ORG, DM, CONTROL],
    getArchivedChannels: async () => [],
    getChannel: async (id: ChannelId) => [ORG, DM, CONTROL].find((c) => c.id === id)!,
    getMembers: async () => [],
    getDevices: async () => [],
    currentUser: async () => ({ id: uid('@me:tayet.local'), displayName: 'Me' }),
    getThreadUnread: async () => ({ unread: false }),
    getTimeline: async () => ({ items: [] as Message[], nextCursor: undefined as PageCursor | undefined }),
    getConnectionState: () => 'connecting' as const,
    getSections: () => ({ sections: [], placement: {}, collapsed: [] }),
    getChannelAbilities: () => ({ rename: false, editTopic: false, addPeople: false, removePeople: false, setRoles: false, setPosting: false, archive: false }),
    getAgentPolicy: () => 'admins' as const,
    listMentionGroups: () => [],
    getOrgProfile: () => ({ name: null, logoUrl: null }),
    saveOrgProfile: async () => {},
    subscribe: (handler: (e: DomainEvent) => void) => {
      emitRef.emit = handler
      return noopUnsub
    },
    subscribeChannel: () => noopUnsub,
    markRead: async () => {},
    acknowledgeAccess: () => {},
    archiveChannel: async () => {},
    unarchiveChannel: async () => {},
    muteConversation: verbs.muteConversation ?? (async () => {}),
    unmuteConversation: verbs.unmuteConversation ?? (async () => {}),
    connect: async () => {},
    disconnect: async () => {},
  } as unknown as Acl
}

const shown: string[] = []

beforeEach(() => {
  shown.length = 0
  localStorage.setItem('tayet.notifications', 'on')
  vi.stubGlobal(
    'Notification',
    class {
      static permission = 'granted'
      onclick: unknown = null
      constructor(title: string) {
        shown.push(title)
      }
      close() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('useChat — mute', () => {
  it('muteConversation and unmuteConversation forward to the Acl, and a rejection propagates', async () => {
    const mute = vi.fn(async () => {})
    const unmute = vi.fn(async () => Promise.reject(new Error('x')))
    const acl = fakeAcl({}, { muteConversation: mute, unmuteConversation: unmute })
    const { result } = renderHook(() => useChat(acl))
    await result.current.muteConversation(DM.id)
    expect(mute).toHaveBeenCalledWith(DM.id)
    await expect(result.current.unmuteConversation(DM.id)).rejects.toThrow()
    expect(unmute).toHaveBeenCalledWith(DM.id)
  })

  it('a message delivered right after its conversation was muted, before React commits, stays silent', async () => {
    const emitRef: { emit?: (e: DomainEvent) => void } = {}
    const acl = fakeAcl(emitRef)
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.channels).toHaveLength(3))
    // Selection of the first channel (the wide default) must not hide the conversations under test.
    expect(result.current.selectedId).toBe(ORG.id)
    act(() => {
      emitRef.emit!({ t: 'channel.changed', channel: { ...DM, muted: true } })
      emitRef.emit!(received(DM.id))
      emitRef.emit!(received(CONTROL.id))
    })
    await waitFor(() => expect(shown).toEqual(['bruno']))
    await new Promise((r) => setTimeout(r, 0))
    expect(shown).toEqual(['bruno'])
  })
})
