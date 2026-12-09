// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { Timeline } from '../../src/ui/components/Timeline'
import { useChat, type AgentExitLine } from '../../src/ui/useChat'
import type { Acl, AgentExit, Channel, ChannelId, DomainEvent, Message, MessageId, Person, Timestamp, User, UserId } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { applyLocale } from '../../src/ui/i18n'
import { en } from '../../src/ui/i18n/en'
import { copy, fill } from '../support/copy'

// The agent's exit in the conversation (workspace.md §39 items 1 to 3; ADR-120 Proposto dec. 9; PLANO-ADMIN §8.13
// M1, M2, P10): a line that is not a message, placed by its time between the loaded messages, breaking the group,
// under the day divider. Fixed clock: Friday, 30 Oct 2026, 12:00 local.

const NOW = new Date(2026, 9, 30, 12, 0)
const at = (d: number, h: number, mi = 0) => new Date(2026, 9, d, h, mi).getTime() as unknown as Timestamp

const uid = (s: string): UserId => s as unknown as UserId
const alice: User = { id: uid('@alice:tayet.local'), displayName: 'Alice Anderson', kind: 'member' }
const usersById = { [alice.id]: alice }

function message(id: string, sentAt: Timestamp): Message {
  return {
    id: `$${id}:tayet.local` as unknown as MessageId,
    channelId: '!c:tayet.local' as unknown as ChannelId,
    author: alice.id,
    body: { kind: 'text', text: id },
    sentAt,
    reactions: [],
    mine: false,
    mentionsMe: false,
  }
}

function exit(over: Partial<AgentExitLine> = {}): AgentExitLine {
  return {
    id: '$exit:tayet.local' as unknown as MessageId,
    at: at(30, 10, 30),
    agent: uid('@a-abcdefgh2345:tayet.local'),
    agentAt: { name: 'Relatório diário', color: 'argila' },
    code: 'transfer',
    byYou: false,
    ...over,
  }
}

const line = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-agent-exit]')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  applyLocale('pt-BR')
})

describe('the sentence (§39 item 3)', () => {
  const A = 'Relatório diário'
  const P = 'Diego Ramos'
  it.each([
    ['transfer, the person named', exit({ code: 'transfer', person: uid('@d:t'), personName: P }), fill(copy.timeline.agentExit.transfer, { agent: A, person: P }), [A, P]],
    ['transfer, no name', exit({ code: 'transfer' }), fill(copy.timeline.agentExit.transferNoName, { agent: A }), [A]],
    ['transfer, a person the organization does not name', exit({ code: 'transfer', person: uid('@d:t') }), fill(copy.timeline.agentExit.transferNoName, { agent: A }), [A]],
    ['operator, the person named', exit({ code: 'operator', person: uid('@d:t'), personName: P }), fill(copy.timeline.agentExit.operator, { agent: A, person: P }), [A, P]],
    ['operator, you (P10)', exit({ code: 'operator', person: uid('@me:t'), personName: 'Eu', byYou: true }), fill(copy.timeline.agentExit.operatorByYou, { agent: A }), [A]],
    ['operator, no name', exit({ code: 'operator' }), fill(copy.timeline.agentExit.operatorNoName, { agent: A }), [A]],
    ['removal, never a name', exit({ code: 'removal', personName: P }), fill(copy.timeline.agentExit.removal, { agent: A }), [A]],
  ])('%s', (_name, e, sentence, bold) => {
    const { container } = render(<Timeline messages={[message('m1', at(30, 9))]} exits={[e]} usersById={usersById} />)
    const row = line(container)!
    expect(row.textContent).toBe(sentence)
    expect([...row.querySelectorAll('.agent-exit__name')].map((n) => n.textContent)).toEqual(bold)
    expect(row.textContent).not.toContain('@')
  })

  it('the 22 agent avatar with the agent mark, in its colour; the removed agent in the default colour (M2)', () => {
    const { container } = render(
      <Timeline messages={[message('m1', at(30, 9))]} exits={[exit(), exit({ id: '$r:t' as unknown as MessageId, at: at(30, 11), code: 'removal', agentAt: { name: 'X' } })]} usersById={usersById} />,
    )
    const [first, second] = [...container.querySelectorAll<HTMLElement>('[data-agent-exit]')]
    const avatar = first!.querySelector<HTMLElement>('[data-agent-avatar]')!
    expect(avatar.getAttribute('aria-label')).toBe(copy.agent.label)
    expect(avatar.getAttribute('data-agent-color')).toBe('argila')
    expect(avatar.querySelector('[data-size="gestao"]')).not.toBeNull()
    expect(avatar.querySelector('[data-agent-mark]')).not.toBeNull()
    expect(second!.querySelector('[data-agent-avatar]')!.getAttribute('data-agent-color')).toBe('areia')
  })

  it('English', () => {
    applyLocale('en')
    const { container } = render(<Timeline messages={[message('m1', at(30, 9))]} exits={[exit({ code: 'removal' })]} usersById={usersById} />)
    expect(line(container)!.textContent).toBe(fill(en.timeline.agentExit.removal, { agent: 'Relatório diário' }))
  })
})

describe('the place (M1; §39 item 1)', () => {
  it('between the messages by its time, breaking the group; not a message (no actions, no reaction, no thread)', () => {
    const { container } = render(
      <Timeline messages={[message('m1', at(30, 9)), message('m2', at(30, 11))]} exits={[exit({ at: at(30, 10) })]} usersById={usersById} />,
    )
    const children = [...container.querySelector('.timeline')!.children]
    const kinds = children.map((c) => (c.matches('[data-agent-exit]') ? 'exit' : c.classList.contains('message__group') ? 'group' : c.classList.contains('timeline__day') ? 'day' : 'other'))
    expect(kinds).toEqual(['day', 'group', 'exit', 'group'])
    const row = line(container)!
    expect(row.querySelector('button')).toBeNull()
    expect(row.closest('.message__group')).toBeNull()
    expect(findProtocolLeaksInText(row.outerHTML)).toEqual([])
  })

  it('after the last message, before the end of the timeline', () => {
    const { container } = render(<Timeline messages={[message('m1', at(30, 9))]} exits={[exit({ at: at(30, 10) })]} usersById={usersById} />)
    expect(container.querySelector('.timeline')!.lastElementChild!.matches('[data-agent-exit]')).toBe(true)
  })

  it('on a day of its own, under its day divider; the next day opens its divider after it', () => {
    const { container } = render(
      <Timeline messages={[message('m1', at(28, 9)), message('m2', at(30, 9))]} exits={[exit({ at: at(29, 15) })]} usersById={usersById} />,
    )
    const children = [...container.querySelector('.timeline')!.children]
    const kinds = children.map((c) => (c.matches('[data-agent-exit]') ? 'exit' : c.classList.contains('message__group') ? 'group' : 'day'))
    expect(kinds).toEqual(['day', 'group', 'day', 'exit', 'day', 'group'])
    expect(children[2]!.getAttribute('aria-label')).toBe(copy.timeline.dayYesterday)
  })

  it('with older history still to load, an exit before the first loaded message waits for its page', () => {
    const messages = [message('m1', at(30, 9))]
    const exits = [exit({ at: at(30, 8) })]
    const { container, rerender } = render(<Timeline messages={messages} exits={exits} usersById={usersById} onLoadOlder={() => {}} />)
    expect(line(container)).toBeNull()
    rerender(<Timeline messages={messages} exits={exits} usersById={usersById} />)
    expect(line(container)).not.toBeNull()
  })
})

describe('useChat: the exits of the open conversation', () => {
  const CH = '!c:tayet.local' as unknown as ChannelId
  const channel: Channel = { id: CH, name: '#r', kind: 'public', memberCount: 2, unread: { count: 0, mentions: 0 } }
  const DIEGO = uid('@diego:tayet.local')
  const people: Person[] = [{ user: { id: DIEGO, displayName: 'Diego Ramos', kind: 'member' }, pending: false, self: false }]
  const named: AgentExit = { ...exit({ code: 'transfer', person: DIEGO }) }
  delete (named as Partial<AgentExitLine>).personName

  function fakeAcl() {
    const handlers = new Set<(e: DomainEvent) => void>()
    const listAgentExits = vi.fn(async () => [named])
    const acl = {
      getChannels: async () => [channel],
      getArchivedChannels: async () => [],
      getChannel: async () => channel,
      getMembers: async () => [],
      getDevices: async () => [],
      currentUser: async () => ({ id: alice.id, displayName: alice.displayName }),
      getThreadUnread: async () => ({ unread: false }),
      getTimeline: async () => ({ items: [] }),
      getPresence: () => 'offline' as const,
      getConnectionState: () => 'connecting' as const,
      getSections: () => ({ sections: [], placement: {}, collapsed: [] }),
      getChannelAbilities: () => ({ rename: false, editTopic: false, addPeople: false, removePeople: false, setRoles: false, setPosting: false, archive: false }),
      listPanels: async () => [],
      listCommands: async () => [],
      listAgentExits,
      listPeople: async () => people,
      isOrgAdmin: async () => false,
      // ADR-120 dec. 2 (PLANO-ADMIN §8.17 S2): useChat reads the policy for every session.
      getAgentPolicy: () => 'admins' as const,
      listMentionGroups: () => [],
      getOrgProfile: () => ({ name: null, logoUrl: null }),
      saveOrgProfile: async () => {},
      subscribe: () => () => {},
      subscribeChannel: (_id: ChannelId, h: (e: DomainEvent) => void) => {
        handlers.add(h)
        return () => handlers.delete(h)
      },
      markRead: async () => {},
      acknowledgeAccess: () => {},
      connect: async () => {},
      disconnect: async () => {},
    } as unknown as Acl
    const emit = (e: DomainEvent): void => act(() => [...handlers].forEach((h) => h(e)))
    return { acl, emit, listAgentExits }
  }

  it('reads them on select with the person\'s name from the organization, then follows agentExits.changed', async () => {
    vi.useRealTimers()
    try {
      const fake = fakeAcl()
      const { result } = renderHook(() => useChat(fake.acl))
      act(() => result.current.select(CH))
      await waitFor(() => expect(result.current.agentExits).toHaveLength(1))
      expect(fake.listAgentExits).toHaveBeenCalledWith(CH)
      expect(result.current.agentExits[0]!.personName).toBe('Diego Ramos')
      const unknown: AgentExit = { ...named, id: '$x:t' as unknown as MessageId, person: uid('@nobody:tayet.local') }
      fake.emit({ t: 'agentExits.changed', channelId: CH, exits: [named, unknown] })
      await waitFor(() => expect(result.current.agentExits).toHaveLength(2))
      expect(result.current.agentExits[1]!.personName).toBeUndefined()
    } finally {
      // The file's afterEach runs the pending fake timers.
      vi.useFakeTimers()
    }
  })
})
