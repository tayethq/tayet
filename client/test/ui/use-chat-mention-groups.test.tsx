// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useChat } from '../../src/ui/useChat'
import { OrgAccessDeniedError } from '../../src/acl'
import type { Acl, ChannelId, DomainEvent, RosterEntry, MentionGroup, MentionGroupDraft, MentionGroupId, Person, UserId, Message, MessageId, SendOpts } from '../../src/acl'

afterEach(cleanup)

const ana = 'ana' as UserId
const draft: MentionGroupDraft = { name: 'Plantão', handle: 'plantao', description: null, members: [ana] }
const group: MentionGroup = { ...draft, id: 'group' as MentionGroupId, active: true }

function fakeAcl(admin: boolean) {
  const listeners = new Set<(event: DomainEvent) => void>()
  const verbs = {
    listMentionGroups: vi.fn(() => [group]),
    createMentionGroup: vi.fn(async () => {}),
    updateMentionGroup: vi.fn(async () => {}),
    setMentionGroupActive: vi.fn(async () => {}),
  }
  const acl = {
    ...verbs,
    isOrgAdmin: vi.fn(async () => admin),
    listPeople: async () => [],
    getAgentPolicy: () => 'members',
    getOrgProfile: () => ({ name: null, logoUrl: null }),
    getChannels: async () => [],
    getArchivedChannels: async () => [],
    getDevices: async () => [],
    currentUser: async () => ({ id: 'me', displayName: 'Me', kind: 'member' }),
    getConnectionState: () => 'connecting',
    getSections: () => ({ sections: [], placement: {}, collapsed: [] }),
    subscribe: (listener: (event: DomainEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    subscribeChannel: () => () => {},
  } as unknown as Acl
  return { acl, ...verbs, emit: (event: DomainEvent) => listeners.forEach((listener) => listener(event)) }
}

describe('useChat mention groups', () => {
  it('reads at initialization and subscription, then on mentionGroups.changed for a non-admin', async () => {
    const { acl, emit, listMentionGroups } = fakeAcl(false)
    const { result } = renderHook(() => useChat(acl))
    expect(result.current.mentionGroups).toEqual([group])
    expect(listMentionGroups).toHaveBeenCalledTimes(2)
    await act(async () => {})
    expect(result.current.orgAdmin).toBe(false)
    const synced = [{ ...group, active: false }]
    listMentionGroups.mockReturnValue(synced)
    act(() => emit({ t: 'mentionGroups.changed' }))
    expect(result.current.mentionGroups).toEqual(synced)
    expect(listMentionGroups).toHaveBeenCalledTimes(3)
  })

  it('loads and refreshes detail members for a non-admin when an active group arrives', async () => {
    const { acl, emit, listMentionGroups } = fakeAcl(false)
    const member: Person = {
      user: { id: ana, displayName: 'Ana', kind: 'member' }, pending: false, self: false,
    }
    const listPeople = vi.fn(async () => [member])
    Object.assign(acl, { listPeople })
    listMentionGroups.mockReturnValue([])
    const { result } = renderHook(() => useChat(acl))
    await act(async () => {})
    expect(listPeople).not.toHaveBeenCalled()

    listMentionGroups.mockReturnValue([group])
    await act(async () => emit({ t: 'mentionGroups.changed' }))
    expect(result.current.orgAdmin).toBe(false)
    expect(result.current.people).toEqual([member])

    const renamed = { ...member, user: { ...member.user, displayName: 'Ana Maria' } }
    listPeople.mockResolvedValue([renamed])
    await act(async () => emit({ t: 'people.changed' }))
    expect(result.current.people).toEqual([renamed])

    let finish!: (people: Person[]) => void
    listPeople.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await act(async () => emit({ t: 'people.changed' }))
    listMentionGroups.mockReturnValue([])
    act(() => emit({ t: 'mentionGroups.changed' }))
    expect(result.current.people).toEqual([])
    await act(async () => { finish([renamed]) })
    expect(result.current.people).toEqual([])
  })

  it('passes the three verbs through and leaves the list to sync', async () => {
    const fake = fakeAcl(true)
    const { result } = renderHook(() => useChat(fake.acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    await act(async () => {
      await result.current.createMentionGroup(draft)
      await result.current.updateMentionGroup(group.id, draft)
      await result.current.setMentionGroupActive(group.id, false)
    })
    expect(fake.createMentionGroup).toHaveBeenCalledWith(draft)
    expect(fake.updateMentionGroup).toHaveBeenCalledWith(group.id, draft)
    expect(fake.setMentionGroupActive).toHaveBeenCalledWith(group.id, false)
    expect(result.current.mentionGroups).toEqual([group])
  })

  it.each(['createMentionGroup', 'updateMentionGroup', 'setMentionGroupActive'] as const)('drops orgAdmin and rethrows access denied from %s', async (verb) => {
    const fake = fakeAcl(true)
    const denied = new OrgAccessDeniedError()
    fake[verb].mockRejectedValue(denied)
    const { result } = renderHook(() => useChat(fake.acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    await act(async () => {
      const call = {
        createMentionGroup: () => result.current.createMentionGroup(draft),
        updateMentionGroup: () => result.current.updateMentionGroup(group.id, draft),
        setMentionGroupActive: () => result.current.setMentionGroupActive(group.id, false),
      }
      await expect(call[verb]()).rejects.toBe(denied)
    })
    expect(result.current.orgAdmin).toBe(false)
  })
})

it('clears joined ids on deselection and ignores a pending roster refresh', async () => {
  const fake = fakeAcl(false)
  const channel = 'chat' as ChannelId
  const active: RosterEntry = { user: { id: 'ana' as UserId, displayName: 'Ana', kind: 'member' }, role: 'member', state: 'active', self: false }
  const invited: RosterEntry = { ...active, user: { id: 'bea' as UserId, displayName: 'Bea', kind: 'member' }, state: 'invited' }
  let channelListener: ((e: DomainEvent) => void) | undefined
  let finish!: (entries: RosterEntry[]) => void
  const pending = new Promise<RosterEntry[]>((resolve) => { finish = resolve })
  const sendMessage = vi.fn(async () => 'message')
  const acl = Object.assign(fake.acl, {
    getMembers: vi.fn().mockResolvedValueOnce([active, invited]).mockReturnValueOnce(pending),
    getTimeline: async () => ({ items: [] }),
    markRead: async () => {},
    subscribeChannel: (_id: ChannelId, cb: (e: DomainEvent) => void) => {
      channelListener = cb
      return () => {}
    },
    sendMessage,
  })
  const { result } = renderHook(() => useChat(acl, { narrow: true }))
  act(() => result.current.select(channel))
  await waitFor(() => expect(result.current.activeMemberIds).toEqual(new Set([active.user.id])))
  act(() => result.current.send({ text: '@plantao' }, [], undefined, [{ group: group.id }]))
  expect(sendMessage).toHaveBeenCalledWith(channel, { kind: 'text', text: '@plantao' }, { chips: [{ group: group.id }], onFailed: expect.any(Function) })
  act(() => channelListener?.({ t: 'member.changed', channelId: channel } as DomainEvent))
  expect(acl.getMembers).toHaveBeenCalledTimes(2)
  act(() => result.current.deselect())
  expect(result.current.activeMemberIds).toEqual(new Set())
  await act(async () => { finish([active]) })
  expect(result.current.activeMemberIds).toEqual(new Set())
})

it('retries by failed attempt ID and preserves the original reply or thread', async () => {
  const { acl } = fakeAcl(false)
  const channel = 'chat' as ChannelId
  const target = { id: 'target', channelId: channel } as Message
  const failed = { id: 'failed', channelId: channel, replyTo: target.id, body: { kind: 'text', text: '@Ana' } } as Message
  const first = 'first' as UserId
  const second = 'second' as UserId
  const body = { text: '@Ana @Ana @plantao', rich: [{ t: 'p' as const, children: [
    { t: 'mention' as const, ref: 0, label: 'Ana' }, { t: 'text' as const, text: ' ' },
    { t: 'mention' as const, ref: 1, label: 'Ana' }, { t: 'text' as const, text: ' ' },
    { t: 'mention' as const, ref: 2, label: 'plantao' },
  ] }] }
  const chips = [{ user: first }, { user: second }, { group: group.id }]
  const sendMessage = vi.fn<Acl['sendMessage']>().mockResolvedValue('new' as MessageId)
  let notifyFailed: SendOpts['onFailed']
  sendMessage.mockRejectedValueOnce(new Error('before echo')).mockImplementationOnce(async (_channel, _body, opts) => {
    notifyFailed = opts?.onFailed
    throw new Error('send failed')
  })
  Object.assign(acl, {
    getMembers: async () => [], getTimeline: async () => ({ items: [] }),
    markRead: async () => {}, sendMessage,
  })
  const { result } = renderHook(() => useChat(acl, { narrow: true }))
  act(() => result.current.select(channel))
  act(() => result.current.send(body, [second], undefined, [{ user: second }]))
  act(() => result.current.startReply(target))
  act(() => result.current.send(body, [first, second], undefined, chips))
  await act(async () => { notifyFailed!(failed.id) })
  act(() => result.current.retry(failed))
  expect(sendMessage).toHaveBeenLastCalledWith(channel, { kind: 'text', ...body }, {
    replyTo: target.id, chips, mentions: [first, second], onFailed: expect.any(Function),
  })

  const withoutAttempt = { ...failed, id: 'unknown' as MessageId, replyTo: undefined, threadParent: target.id }
  act(() => result.current.retry(withoutAttempt))
  expect(sendMessage).toHaveBeenLastCalledWith(channel, failed.body, { thread: target.id })
})
