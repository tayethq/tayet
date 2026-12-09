// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaRef, Message, ResolvedMedia } from '../../src/acl'
import { Timeline } from '../../src/ui/components/Timeline'
import { applyLocale } from '../../src/ui/i18n'
import { MediaProvider } from '../../src/ui/MediaContext'

function voice(id: string, mimetype = 'audio/wav'): Message {
  return {
    id: id as Message['id'],
    channelId: 'channel' as Message['channelId'],
    author: 'author' as Message['author'],
    sentAt: 1000 as Message['sentAt'],
    mine: false,
    mentionsMe: false,
    reactions: [],
    body: { kind: 'file', media: id as MediaRef, name: 'voice.wav', size: 1, mimetype, voice: { durationMs: 64_000 } },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function setup({ messages = [voice('a')], pending = false } = {}) {
  const release = vi.fn()
  const media = { url: 'blob:voice', release }
  const download = deferred<ResolvedMedia>()
  const resolve = vi.fn(() => pending ? download.promise : Promise.resolve(media))
  const view = render(<MediaProvider resolve={resolve}><Timeline messages={messages} usersById={{}} /></MediaProvider>)
  const group = (index = 0) => within(view.getAllByRole('group', { name: /^(Mensagem de voz|Voice message), 1:04$/ })[index]!)
  const audio = (index = 0) => view.container.querySelectorAll('audio')[index]!
  const click = (name: string, index?: number) => fireEvent.click(group(index).getByRole('button', { name }))
  return { ...view, release, media, download, resolve, group, audio, click }
}

const flush = async () => act(async () => {})
const play = vi.fn<() => Promise<void>>()
const pause = vi.fn()

beforeEach(() => {
  play.mockReset().mockResolvedValue(undefined)
  pause.mockClear()
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) => type === 'audio/wav' ? 'maybe' : '')
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause)
  applyLocale('pt-BR')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  applyLocale('pt-BR')
})

describe('voice messages in the timeline', () => {
  it('seeks lazily, stays busy until playing, uses the content duration and resets at the end', async () => {
    const { group, audio, click, resolve } = setup()
    const range = group().getByRole<HTMLInputElement>('slider', { name: 'Posição do áudio' })
    expect(range.max).toBe('64')
    fireEvent.change(range, { target: { value: '12' } })
    expect(resolve).not.toHaveBeenCalled()
    expect(group().getByText('0:12 / 1:04')).toBeTruthy()
    click('Tocar')
    expect(group().getByRole('button', { name: 'Tocar' }).getAttribute('aria-busy')).toBe('true')
    expect(group().getByText('0:12 / 1:04')).toBeTruthy()
    await flush()
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(audio().currentTime).toBe(12)
    expect(group().getByRole('button', { name: 'Tocar' }).getAttribute('aria-busy')).toBe('true')
    fireEvent.playing(audio())
    expect(group().getByRole('button', { name: 'Pausar' }).hasAttribute('aria-busy')).toBe(false)
    Object.defineProperty(audio(), 'duration', { value: 100 })
    audio().currentTime = 80
    fireEvent.timeUpdate(audio())
    expect(range.value).toBe('64')
    expect(group().getByText('1:04 / 1:04')).toBeTruthy()
    expect(audio().parentElement?.querySelector<HTMLElement>('.voice-player__filled')?.style.width).toBe('100%')
    fireEvent.ended(audio())
    expect(audio().currentTime).toBe(0)
    expect(group().getByText('0:00 / 1:04')).toBeTruthy()
    expect(group().getByRole('button', { name: 'Tocar' })).toBeTruthy()
  })

  it.each([['pt-BR', 'Velocidade', '1,5×'], ['en', 'Speed', '1.5×']] as const)(
    'shares the speed cycle and rate in %s', async (locale, label, half) => {
      applyLocale(locale)
      const { group, audio, click } = setup({ messages: [voice('a'), voice('b')] })
      click(`${label}: 1×`)
      expect(group(1).getByRole('button', { name: `${label}: ${half}` })).toBeTruthy()
      expect(audio(0).playbackRate).toBe(1.5)
      expect(audio(1).playbackRate).toBe(1.5)
      click(`${label}: ${half}`, 1)
      click(`${label}: 2×`)
      expect(audio(1).playbackRate).toBe(1)
    },
  )

  it('pauses the other player and ignores its late completion', async () => {
    const { group, click, audio } = setup({ messages: [voice('a'), voice('b')] })
    const first = deferred<void>()
    play.mockReturnValueOnce(first.promise)
    click('Tocar')
    await flush()
    click('Tocar', 1)
    await flush()
    fireEvent.playing(audio(1))
    fireEvent.playing(audio(0))
    await act(async () => first.reject(new Error('stale play')))
    expect(pause).toHaveBeenCalled()
    expect(group(0).getByRole('button', { name: 'Tocar' })).toBeTruthy()
    expect(group(0).queryByRole('alert')).toBeNull()
    expect(group(1).getByRole('button', { name: 'Pausar' })).toBeTruthy()
    click('Tocar')
    fireEvent.playing(audio(0))
    expect(group(1).getByRole('button', { name: 'Tocar' })).toBeTruthy()
  })

  it.each(['download', 'play', 'error', 'timeout'])('handles %s failure and retries', async (failure) => {
    vi.useFakeTimers()
    const { group, click, audio, resolve, download, media } = setup({ pending: true })
    const latePlay = deferred<void>()
    if (failure === 'play') play.mockRejectedValueOnce(new Error('play refused'))
    if (failure === 'timeout') play.mockReturnValueOnce(latePlay.promise)
    click('Tocar')
    await act(async () => vi.advanceTimersByTime(20_000))
    expect(group().queryByRole('alert')).toBeNull()
    if (failure === 'download') await act(async () => download.reject(new Error('download refused')))
    else await act(async () => download.resolve(media))
    if (failure === 'error') fireEvent.error(audio())
    if (failure === 'timeout') {
      await act(async () => vi.advanceTimersByTime(9999))
      expect(group().queryByRole('alert')).toBeNull()
      await act(async () => vi.advanceTimersByTime(1))
      fireEvent.playing(audio())
    }
    expect(group().getByRole('alert').textContent).toBe('Não foi possível tocar o áudio.')
    resolve.mockResolvedValueOnce(media)
    const before = play.mock.calls.length
    click('Tentar de novo')
    expect(play).toHaveBeenCalledTimes(before + (failure === 'download' ? 0 : 1))
    await flush()
    expect(resolve).toHaveBeenCalledTimes(failure === 'download' ? 2 : 1)
    fireEvent.playing(audio())
    if (failure === 'timeout') await act(async () => latePlay.reject(new Error('expired play')))
    expect(group().getByRole('button', { name: 'Pausar' })).toBeTruthy()
  })

  it('stops and releases on unmount and ignores an outstanding play rejection', async () => {
    const pending = deferred<void>()
    play.mockReturnValueOnce(pending.promise)
    const { audio, click, unmount, release } = setup()
    click('Tocar')
    await flush()
    const element = audio()
    unmount()
    fireEvent.playing(element)
    await act(async () => pending.reject(new Error('stale')))
    expect(pause).toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('releases a late download without starting playback', async () => {
    const { click, unmount, download, media, release } = setup({ pending: true })
    click('Tocar')
    unmount()
    await act(async () => download.resolve(media))
    expect(play).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('keeps the file card for an unplayable format', () => {
    const { getByRole, resolve } = setup({ messages: [voice('a', 'audio/amr')] })
    expect(getByRole('link', { name: /voice\.wav/ })).toBeTruthy()
    expect(resolve).not.toHaveBeenCalled()
  })
})

it('resumes from the position of the element at pause, even without a timeupdate', async () => {
  const { audio, click } = setup()
  click('Tocar')
  await flush()
  fireEvent.playing(audio())
  audio().currentTime = 15
  click('Pausar')
  audio().currentTime = 0
  click('Tocar')
  expect(audio().currentTime).toBe(15)
})

it('probes a mime once and gives a sub-second voice a usable range', () => {
  const type = 'audio/x-short-test'
  const probe = vi.mocked(HTMLMediaElement.prototype.canPlayType).mockReturnValue('maybe')
  const message = voice('short', type)
  if (message.body.kind !== 'file') throw new Error('expected file')
  message.body.voice = { durationMs: 499 }
  const view = setup({ messages: [message, voice('another', type)] })
  expect((view.getAllByRole('slider')[0] as HTMLInputElement).max).toBe('1')
  expect(probe.mock.calls.filter(([mimetype]) => mimetype === type)).toHaveLength(1)
})
