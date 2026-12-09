import { useLayoutEffect, useRef, useState } from 'react'

const LIMIT_MS = 300_000
const ogg = { mime: 'audio/ogg', codec: 'opus', extension: 'ogg' }
const mp4 = { mime: 'audio/mp4', codec: 'mp4a.40.2', extension: 'm4a' }
const webm = { mime: 'audio/webm', codec: 'opus', extension: 'webm' }

function recordingFormat() {
  const candidates = navigator.vendor === 'Apple Computer, Inc.' ? [ogg, mp4, webm] : [ogg, webm]
  for (const format of candidates) {
    const mimeType = `${format.mime};codecs=${format.codec}`
    if (MediaRecorder.isTypeSupported(mimeType)) return { ...format, mimeType }
  }
  return undefined
}

export type VoiceNote = 'voiceMicError' | 'voiceInterrupted' | 'voiceShort' | 'voiceLimit'
type Preview = { kind: 'preview'; blob: Blob; url: string; extension: string; durationMs: number }
type State =
  | { kind: 'idle' | 'requesting' }
  | { kind: 'recording' | 'finishing'; elapsed: number }
  | Preview

type Recording = {
  events: AbortController
  stream?: MediaStream
  recorder?: MediaRecorder
  ticker?: ReturnType<typeof setInterval>
  deadline?: ReturnType<typeof setTimeout>
  startedAt?: number
  stoppedMs?: number
  context?: AudioContext
  url?: string
}

function stopTracks(recording: Recording) {
  for (const track of recording.stream?.getTracks() ?? []) track.stop()
  recording.stream = undefined
}

function stopClock(recording: Recording) {
  clearInterval(recording.ticker)
  clearTimeout(recording.deadline)
}

function closeDecoder(recording: Recording) {
  const context = recording.context
  recording.context = undefined
  if (context) void context.close().catch(() => {})
}

function dispose(recording: Recording) {
  recording.events.abort()
  stopClock(recording)
  if (recording.recorder && recording.recorder.state !== 'inactive') {
    try { recording.recorder.stop() } catch { /* The source may have just ended. */ }
  }
  stopTracks(recording)
  closeDecoder(recording)
  if (recording.url) URL.revokeObjectURL(recording.url)
}

export function useVoiceRecorder(scope: string | undefined, enabled: boolean) {
  const active = useRef<Recording | undefined>(undefined)
  const [state, setState] = useState<State>({ kind: 'idle' })
  const [note, setNote] = useState<VoiceNote>()

  function discard(outcome?: VoiceNote) {
    if (active.current) dispose(active.current)
    active.current = undefined
    setState({ kind: 'idle' })
    setNote(outcome)
  }

  useLayoutEffect(() => {
    setState({ kind: 'idle' })
    setNote(undefined)
    return () => {
      if (active.current) dispose(active.current)
      active.current = undefined
    }
  }, [scope, enabled])

  function stop(recording = active.current, atLimit = false) {
    if (!recording?.recorder || recording.startedAt === undefined || recording.stoppedMs !== undefined) return
    recording.stoppedMs = performance.now() - recording.startedAt
    stopClock(recording)
    setState({ kind: 'finishing', elapsed: Math.min(LIMIT_MS, Math.floor(recording.stoppedMs)) })
    if (atLimit) setNote('voiceLimit')
    try {
      recording.recorder.stop()
      stopTracks(recording)
    } catch {
      discard('voiceInterrupted')
    }
  }

  async function start() {
    if (active.current || !enabled) return
    setNote(undefined)
    const recording: Recording = { events: new AbortController() }
    active.current = recording
    const options = { signal: recording.events.signal }
    setState({ kind: 'requesting' })
    try {
      const format = typeof MediaRecorder === 'function' ? recordingFormat() : undefined
      if (!format || !navigator.mediaDevices?.getUserMedia) {
        discard('voiceMicError')
        return
      }

      recording.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (options.signal.aborted) {
        stopTracks(recording)
        return
      }

      const recorder = new MediaRecorder(recording.stream, { mimeType: format.mimeType })
      recording.recorder = recorder
      const chunks: Blob[] = []
      const interrupted = () => discard('voiceInterrupted')
      recorder.addEventListener('start', () => {
        const startedAt = performance.now()
        recording.startedAt = startedAt
        setState({ kind: 'recording', elapsed: 0 })
        recording.ticker = setInterval(() => {
          setState({ kind: 'recording', elapsed: Math.min(LIMIT_MS, performance.now() - startedAt) })
        }, 100)
        recording.deadline = setTimeout(() => stop(recording, true), LIMIT_MS)
      }, options)
      recorder.addEventListener('dataavailable', ({ data }) => chunks.push(data), options)
      recorder.addEventListener('error', interrupted, options)
      for (const track of recording.stream.getTracks()) {
        track.addEventListener('ended', () => {
          if (recording.stoppedMs === undefined) interrupted()
        }, options)
      }

      recorder.addEventListener('stop', async () => {
        const elapsed = recording.stoppedMs
        if (elapsed === undefined) {
          interrupted()
          return
        }
        recording.recorder = undefined
        const blob = new Blob(chunks, { type: format.mime })
        let durationMs = Math.round(elapsed)
        try {
          recording.context = new AudioContext()
          const bytes = await blob.arrayBuffer()
          if (options.signal.aborted) return
          const decoded = await recording.context.decodeAudioData(bytes)
          if (Number.isFinite(decoded.duration)) durationMs = Math.round(decoded.duration * 1000)
        } catch {
          // Use elapsed recording time when this browser cannot decode its own container.
        } finally {
          closeDecoder(recording)
        }
        if (options.signal.aborted) return
        if (durationMs < 1000) {
          discard('voiceShort')
          return
        }
        recording.url = URL.createObjectURL(blob)
        setState({ kind: 'preview', blob, url: recording.url, extension: format.extension, durationMs })
      }, options)
      recorder.start()
    } catch {
      if (!options.signal.aborted) discard('voiceMicError')
    }
  }

  return { state, note, clearNote: () => setNote(undefined), start, stop: () => stop(), discard }
}
