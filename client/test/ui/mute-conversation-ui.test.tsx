// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, within, act, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { ChannelList } from '../../src/ui/components/ChannelList'
import { Workspace } from '../../src/ui/components/Workspace'
import { placeMenu } from '../../src/ui/components/ConversationMenu'
import { MediaProvider } from '../../src/ui/MediaContext'
import type { Channel, ChannelId, UserId } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'

// Mute a conversation, on screen: the muted row of each kind, the row's ⋯ and its menu (wide) or sheet (narrow),
// the failure note, and the bell on the header. The ids carry protocol shapes on purpose: the scan proves none
// reaches the DOM.

const cid = (s: string): ChannelId => s as unknown as ChannelId
const uid = (s: string): UserId => s as unknown as UserId

const chan = (id: string, name: string, kind: Channel['kind'], unread = { count: 0, mentions: 0 }, extra: Partial<Channel> = {}): Channel => ({
  id: cid(id),
  name,
  kind,
  memberCount: 3,
  unread,
  ...extra,
})

const ENG = chan('!eng:tayet.local', '#engineering', 'public', { count: 3, mentions: 0 })
const OPS = chan('!ops:tayet.local', '#ops', 'public', { count: 0, mentions: 0 }, { muted: true })
const DM = chan('!dm:tayet.local', 'Carol Dias', 'dm', { count: 2, mentions: 0 }, { muted: true, peer: uid('@carol:tayet.local') })
const GROUP = chan('!grp:tayet.local', 'Ana, Bruno', 'group', { count: 0, mentions: 1 }, { muted: true, participants: [uid('@ana:tayet.local'), uid('@bruno:tayet.local')] })

const L = copy.list
// The row button's name from its content: text, and an element's aria-label in place of its content, skipping
// aria-hidden subtrees. Inline, so no separators (jsdom has no CSS). Enough for these rows, which carry no
// aria-label of their own.
const nameOf = (el: Element): string => {
  const parts: string[] = []
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '')
      return
    }
    if (!(node instanceof Element) || node.getAttribute('aria-hidden') === 'true') return
    const label = node.getAttribute('aria-label')
    if (label !== null) {
      parts.push(label)
      return
    }
    node.childNodes.forEach(walk)
  }
  el.childNodes.forEach(walk)
  return parts.join('').replace(/\s+/g, ' ').trim()
}
const rowButton = (container: HTMLElement, text: string): HTMLButtonElement =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('button.channel')).find((b) => b.textContent?.includes(text))!

afterEach(cleanup)

describe('the muted row', () => {
  it('each kind: data-muted, the crossed bell labelled after the name, the unread label last', () => {
    const { container } = render(
      <MediaProvider resolve={async () => ({ url: '', release: () => {} })}>
        <ChannelList channels={[ENG, OPS, DM, GROUP]} onSelect={() => {}} />
      </MediaProvider>,
    )
    for (const text of ['ops', 'Carol Dias', 'Ana, Bruno']) {
      const b = rowButton(container, text)
      expect(b.dataset.muted).toBe('true')
      const bell = b.querySelector('.channel__muted')!
      expect(bell.getAttribute('role')).toBe('img')
      expect(bell.getAttribute('aria-label')).toBe(L.muted)
      expect(b.querySelector('.channel__title .channel__name')).not.toBeNull()
    }
    // The name, then the bell's label, then the unread label last (jsdom has no flex, so no separators here).
    const name = nameOf(rowButton(container, 'Ana, Bruno'))
    const mention = fill(L.mentions.one, { n: 1 })
    expect(name.indexOf('Ana, Bruno')).toBeLessThan(name.indexOf(L.muted))
    expect(name.endsWith(L.muted + mention)).toBe(true)
    expect(rowButton(container, 'engineering').dataset.muted).toBeUndefined()
    expect(rowButton(container, 'engineering').querySelector('.channel__muted')).toBeNull()
  })

  it('no dot without a mention; the pill with a mention even at count 0; an unmuted row at count 0 shows nothing', () => {
    const mutedPill = chan('!a:tayet.local', '#a', 'public', { count: 0, mentions: 2 }, { muted: true })
    const plainPill = chan('!b:tayet.local', '#b', 'public', { count: 0, mentions: 2 })
    const plainDot = chan('!c:tayet.local', '#c', 'public', { count: 4, mentions: 0 })
    const { container } = render(<ChannelList channels={[DM, mutedPill, plainPill, plainDot]} onSelect={() => {}} />)
    expect(rowButton(container, 'Carol Dias').querySelector('.channel__unread-dot, .badge')).toBeNull()
    expect(rowButton(container, '#a').querySelector('.badge--mention')?.textContent).toBe('2')
    expect(rowButton(container, '#b').querySelector('.channel__unread-dot, .badge')).toBeNull()
    expect(rowButton(container, '#c').querySelector('.channel__unread-dot')).not.toBeNull()
  })

  it('an unmuted row keeps its accessible name, with or without the options wired', () => {
    const bare = render(<ChannelList channels={[ENG]} onSelect={() => {}} />)
    const before = nameOf(rowButton(bare.container, 'engineering'))
    const beforeHtml = rowButton(bare.container, 'engineering').innerHTML
    cleanup()
    const wired = render(<ChannelList channels={[ENG]} onSelect={() => {}} options={{ onOpen: () => {} }} />)
    expect(nameOf(rowButton(wired.container, 'engineering'))).toBe(before)
    expect(rowButton(wired.container, 'engineering').innerHTML).toBe(beforeHtml)
    expect(before.endsWith(fill(L.unread.other, { n: 3 }))).toBe(true)
  })

  it('the ⋯ is a sibling of the select button, labelled by the conversation; an archived row has none', () => {
    const archived = chan('!old:tayet.local', '#old', 'public', undefined, { archived: true })
    const { container, getByRole, queryByRole } = render(
      <ChannelList channels={[ENG, DM]} archived={[archived]} onSelect={() => {}} options={{ onOpen: () => {} }} />,
    )
    const more = getByRole('button', { name: fill(L.options, { name: 'engineering' }) })
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.parentElement?.tagName).toBe('LI')
    expect(more.closest('button.channel')).toBeNull()
    expect(more.parentElement).toBe(rowButton(container, 'engineering').parentElement)
    expect(getByRole('button', { name: fill(L.options, { name: 'Carol Dias' }) })).toBeTruthy()
    expect(queryByRole('button', { name: fill(L.options, { name: 'old' }) })).toBeNull()
  })
})

describe('placeMenu', () => {
  const root = { left: 0, top: 0, width: 1200, height: 800 }
  it('below the ⋯, its left edge on the ⋯', () => {
    expect(placeMenu({ left: 230, top: 100, width: 22, height: 22 }, { width: 232, height: 44 }, root, 4)).toEqual({ left: 230, top: 126, up: false })
  })
  it('above the ⋯ when the menu does not fit below', () => {
    expect(placeMenu({ left: 230, top: 760, width: 22, height: 22 }, { width: 232, height: 44 }, root, 4)).toEqual({ left: 230, top: 712, up: true })
  })
  it('relative to the root', () => {
    expect(placeMenu({ left: 250, top: 120, width: 22, height: 22 }, { width: 232, height: 44 }, { left: 20, top: 20, width: 1200, height: 800 }, 4)).toEqual({ left: 230, top: 126, up: false })
  })
})

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mountWorkspace(opts: { channels?: Channel[]; narrow?: boolean; selected?: ChannelId; mute?: (id: ChannelId) => Promise<void>; unmute?: (id: ChannelId) => Promise<void>; onSelect?: (id: ChannelId) => void } = {}) {
  const mute = vi.fn(opts.mute ?? (async () => {}))
  const unmute = vi.fn(opts.unmute ?? (async () => {}))
  const onSelect = vi.fn(opts.onSelect ?? (() => {}))
  const el = (channels: Channel[]): ReactElement => (
    <MediaProvider resolve={async () => ({ url: '', release: () => {} })}>
      <Workspace
        narrow={opts.narrow}
        channels={channels}
        selectedChannelId={opts.selected}
        messages={[]}
        usersById={{}}
        connection="connected"
        onSelectChannel={onSelect}
        onSend={() => {}}
        onMuteConversation={mute}
        onUnmuteConversation={unmute}
      />
    </MediaProvider>
  )
  const view = render(el(opts.channels ?? [ENG, OPS, DM]))
  return { ...view, mute, unmute, onSelect, rerenderWith: (channels: Channel[]) => view.rerender(el(channels)) }
}

const optionsOf = (name: string) => fill(L.options, { name })

describe('the row menu (wide)', () => {
  it('opens from the ⋯ as a direct child of the workspace root, outside the sidebar, with one item by state', () => {
    const w = mountWorkspace()
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    const menu = w.getByRole('menu', { name: optionsOf('engineering') })
    expect(menu.parentElement?.classList.contains('workspace')).toBe(true)
    expect(menu.closest('.sidebar')).toBeNull()
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([L.mute])
    expect(w.getByRole('button', { name: optionsOf('engineering') }).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem'))
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(w.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(w.getByRole('button', { name: optionsOf('engineering') }))
    fireEvent.click(w.getByRole('button', { name: optionsOf('ops') }))
    expect(within(w.getByRole('menu', { name: optionsOf('ops') })).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([L.unmute])
  })

  it('the item takes the focus only once the menu is placed (a hidden element cannot take it in a browser)', () => {
    const seen: string[] = []
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'menuitem') seen.push(this.closest<HTMLElement>('[role="menu"]')?.style.visibility ?? '')
    })
    try {
      const w = mountWorkspace()
      fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
      expect(seen).toEqual([''])
    } finally {
      focus.mockRestore()
    }
  })

  it('the arrows stay on the one item; Tab and a press outside close it', () => {
    const w = mountWorkspace()
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    const menu = w.getByRole('menu')
    const item = within(menu).getByRole('menuitem')
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item)
    fireEvent.keyDown(menu, { key: 'Tab' })
    expect(w.queryByRole('menu')).toBeNull()
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    fireEvent.pointerDown(document.body)
    expect(w.queryByRole('menu')).toBeNull()
  })

  it('closes when the conversation list scrolls, when the window is resized, and when its row leaves the list', () => {
    const w = mountWorkspace()
    const open = () => fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    open()
    fireEvent.scroll(w.container.querySelector('.channel-list')!)
    expect(w.queryByRole('menu')).toBeNull()
    open()
    fireEvent(window, new Event('resize'))
    expect(w.queryByRole('menu')).toBeNull()
    open()
    w.rerenderWith([OPS, DM])
    expect(w.queryByRole('menu')).toBeNull()
  })

  it('choosing calls the verb and hands the focus back to the ⋯; the item is aria-disabled while pending', async () => {
    const d = deferred()
    const w = mountWorkspace({ mute: () => d.promise })
    const more = w.getByRole('button', { name: optionsOf('engineering') })
    fireEvent.click(more)
    fireEvent.click(within(w.getByRole('menu')).getByRole('menuitem'))
    expect(w.mute).toHaveBeenCalledWith(ENG.id)
    expect(w.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(more)
    fireEvent.click(more)
    const item = within(w.getByRole('menu')).getByRole('menuitem')
    expect(item.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(item)
    expect(w.mute).toHaveBeenCalledTimes(1)
    await act(async () => d.resolve())
    expect(within(w.getByRole('menu')).getByRole('menuitem').getAttribute('aria-disabled')).toBeNull()
  })

  it('a rejection leaves the row and puts one status note under it, which leaves on the next action', async () => {
    const w = mountWorkspace({ mute: async () => Promise.reject(new Error('x')), unmute: async () => Promise.reject(new Error('y')) })
    const fail = async (name: string) => {
      fireEvent.click(w.getByRole('button', { name: optionsOf(name) }))
      fireEvent.click(within(w.getByRole('menu')).getByRole('menuitem'))
      await waitFor(() => expect(w.queryByRole('status')).not.toBeNull())
    }
    await fail('engineering')
    const note = w.getByRole('status')
    expect(note.textContent).toBe(L.muteFailed)
    expect(note.parentElement).toBe(rowButton(w.container, 'engineering').parentElement)
    expect(rowButton(w.container, 'engineering').dataset.muted).toBeUndefined()
    // Opening a menu takes it away (and so does trying again, which opens the menu first).
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    expect(w.queryByRole('status')).toBeNull()
    fireEvent.keyDown(w.getByRole('menu'), { key: 'Escape' })
    // Selecting a conversation takes it away.
    await fail('ops')
    expect(w.getByRole('status').textContent).toBe(L.unmuteFailed)
    expect(w.getAllByRole('status')).toHaveLength(1)
    fireEvent.click(rowButton(w.container, 'engineering'))
    expect(w.queryByRole('status')).toBeNull()
    expect(w.onSelect).toHaveBeenCalledWith(ENG.id)
  })

  it('leaks no protocol shape with the menu open, a note shown and a muted header', async () => {
    const w = mountWorkspace({ selected: OPS.id, mute: async () => Promise.reject(new Error('x')) })
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    fireEvent.click(within(w.getByRole('menu')).getByRole('menuitem'))
    const row = rowButton(w.container, 'engineering').parentElement
    await waitFor(() => expect(row?.querySelector('.channel-row__note[role="status"]')?.textContent).toBe(L.muteFailed))
    fireEvent.click(w.getByRole('button', { name: optionsOf('ops') }))
    expect(findProtocolLeaksInText(w.container.innerHTML)).toEqual([])
  })
})

describe('the row sheet (narrow)', () => {
  it('the ⋯ opens a dialog with one button by state; choosing calls the verb and focuses the row', async () => {
    const w = mountWorkspace({ narrow: true })
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    expect(w.queryByRole('menu')).toBeNull()
    const sheet = w.getByRole('dialog', { name: optionsOf('engineering') })
    expect(within(sheet).getAllByRole('button').map((b) => b.textContent)).toEqual([L.mute])
    expect(rowButton(w.container, 'engineering').parentElement?.dataset.held).toBe('true')
    fireEvent.click(within(sheet).getByRole('button'))
    expect(w.mute).toHaveBeenCalledWith(ENG.id)
    expect(w.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(rowButton(w.container, 'engineering'))
    fireEvent.click(w.getByRole('button', { name: optionsOf('Carol Dias') }))
    expect(within(w.getByRole('dialog')).getAllByRole('button').map((b) => b.textContent)).toEqual([L.unmute])
  })

  it('the button is aria-disabled while the verb is pending', async () => {
    const d = deferred()
    const w = mountWorkspace({ narrow: true, mute: () => d.promise })
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    fireEvent.click(within(w.getByRole('dialog')).getByRole('button'))
    fireEvent.click(w.getByRole('button', { name: optionsOf('engineering') }))
    const button = within(w.getByRole('dialog')).getByRole('button')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(w.mute).toHaveBeenCalledTimes(1)
    await act(async () => d.resolve())
    expect(within(w.getByRole('dialog')).getByRole('button').getAttribute('aria-disabled')).toBeNull()
  })
})

describe('the header of a muted conversation', () => {
  for (const narrow of [false, true]) {
    for (const c of [OPS, DM, GROUP]) {
      it(`${c.kind}, ${narrow ? 'narrow' : 'wide'}: the crossed bell after the title`, () => {
        const w = mountWorkspace({ narrow, channels: [ENG, c], selected: c.id })
        const header = w.container.querySelector(narrow ? '.channel-screen-header' : '.channel-header')!
        const bell = within(header as HTMLElement).getByRole('img', { name: L.muted })
        expect(bell.getAttribute('title')).toBe(narrow ? null : L.muted)
      })
    }
  }

  it('an unmuted conversation has none', () => {
    const w = mountWorkspace({ selected: ENG.id })
    expect(within(w.container.querySelector('.channel-header') as HTMLElement).queryByRole('img', { name: L.muted })).toBeNull()
  })

  // The name carries the cut (its own box, styles.css .channel-header__title-text); the bell is its sibling inside
  // the heading, so a long name never cuts it.
  for (const narrow of [false, true]) {
    it(`${narrow ? 'narrow' : 'wide'}: the bell is in the heading, outside the name that cuts`, () => {
      const w = mountWorkspace({ narrow, channels: [ENG, OPS], selected: OPS.id })
      const header = w.container.querySelector(narrow ? '.channel-screen-header' : '.channel-header') as HTMLElement
      const heading = within(header).getByRole('heading', { level: 2 })
      const bell = within(heading).getByRole('img', { name: L.muted })
      const cut = heading.querySelector('.channel-header__title-text')!
      expect(cut).not.toBeNull()
      expect(cut.textContent).toContain(OPS.name.replace(/^#/, ''))
      expect(cut.contains(bell)).toBe(false)
      expect(bell.parentElement).toBe(heading)
      expect(heading.classList.contains('channel-header__name--muted')).toBe(true)
    })

    it(`${narrow ? 'narrow' : 'wide'}: an unmuted title keeps its markup, with no box of its own for the name`, () => {
      const w = mountWorkspace({ narrow, selected: ENG.id })
      const header = w.container.querySelector(narrow ? '.channel-screen-header' : '.channel-header') as HTMLElement
      const heading = within(header).getByRole('heading', { level: 2 })
      expect(heading.className).toBe(narrow ? 'ui-screen-header__title' : 'channel-header__name')
      expect(heading.querySelector('.channel-header__title-text')).toBeNull()
      expect(heading.firstElementChild?.className).toBe('channel-label')
      expect(heading.childNodes).toHaveLength(1)
    })
  }
})
