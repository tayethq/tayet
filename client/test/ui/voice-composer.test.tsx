// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { VoicePlayer } from '../../src/ui/components/VoicePlayer'
import { MediaProvider } from '../../src/ui/MediaContext'
import type { MediaRef } from '../../src/acl'
import { RichComposer } from '../../src/ui/composer/RichComposer'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'

const track = Object.assign(new EventTarget(), { stop: vi.fn() })
const getUserMedia = vi.fn()
const decodeAudioData = vi.fn()
const close = vi.fn()
const createObjectURL = vi.fn()
const revokeObjectURL = vi.fn()

class Recorder extends EventTarget {
  static isTypeSupported = vi.fn()
  static latest: Recorder
  state = 'inactive'
  constructor(_stream: MediaStream, readonly options: MediaRecorderOptions) {
    super()
    Recorder.latest = this
  }
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['sample']) }))
    this.dispatchEvent(new Event('stop'))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  track.stop.mockReset()
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [track] })
  decodeAudioData.mockReset().mockResolvedValue({ duration: 2.3456 })
  close.mockReset().mockResolvedValue(undefined)
  createObjectURL.mockReset().mockReturnValue('blob:voice')
  revokeObjectURL.mockReset()
  Recorder.isTypeSupported.mockReset().mockImplementation((mime: string) => mime.startsWith('audio/webm'))
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('AudioContext', class { decodeAudioData = decodeAudioData; close = close })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('')
  vi.stubGlobal('Blob', class extends Blob { override arrayBuffer = async () => new ArrayBuffer(0) })
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(navigator, 'mediaDevices')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const button = (name: string) => screen.getByRole('button', { name })
const mic = 'Gravar mensagem de voz'
const stop = 'Parar gravação'
const mount = (props: Partial<Parameters<typeof RichComposer>[0]> = {}) =>
  render(<RichComposer onSend={() => {}} onSendAttachment={() => {}} {...props} />)
async function start() {
  await act(async () => { fireEvent.click(button(mic)) })
  act(() => { Recorder.latest.dispatchEvent(new Event('start')) })
}
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
const click = (name: string) => act(async () => { fireEvent.click(button(name)) })

it.each([
  ['', ['ogg', 'webm'], 'audio/ogg;codecs=opus', 'audio/ogg', 'ogg'],
  ['Apple Computer, Inc.', ['mp4', 'webm'], 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'm4a'],
  ['', ['mp4', 'webm'], 'audio/webm;codecs=opus', 'audio/webm', 'webm'],
  ['Apple Computer, Inc.', ['webm'], 'audio/webm;codecs=opus', 'audio/webm', 'webm'],
] as const)('records and sends in the negotiated format (%s, %j)', async (vendor, codecs, mimeType, mime, extension) => {
  vi.spyOn(navigator, 'vendor', 'get').mockReturnValue(vendor)
  Recorder.isTypeSupported.mockImplementation((type: string) => codecs.some((codec) => type.startsWith(`audio/${codec};`)))
  const onSendAttachment = vi.fn()
  let editor: Editor | null = null
  const { container } = mount({ onSendAttachment, onEditor: (value) => { editor = value } })
  act(() => { editor!.commands.setContent('rascunho') })
  await start()
  expect(Recorder.latest.options).toEqual({ mimeType })
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
  expect(document.activeElement).toBe(button(stop))
  expect(screen.queryByRole('textbox')).toBeNull()
  await advance(1000)
  expect(screen.getByRole('timer', { name: 'Gravando, 0:01' })).toBeTruthy()
  expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
  await click(stop)
  expect(track.stop).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
  expect(screen.getByText('0:00 / 0:02')).toBeTruthy()
  expect(document.activeElement).toBe(button('Enviar'))
  expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
  await click('Enviar')
  const [file, voice] = onSendAttachment.mock.calls[0]!
  expect(file).toBeInstanceOf(File)
  expect(file).toMatchObject({ type: mime, name: `Mensagem de voz.${extension}` })
  expect(voice).toEqual({ durationMs: 2346 })
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice')
  expect(screen.getByRole('textbox').textContent).toBe('rascunho')
  expect(document.activeElement).toBe(screen.getByRole('textbox'))
})

it.each(['permission', 'no device API', 'no recorder', 'no format', 'start failure'])('shows the microphone note for %s', async (failure) => {
  if (failure === 'permission') getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
  if (failure === 'no device API') Reflect.deleteProperty(navigator, 'mediaDevices')
  if (failure === 'no recorder') vi.stubGlobal('MediaRecorder', undefined)
  if (failure === 'no format') Recorder.isTypeSupported.mockReturnValue(false)
  if (failure === 'start failure') vi.spyOn(Recorder.prototype, 'start').mockImplementation(() => { throw new Error('start failed') })
  let editor: Editor | null = null
  const { container } = mount({ onEditor: (value) => { editor = value } })
  await click(mic)
  expect(screen.getByRole('alert').textContent).toContain('Não foi possível usar o microfone.')
  expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
  act(() => { editor!.commands.setContent('a') })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('uses the clock fallback, rejects short audio and stops automatically at five minutes', async () => {
  const { container } = mount()
  const note = () => container.querySelector('.composer-region > .composer-voice__note[role="status"]')
  decodeAudioData.mockRejectedValueOnce(new Error('decode')).mockResolvedValueOnce({ duration: 0.5 })
  await start()
  await advance(3000)
  await click(stop)
  expect(screen.getByText('0:00 / 0:03')).toBeTruthy()
  await click('Descartar')
  await start()
  await click(stop)
  expect(note()?.textContent).toBe('Gravação muito curta.')
  await start()
  await advance(300_000)
  expect(screen.getByText('0:00 / 0:02')).toBeTruthy()
  expect(note()?.textContent).toBe('Limite de 5 minutos atingido.')
  await click('Descartar')
  expect(note()).toBeNull()
})

it.each(['error', 'ended'])('stops and discards on %s', async (event) => {
  mount()
  await start()
  act(() => { (event === 'error' ? Recorder.latest : track).dispatchEvent(new Event(event)) })
  expect(screen.getByRole('alert').textContent).toBe('A gravação parou. Tente de novo.')
  expect(track.stop).toHaveBeenCalledTimes(1)
  expect(Recorder.latest.state).toBe('inactive')
  expect(createObjectURL).not.toHaveBeenCalled()
})

it('drops a late permission result on navigation and revokes a preview on unmount', async () => {
  let grant!: (stream: unknown) => void
  getUserMedia.mockReturnValueOnce(new Promise((resolve) => { grant = resolve }))
  const view = mount({ voiceScope: 'a' })
  await click(mic)
  view.rerender(<RichComposer onSend={() => {}} onSendAttachment={() => {}} voiceScope="b" />)
  await act(async () => grant({ getTracks: () => [track] }))
  expect(track.stop).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('timer')).toBeNull()
  await start()
  await click(stop)
  view.unmount()
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice')
})

it('shows the narrow mic only when empty, hides it in edit mode and honors disabled', () => {
  let editor: Editor | null = null
  const view = mount({ narrow: true, disabled: true, onEditor: (value) => { editor = value } })
  expect((button(mic) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull()
  act(() => { editor!.commands.setContent('a') })
  expect(button('Enviar')).toBeTruthy()
  expect(screen.queryByRole('button', { name: mic })).toBeNull()
  view.rerender(<RichComposer onSend={() => {}} onSendAttachment={() => {}} onSave={() => {}} />)
  expect(screen.queryByRole('button', { name: mic })).toBeNull()
})

it.each(['scope change', 'unmount'])('closes an in-progress decoder on %s and ignores its result', async (exit) => {
  let finish!: (result: { duration: number }) => void
  decodeAudioData.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const view = mount({ voiceScope: 'a' })
  await start()
  await click(stop)
  expect(track.stop).toHaveBeenCalledTimes(1)
  expect(decodeAudioData).toHaveBeenCalledTimes(1)
  if (exit === 'unmount') view.unmount()
  else view.rerender(<RichComposer onSend={() => {}} onSendAttachment={() => {}} voiceScope="b" />)
  expect(close).toHaveBeenCalledTimes(1)
  await act(async () => finish({ duration: 2 }))
  expect(createObjectURL).not.toHaveBeenCalled()
  expect(screen.queryByRole('timer')).toBeNull()
})

it('discards an active recording on a scope change and ignores late recorder events', async () => {
  const view = mount({ voiceScope: 'thread-a' })
  await start()
  const recorder = Recorder.latest
  view.rerender(<RichComposer onSend={() => {}} onSendAttachment={() => {}} voiceScope="thread-b" />)
  act(() => {
    recorder.dispatchEvent(new Event('start'))
    recorder.dispatchEvent(new Event('error'))
    recorder.dispatchEvent(new Event('stop'))
  })
  await advance(300_000)
  expect(recorder.state).toBe('inactive')
  expect(track.stop).toHaveBeenCalledTimes(1)
  expect(decodeAudioData).not.toHaveBeenCalled()
  expect(screen.queryByRole('timer')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('excludes the narrow bottom edit microphone and keeps preview sends icon-only in the thread', async () => {
  const { container, rerender } = mount({ narrow: true, variant: 'compact' })
  await start()
  await click(stop)
  expect(button('Enviar').textContent).toBe('')
  await click('Descartar')
  expect(document.activeElement).toBe(screen.getByRole('textbox'))
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice')
  rerender(<RichComposer narrow onSend={() => {}} onSendAttachment={() => {}} editTarget={{ key: 'edit', html: '<p>draft</p>' }} />)
  expect(container.querySelector('.composer-voice__mic')).toBeNull()
})

it('seeks using the decoded duration, shares playback with the timeline and resets at the end', async () => {
  const { container } = render(
    <MediaProvider resolve={async () => ({ url: 'blob:timeline', release: () => {} })}>
      <VoicePlayer mediaRef={'audio' as MediaRef} durationMs={3000} />
      <RichComposer onSend={() => {}} onSendAttachment={() => {}} />
    </MediaProvider>,
  )
  const player = within(screen.getByRole('group', { name: 'Mensagem de voz, 0:03' }))
  const [received] = container.querySelectorAll('audio')
  fireEvent.click(player.getByRole('button', { name: 'Velocidade: 1×' }))
  await act(async () => { fireEvent.click(player.getByRole('button', { name: 'Tocar' })) })
  fireEvent.playing(received!)
  expect(received!.playbackRate).toBe(1.5)
  await start()
  await click(stop)

  const preview = within(container.querySelector<HTMLElement>('.composer-voice__preview')!)
  const local = container.querySelectorAll('audio')[1]!
  Object.defineProperty(local, 'duration', { value: Infinity })
  const range = preview.getByRole<HTMLInputElement>('slider', { name: 'Posição do áudio' })
  expect(range.max).toBe('2.346')
  fireEvent.change(range, { target: { value: '1.5' } })
  expect(local.currentTime).toBe(1.5)
  expect(preview.getByText('0:01 / 0:02')).toBeTruthy()
  fireEvent.click(preview.getByRole('button', { name: 'Tocar' }))
  expect(local.playbackRate).toBe(1)
  expect(player.getByRole('button', { name: 'Tocar' })).toBeTruthy()
  await act(async () => { fireEvent.click(player.getByRole('button', { name: 'Tocar' })) })
  fireEvent.playing(received!)
  expect(preview.getByRole('button', { name: 'Tocar' })).toBeTruthy()
  fireEvent.click(preview.getByRole('button', { name: 'Tocar' }))
  fireEvent.ended(local)
  expect(local.currentTime).toBe(0)
  expect(range.valueAsNumber).toBe(0)
  expect(preview.getByText('0:00 / 0:02')).toBeTruthy()
  expect(preview.getByRole('button', { name: 'Tocar' })).toBeTruthy()
})
