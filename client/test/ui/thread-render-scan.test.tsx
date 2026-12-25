// @vitest-environment jsdom
import { structuredBodies } from '../support/card-blocks'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, act } from '@testing-library/react'
import { ThreadPanel } from '../../src/ui/components/ThreadPanel'
import { MediaProvider } from '../../src/ui/MediaContext'
import { saveFile } from '../../src/ui/save-file'
import type { Message, User, ChannelId, UserId, MessageId, MediaRef, ResolvedMedia } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'

vi.mock('../../src/ui/save-file', () => ({ saveFile: vi.fn() }))

// P1 gate #2 for threads (PLANO-FASE-1-THREADS §5.2): the thread panel is a NEW P1 surface. Mount
// it with fixtures whose ids carry REAL protocol shapes (the ADR-008 residual: the runtime id value
// IS the protocol id, and threadParent is a protocol-shaped event id) and scan the rendered DOM. If
// any component ever rendered an id/author/threadParent or leaked an m.thread/rel_type, the scan
// turns red. Clean fields (display names, text) must still render.

const cid = (s: string): ChannelId => s as unknown as ChannelId
const uid = (s: string): UserId => s as unknown as UserId
const mid = (s: string): MessageId => s as unknown as MessageId
const tms = (n: number) => n as unknown as Message['sentAt']

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Thread panel DOM render-scan (P1 on screen)', () => {
  const alice: User = { id: uid('@alice:tayet.local'), displayName: 'Alice Anderson', kind: 'member' }
  const bob: User = { id: uid('@bob:tayet.local'), displayName: 'Bob Brown', kind: 'member' }
  const usersById: Record<string, User> = { [alice.id]: alice, [bob.id]: bob }
  const channelId = cid('!engineering:tayet.local')

  const root: Message = {
    id: mid('$root:tayet.local'),
    channelId,
    author: alice.id,
    body: { kind: 'text', text: 'Should we ship on Friday?' },
    sentAt: tms(1),
    reactions: [],
    mine: false,
    mentionsMe: false,
  }
  // Replies carry a protocol-shaped threadParent (the root's id) — must NOT reach the DOM.
  const replies: Message[] = [
    {
      id: mid('$r1:tayet.local'),
      channelId,
      author: bob.id,
      body: { kind: 'text', text: 'Yes, lets do it' },
      sentAt: tms(2),
      reactions: [],
      threadParent: root.id,
      mine: false,
      mentionsMe: false,
    },
    {
      id: mid('$r2:tayet.local'),
      channelId,
      author: alice.id,
      body: { kind: 'text', text: 'Agreed' },
      sentAt: tms(3),
      editedAt: tms(4),
      reactions: [],
      threadParent: root.id,
      mine: false,
      mentionsMe: false,
      status: 'pending',
    },
  ]

  it('renders the blocks of a card and an approval without protocol shapes', () => {
    const agent: User = { id: uid('@a-abcdefghijkl:tayet.local'), displayName: 'Relatório', kind: 'agent' }
    const rows = structuredBodies.map((body, index) => ({
      ...replies[0]!, id: mid(`$card${index}:tayet.local`), author: agent.id, body,
    }))
    const { container } = render(<ThreadPanel root={root} messages={rows}
      usersById={{ ...usersById, [agent.id]: agent }} onClose={() => {}} onSend={() => {}} />)
    expect(container.querySelectorAll('.card__container-content')).toHaveLength(2)
    expect(container.querySelectorAll('.card__fields')).toHaveLength(2)
    expect(container.querySelectorAll('.card__context')).toHaveLength(2)
    expect(container.querySelectorAll('[role="note"]')).toHaveLength(2)
    expect(container.querySelector('.approval__slot--blocks')).toBeTruthy()
    expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
  })

  it('renders a voice reply through the shared row and scans the thread', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe')
    const voice: Message = {
      ...replies[0]!,
      body: { kind: 'file', media: 'mxc://tayet.local/voice-secret' as MediaRef, name: 'voice.wav', size: 100, mimetype: 'audio/wav', voice: { durationMs: 3000 } },
    }
    const { container, getByRole } = render(
      <ThreadPanel root={root} messages={[voice]} usersById={usersById} onClose={() => {}} onSend={() => {}} />,
    )
    expect(getByRole('group', { name: 'Mensagem de voz, 0:03' })).toBeTruthy()
    expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
  })

  it('renders a file reply through the shared row and scans the thread in each of its states', async () => {
    const settle: Array<{ resolve: (m: ResolvedMedia) => void; reject: (e: Error) => void }> = []
    const file: Message = {
      ...replies[0]!,
      body: { kind: 'file', media: 'mxc://tayet.local/file-secret' as MediaRef, name: 'nota.pdf', size: 84_000, mimetype: 'application/pdf' },
    }
    const { container, getByRole, getByText } = render(
      <MediaProvider resolve={() => new Promise<ResolvedMedia>((resolve, reject) => settle.push({ resolve, reject }))}>
        <ThreadPanel root={root} messages={[file]} usersById={usersById} onClose={() => {}} onSend={() => {}} />
      </MediaProvider>,
    )
    const scan = () => {
      expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
      expect(container.innerHTML).not.toContain('file-secret')
    }
    const link = () => getByRole('link', { name: fill(copy.timeline.fileDownload, { name: 'nota.pdf' }) })
    scan()
    fireEvent.click(link())
    // By its text: the panel's composer has a status of its own.
    expect(getByText(copy.timeline.downloading).closest('.file-card [role="status"]')).not.toBeNull()
    scan()
    await act(async () => settle[0]!.reject(new Error('media fetch failed: mxc://tayet.local/file-secret')))
    expect(getByRole('alert').textContent).toBe(copy.timeline.downloadFailed)
    scan()
    fireEvent.click(getByRole('button', { name: copy.timeline.retry }))
    await act(async () => settle[1]!.resolve({ url: 'blob:tayet/file', release: () => {} }))
    expect(link().getAttribute('href')).toBe('blob:tayet/file')
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('blob:tayet/file', 'nota.pdf')
    scan()
  })

  it('renders root + replies and leaks NO protocol shape into the DOM', () => {
    const { container } = render(
      <ThreadPanel
        root={root}
        messages={replies}
        usersById={usersById}
        unread={{ unread: true }}
        onClose={() => {}}
        onSend={() => {}}
        onOpenProfile={() => {}}
      />,
    )

    const text = container.textContent ?? ''
    // Positive controls: clean, user-facing content IS on screen.
    expect(text).toContain('Thread')
    expect(text).toContain('Should we ship on Friday?') // root
    expect(text).toContain('Bob Brown') // reply author
    expect(text).toContain('Yes, lets do it') // reply
    expect(text).toContain(copy.timeline.edited)
    // Per-thread unread (ADR-067): a dot named "Unread replies", no number.
    expect(container.querySelector(`[aria-label="${copy.thread.unreadReplies}"]`)?.textContent).toBe('')

    // Grouped layout parity with the main timeline: the group-start row carries a wall-clock
    // timestamp (absent in the old flat author-per-message layout).
    expect(container.querySelector('.message__timestamp')).toBeTruthy()

    // P1 gate: the full rendered HTML (incl. attributes) carries no mxid/room-id/event-id/mxc/
    // m.room.* and no leaked relation (m.thread/rel_type). The protocol-shaped threadParent must
    // never surface.
    expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
  })
})
