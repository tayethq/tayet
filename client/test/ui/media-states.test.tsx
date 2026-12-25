// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import { Timeline } from '../../src/ui/components/Timeline'
import { MediaProvider } from '../../src/ui/MediaContext'
import type { MediaRef, MediaVariant, Message, MessageId, ResolvedMedia, User, UserId, ChannelId } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'
import { saveFile } from '../../src/ui/save-file'
import { fileMeta } from '../../src/ui/file-card'

vi.mock('../../src/ui/save-file', () => ({ saveFile: vi.fn() }))

// PLANO-RELEASE-PUBLICA §8.21 (dogfood 2.1; ADR-007 §3 debt): media waiting and media failure are
// DISTINCT on screen. useMedia exposes 'loading' | 'ready' | 'failed' + retry(); FileBody shows a
// neutral "downloading" line, then the link — or a failure line with "Retry"; ImageBody
// keeps the alt placeholder and offers the same retry. release() still runs on unmount (ADR-009).

const uid = (s: string): UserId => s as unknown as UserId
const mid = (s: string): MessageId => s as unknown as MessageId
const tms = (n: number) => n as unknown as Message['sentAt']
// Adversarial (as in render-scan): the ref value is protocol-shaped; it must never reach the DOM.
const REF = 'mxc://tayet.local/secretfile' as unknown as MediaRef

const alice: User = { id: uid('@alice:tayet.local'), displayName: 'Alice Anderson', kind: 'member' }
const usersById = { [alice.id]: alice }

function message(body: Message['body']): Message {
  return {
    id: mid('$m:tayet.local'),
    channelId: '!r:tayet.local' as unknown as ChannelId,
    author: alice.id,
    body,
    sentAt: tms(1),
    reactions: [],
    mine: false,
    mentionsMe: false,
  }
}
const fileMsg = message({ kind: 'file', media: REF, name: 'relatorio.pdf', size: 1024, mimetype: 'application/pdf' })
const imageMsg = message({ kind: 'image', media: REF, alt: 'diagrama' })

// A resolver whose every call is a deferred the test settles by hand.
function deferredResolver() {
  const calls: Array<{ resolve: (m: ResolvedMedia) => void; reject: (e: Error) => void }> = []
  const fn = vi.fn(
    (_ref: MediaRef, _variant?: MediaVariant) =>
      new Promise<ResolvedMedia>((resolve, reject) => calls.push({ resolve, reject })),
  )
  return { fn, calls }
}

function mount(resolve: (ref: MediaRef, variant?: MediaVariant) => Promise<ResolvedMedia>, msg: Message) {
  return render(
    <MediaProvider resolve={resolve}>
      <Timeline messages={[msg]} usersById={usersById} />
    </MediaProvider>,
  )
}

// No technical vocabulary on the new surfaces (copy neutrality, P1 + ADR-015 spirit).
const TECH = ['token', 'sessão', 'sessao', 'session', 'servidor', 'server', 'descriptograf', 'decrypt', 'chave', 'key']
function expectNeutral(container: HTMLElement): void {
  const text = (container.textContent ?? '').toLowerCase()
  for (const term of TECH) expect(text).not.toContain(term)
  expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
}

afterEach(() => {
  cleanup()
  vi.mocked(saveFile).mockClear()
})

// PLANO-MOBILE §0.14 V2 b (owner, 20/Nov/2026): the file is no longer fetched when it shows up. Nothing
// resolves on render; the click starts the download, which the product saves under the file's name when it
// lands, and the link is then ready: a second click saves at once, without fetching again.
describe('media states — file (download on click: idle/loading/ready/failed + retry)', () => {
  const link = (view: ReturnType<typeof mount>) =>
    view.getByRole('link', { name: fill(copy.timeline.fileDownload, { name: 'relatorio.pdf' }) })

  it('nothing resolves on render: the link is at rest, no waiting line', () => {
    const r = deferredResolver()
    const view = mount(r.fn, fileMsg)
    expect(r.fn).not.toHaveBeenCalled()
    expect(link(view).hasAttribute('download')).toBe(false)
    expect(view.queryByText(copy.timeline.downloading)).toBeNull()
    expectNeutral(view.container)
  })

  it('the click starts the download → waiting indicator, no link', () => {
    const r = deferredResolver()
    const view = mount(r.fn, fileMsg)
    fireEvent.click(link(view))
    expect(r.fn).toHaveBeenCalledTimes(1)
    expect(r.fn).toHaveBeenCalledWith(REF, undefined) // the full file, never the thumbnail
    expect(view.getByText(copy.timeline.downloading)).toBeTruthy()
    expect(view.container.textContent).toContain('relatorio.pdf')
    expect(view.queryByRole('link')).toBeNull()
    expect(view.queryByRole('button', { name: copy.timeline.retry })).toBeNull()
    expectNeutral(view.container)
  })

  it('rejection → failure line with retry; retry resolves → saved, and the link is ready', async () => {
    const r = deferredResolver()
    const view = mount(r.fn, fileMsg)
    fireEvent.click(link(view))
    await act(async () => r.calls[0]!.reject(new Error('media fetch failed')))

    expect(view.getByText(copy.timeline.downloadFailed)).toBeTruthy()
    expect(view.queryByText(copy.timeline.downloading)).toBeNull()
    expect(saveFile).not.toHaveBeenCalled()
    expectNeutral(view.container) // the rejection reason never reaches the screen

    fireEvent.click(view.getByRole('button', { name: copy.timeline.retry }))
    expect(r.fn).toHaveBeenCalledTimes(2)
    expect(view.getByText(copy.timeline.downloading)).toBeTruthy() // back to waiting while the retry is in flight

    const release = vi.fn()
    await act(async () => r.calls[1]!.resolve({ url: 'blob:tayet/file', release }))
    const ready = await waitFor(() => link(view))
    expect(ready.getAttribute('href')).toBe('blob:tayet/file')
    expect(ready.getAttribute('download')).toBe('relatorio.pdf')
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile).toHaveBeenCalledWith('blob:tayet/file', 'relatorio.pdf')
    expect(view.queryByText(copy.timeline.downloadFailed)).toBeNull()
    expectNeutral(view.container)
  })

  it('a second click saves through the ready link, without fetching again', async () => {
    const resolve = vi.fn(async () => ({ url: 'blob:tayet/file', release: () => {} }))
    const view = mount(resolve, fileMsg)
    fireEvent.click(link(view))
    await waitFor(() => expect(link(view).getAttribute('href')).toBe('blob:tayet/file'))
    // The ready link is the native download: the click is not taken over (no preventDefault).
    const second = new MouseEvent('click', { bubbles: true, cancelable: true })
    link(view).addEventListener('click', (e) => e.preventDefault(), { once: true }) // jsdom does not navigate
    link(view).dispatchEvent(second)
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(saveFile).toHaveBeenCalledTimes(1)
  })

  it('the focus on the link follows to the ready link', async () => {
    const r = deferredResolver()
    const view = mount(r.fn, fileMsg)
    link(view).focus()
    fireEvent.click(link(view))
    await act(async () => r.calls[0]!.resolve({ url: 'blob:tayet/file', release: () => {} }))
    await waitFor(() => expect(document.activeElement).toBe(link(view)))
  })

  it('release() of the object URL still runs on unmount (ADR-009)', async () => {
    const release = vi.fn()
    const view = mount(async () => ({ url: 'blob:tayet/file', release }), fileMsg)
    fireEvent.click(link(view))
    await waitFor(() => expect(link(view).getAttribute('href')).toBe('blob:tayet/file'))
    expect(release).not.toHaveBeenCalled()
    view.unmount()
    expect(release).toHaveBeenCalledTimes(1)
  })
})

// The file card (docs/PLANO-CARTAO.md §8.17; workspace.md §58.1 items 5 to 7, §58.8).
describe('media states — the file card', () => {
  const ORIGINAL = 'fatura\u202Efdp.exe'
  const SHOWN = 'faturafdp.exe'
  const OTHER = 'mxc://tayet.local/othersecret' as unknown as MediaRef
  const trick = message({ kind: 'file', media: REF, name: ORIGINAL, size: 84_000, mimetype: 'application/pdf' })
  type View = ReturnType<typeof mount>
  const link = (view: View) => view.getByRole('link', { name: fill(copy.timeline.fileDownload, { name: SHOWN }) })
  const retry = (view: View) => view.getByRole('button', { name: copy.timeline.retry })
  const done = (r: ReturnType<typeof deferredResolver>, i = 0) =>
    act(async () => r.calls[i]!.resolve({ url: 'blob:tayet/file', release: () => {} }))
  const fail = (r: ReturnType<typeof deferredResolver>, i = 0) => act(async () => r.calls[i]!.reject(new Error('no')))
  // The name on screen, its title and no direction character in anything a person reads or hears.
  function expectCleanName(view: View): void {
    expect(view.getByText(SHOWN).getAttribute('title')).toBe(SHOWN)
    expect(view.container.textContent).not.toContain('\u202E')
    for (const el of view.container.querySelectorAll('[aria-label], [title]')) {
      expect(`${el.getAttribute('aria-label')}${el.getAttribute('title')}`).not.toContain('\u202E')
    }
  }
  // Another field that takes the focus while the file downloads.
  function otherField(): HTMLInputElement {
    const input = document.createElement('input')
    document.body.append(input)
    return input
  }
  afterEach(() => document.querySelectorAll('body > input').forEach((el) => el.remove()))

  it('at rest and ready the whole card is the link, described by type and size; the original name is saved', async () => {
    const r = deferredResolver()
    const view = mount(r.fn, trick)
    const meta = fileMeta(ORIGINAL, 84_000)
    expect(meta).toMatch(/^EXE · 84/) // the extension, never the declared mimetype (TF1)
    const check = (): void => {
      const card = view.getByRole('link', { name: `Baixar ${SHOWN}`, description: meta.replace(/\s/g, ' ') })
      expect(card).toBe(link(view))
      expect(card.textContent).toBe(`${SHOWN}${meta}`)
      expect([...card.querySelectorAll('svg')].map((svg) => svg.getAttribute('aria-hidden'))).toEqual(['true', 'true'])
      expect(view.queryByRole('button', { name: copy.timeline.retry })).toBeNull()
      expectCleanName(view)
    }
    check()
    fireEvent.click(link(view))
    await done(r)
    check()
    expect(link(view).getAttribute('download')).toBe(ORIGINAL)
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('blob:tayet/file', ORIGINAL)
  })

  it('a long name with a PDF-looking start still shows EXE on the bottom line, and keeps its name (TF9)', () => {
    const long = `relatorio-anual.pdf${'-'.repeat(120)}..exe`
    const view = mount(
      deferredResolver().fn,
      message({ kind: 'file', media: REF, name: long, size: 84_000, mimetype: 'application/pdf' }),
    )
    const card = view.getByRole('link', { name: fill(copy.timeline.fileDownload, { name: long }), description: /^EXE · 84/ })
    expect(card.querySelector('.file-card__line')?.textContent).toMatch(/^EXE · 84/)
    expect(view.getByText(long).getAttribute('title')).toBe(long)
  })

  it('a long run of blanks before the extension still shows EXE on the bottom line, and keeps its name (TF9)', () => {
    const blanks = `${'\u00A0'.repeat(120)}.exe`
    const view = mount(
      deferredResolver().fn,
      message({ kind: 'file', media: REF, name: blanks, size: 84_000, mimetype: 'application/pdf' }),
    )
    const card = view.getByRole('link', { description: /^EXE · 84/ })
    expect(card.querySelector('.file-card__line')?.textContent).toMatch(/^EXE · 84/)
    expect(card.querySelector('[title]')?.getAttribute('title')).toBe(blanks)
  })

  it('a name made only of marks that draw nothing shows the fallback, and is saved as it came (TF2)', async () => {
    const blank = '\uFE0F\u034F'
    const r = deferredResolver()
    const view = mount(r.fn, message({ kind: 'file', media: REF, name: blank, size: 84_000, mimetype: 'application/pdf' }))
    const card = () => view.getByRole('link', { name: fill(copy.timeline.fileDownload, { name: copy.timeline.fileFallback }) })
    expect(view.getByText(copy.timeline.fileFallback).getAttribute('title')).toBe(copy.timeline.fileFallback)
    fireEvent.click(card())
    await done(r)
    expect(card().getAttribute('download')).toBe(blank)
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('blob:tayet/file', blank)
  })

  it('downloading is a status with a silent spinner; failed is an alert with a named icon button', async () => {
    const r = deferredResolver()
    const view = mount(r.fn, trick)
    fireEvent.click(link(view))
    const status = view.getByRole('status')
    expect(status.textContent).toBe(copy.timeline.downloading)
    expect(status.querySelector('.message__spinner')?.getAttribute('aria-hidden')).toBe('true')
    expect(view.queryByRole('link')).toBeNull()
    expect(view.queryByRole('alert')).toBeNull()
    expectCleanName(view)

    await fail(r)
    expect(view.getByRole('alert').textContent).toBe(copy.timeline.downloadFailed)
    expect(view.queryByRole('status')).toBeNull()
    expect(view.queryByRole('link')).toBeNull()
    expect(retry(view).textContent).toBe('')
    // Both attributes, each by itself: the title alone would still give the button its name.
    expect(retry(view).getAttribute('aria-label')).toBe(copy.timeline.retry)
    expect(retry(view).getAttribute('title')).toBe(copy.timeline.retry)
    expect(retry(view).getAttribute('type')).toBe('button')
    expect(retry(view).querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expectCleanName(view)
  })

  it('the focus comes back to the retry on a failure, and from the retry to the ready link', async () => {
    const r = deferredResolver()
    const view = mount(r.fn, trick)
    link(view).focus()
    fireEvent.click(link(view))
    expect(document.activeElement).toBe(document.body)
    await fail(r)
    expect(document.activeElement).toBe(retry(view))
    fireEvent.click(retry(view))
    await done(r, 1)
    expect(document.activeElement).toBe(link(view))
  })

  it.each([['success', done], ['failure', fail]] as const)(
    'the focus stays in another field that got it during the download, on %s (TF5)',
    async (_, settle) => {
      const r = deferredResolver()
      const view = mount(r.fn, trick)
      link(view).focus()
      fireEvent.click(link(view))
      const field = otherField()
      field.focus()
      await settle(r)
      expect(view.queryByRole('status')).toBeNull()
      expect(document.activeElement).toBe(field)
    },
  )

  it.each([['success', done], ['failure', fail]] as const)(
    'a click that came without the focus moves none, on %s',
    async (_, settle) => {
      const r = deferredResolver()
      const view = mount(r.fn, trick)
      fireEvent.click(link(view))
      await settle(r)
      expect(document.activeElement).toBe(document.body)
    },
  )

  it('another media in the same row starts at rest: no fetch and no save of its own', async () => {
    const r = deferredResolver()
    const view = mount(r.fn, trick)
    fireEvent.click(link(view))
    await done(r)
    expect(link(view).getAttribute('href')).toBe('blob:tayet/file')
    const next = message({ ...(trick.body as Extract<Message['body'], { kind: 'file' }>), media: OTHER })
    view.rerender(
      <MediaProvider resolve={r.fn}>
        <Timeline messages={[next]} usersById={usersById} />
      </MediaProvider>,
    )
    await act(async () => {})
    expect(link(view).hasAttribute('download')).toBe(false)
    expect(r.fn).toHaveBeenCalledTimes(1)
    expect(saveFile).toHaveBeenCalledTimes(1)
  })

  it('the own file keeps the card while sending and after a failed send, with the state line under it', () => {
    const onRetry = vi.fn()
    const own = (status: 'pending' | 'failed'): Message => ({ ...fileMsg, mine: true, status })
    const tree = (msg: Message) => (
      <MediaProvider resolve={deferredResolver().fn}>
        <Timeline messages={[msg]} usersById={usersById} onRetry={onRetry} />
      </MediaProvider>
    )
    const view = render(tree(own('pending')))
    const under = (text: string): void => {
      const card = view.getByRole('link', { name: fill(copy.timeline.fileDownload, { name: 'relatorio.pdf' }) })
      const line = view.getByText(text)
      expect(card.contains(line)).toBe(false)
      expect(card.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    under(copy.timeline.sending)
    view.rerender(tree(own('failed')))
    under(copy.timeline.failed)
    const again = view.getByRole('button', { name: copy.timeline.retry })
    expect(again.textContent).toBe(copy.timeline.retry)
    fireEvent.click(again)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe('media states — image', () => {
  it('pending keeps the alt placeholder; failure adds retry; retry resolves → <img>', async () => {
    const r = deferredResolver()
    const { container, getByRole, queryByRole } = mount(r.fn, imageMsg)
    expect(container.textContent).toContain('diagrama')
    expect(queryByRole('img')).toBeNull()
    expect(queryByRole('button', { name: copy.timeline.retry })).toBeNull()
    expect(r.fn).toHaveBeenCalledWith(REF, 'thumbnail')

    await act(async () => r.calls[0]!.reject(new Error('media unavailable')))
    expect(container.textContent).toContain('diagrama')
    expect(getByRole('button', { name: copy.timeline.retry }).textContent).toBe(copy.timeline.retry) // MO8: only the file has the icon
    expectNeutral(container)

    fireEvent.click(getByRole('button', { name: copy.timeline.retry }))
    expect(r.fn).toHaveBeenCalledTimes(2)
    await act(async () => r.calls[1]!.resolve({ url: 'blob:tayet/img', release: () => {} }))
    const img = (await waitFor(() => getByRole('img'))) as HTMLImageElement
    expect(img.getAttribute('src')).toBe('blob:tayet/img')
    expect(queryByRole('button', { name: copy.timeline.retry })).toBeNull()
  })
})

// §8.27 B: App hands MediaProvider a NEW resolver function on every render (inline arrow). The
// provider keeps its context value stable, so a re-render never re-resolves (no revoke, no
// placeholder flash, no re-download) — the image row keeps its size.
describe('media — a re-rendered provider does not re-resolve', () => {
  it('a new resolver identity on re-render keeps the ready image and calls resolve once', async () => {
    const release = vi.fn()
    const calls = vi.fn()
    const make = () => (ref: MediaRef, variant?: MediaVariant) => {
      calls(ref, variant)
      return Promise.resolve({ url: 'blob:ready', release })
    }
    const { findByRole, rerender, getByRole } = render(
      <MediaProvider resolve={make()}>
        <Timeline messages={[imageMsg]} usersById={usersById} />
      </MediaProvider>,
    )
    await findByRole('img', { name: 'diagrama' })
    rerender(
      <MediaProvider resolve={make()}>
        <Timeline messages={[imageMsg]} usersById={usersById} />
      </MediaProvider>,
    )
    await act(async () => {})
    expect(calls).toHaveBeenCalledTimes(1)
    expect(release).not.toHaveBeenCalled()
    expect((getByRole('img', { name: 'diagrama' }) as HTMLImageElement).src).toBe('blob:ready')
  })
})
