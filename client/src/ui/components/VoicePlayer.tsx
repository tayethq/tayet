import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MediaRef } from '@tayet/client'
import { useLazyMedia } from '../MediaContext'
import { Pause, Play, Retry } from '../icons'
import { getLocale, t } from '../i18n'
import { claimPlayback, releasePlayback, voiceTimestamp } from '../voice-playback'

const rates = [1, 1.5, 2] as const
let rateIndex = 0
const rateSubscribers = new Set<() => void>()

function subscribeToRate(subscriber: () => void) {
  rateSubscribers.add(subscriber)
  return () => { rateSubscribers.delete(subscriber) }
}

const getRate = () => rates[rateIndex]!

function nextRate() {
  rateIndex = (rateIndex + 1) % rates.length
  for (const notify of rateSubscribers) notify()
}

type Phase = 'paused' | 'starting' | 'playing' | 'failed'
type Attempt = { dispose?: () => void }

export function VoicePlayer({ mediaRef, durationMs }: { mediaRef: MediaRef; durationMs: number }) {
  const audio = useRef<HTMLAudioElement>(null)
  const attempt = useRef<Attempt | null>(null)
  const savedPosition = useRef(0)
  const [position, setPosition] = useState(0)
  const [phase, setPhase] = useState<Phase>('paused')
  const rate = useSyncExternalStore(subscribeToRate, getRate, getRate)
  const duration = durationMs / 1000
  const durationText = voiceTimestamp(duration)
  const speedText = `${rate.toLocaleString(getLocale())}×`

  function stop(element: HTMLAudioElement) {
    const current = attempt.current
    attempt.current = null
    current?.dispose?.()
    releasePlayback(pause)
    if (current?.dispose) element.pause()
  }

  function pause() {
    const element = audio.current!
    if (attempt.current?.dispose) updatePosition(element.currentTime)
    stop(element)
    setPhase('paused')
  }

  // Keep the ownership callback stable for the life of this audio element.
  const controller = useRef({ stop, pause }).current

  useLayoutEffect(() => {
    const element = audio.current!
    return () => controller.stop(element)
  }, [controller])

  useLayoutEffect(() => {
    audio.current!.playbackRate = rate
  }, [rate])

  function updatePosition(seconds: number) {
    const bounded = Math.max(0, Math.min(duration, seconds))
    savedPosition.current = bounded
    setPosition(bounded)
  }

  function playReady(url: string) {
    const current = attempt.current
    const element = audio.current
    if (!current || !element || current.dispose) return

    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    const fail = () => {
      if (attempt.current !== current) return
      controller.stop(element)
      setPhase('failed')
    }
    const deadline = setTimeout(fail, 10_000)
    current.dispose = () => {
      clearTimeout(deadline)
      listeners.abort()
    }

    // Both the event and the promise attest to playback. The promise belongs to
    // this play() call even when a previous call's media events are still queued.
    let playing = false
    let accepted = false
    function confirmStart() {
      if (!accepted || !playing || attempt.current !== current) return
      clearTimeout(deadline)
      setPhase('playing')
    }
    element.addEventListener('playing', () => {
      playing = true
      confirmStart()
    }, options)
    element.addEventListener('error', fail, options)
    element.addEventListener('timeupdate', () => updatePosition(element.currentTime), options)
    element.addEventListener('ended', () => {
      controller.pause()
      element.currentTime = 0
      updatePosition(0)
    }, options)

    try {
      // Assigning the source again after a media error lets the element retry
      // decoding the same resolved URL.
      if (element.getAttribute('src') !== url || element.error) element.src = url
      element.currentTime = savedPosition.current
      element.playbackRate = getRate()
      void element.play().then(() => {
        accepted = true
        confirmStart()
      }, fail)
    } catch {
      fail()
    }
  }

  const media = useLazyMedia(mediaRef, playReady)
  const downloadFailed = media.status === 'failed'
  useEffect(() => {
    if (downloadFailed && attempt.current) controller.stop(audio.current!)
  }, [controller, downloadFailed])

  function start() {
    claimPlayback(controller.pause)
    attempt.current = {}
    setPhase('starting')
    if (media.url) playReady(media.url)
    else media.start()
  }

  const busy = phase === 'starting' && !downloadFailed
  const playing = phase === 'playing'
  const failed = phase === 'failed' || downloadFailed
  const progress = duration > 0 ? position / duration * 100 : 0

  return (
    <div className="voice-player" role="group" aria-label={t('timeline.voiceGroup', { duration: durationText })}>
      <audio ref={audio} hidden preload="none" />
      {failed ? (
        <>
          <button type="button" className="voice-player__retry" onClick={start} aria-label={t('timeline.retry')}>
            <span className="voice-player__retry-disc"><Retry /></span>
          </button>
          <span className="voice-player__failure" role="alert">{t('timeline.voiceFailed')}</span>
        </>
      ) : (
        <>
          <button
            type="button"
            className="voice-player__play"
            aria-label={t(playing ? 'timeline.voicePause' : 'timeline.voicePlay')}
            aria-busy={busy || undefined}
            onClick={playing ? controller.pause : busy ? undefined : start}
          >
            <span className="voice-player__disc">
              {busy ? <span className="message__spinner" aria-hidden="true" /> : playing ? <Pause /> : <Play />}
            </span>
          </button>
          <div className="voice-player__track">
            <div className="voice-player__bar" aria-hidden="true">
              <div className="voice-player__filled" style={{ width: `${progress}%` }} />
              <div className="voice-player__thumb" style={{ left: `${progress}%` }} />
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(1, Math.floor(duration))}
              step={1}
              value={Math.floor(position)}
              aria-label={t('timeline.voicePosition')}
              onChange={(event) => {
                const seconds = event.currentTarget.valueAsNumber
                updatePosition(seconds)
                if (audio.current?.hasAttribute('src')) audio.current.currentTime = savedPosition.current
              }}
            />
          </div>
          <span className="voice-player__time">{voiceTimestamp(position)} / {durationText}</span>
          <button type="button" className="voice-player__speed" aria-label={t('timeline.voiceSpeed', { v: speedText })} onClick={nextRate}>
            <span className="voice-player__chip">{speedText}</span>
          </button>
        </>
      )}
    </div>
  )
}
