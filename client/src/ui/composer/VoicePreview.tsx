import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Pause, Play } from '../icons'
import { t } from '../i18n'
import { claimPlayback, releasePlayback, voiceTimestamp } from '../voice-playback'

export function VoicePreview({ url, durationMs }: { url: string; durationMs: number }) {
  const audio = useRef<HTMLAudioElement>(null)
  const attempt = useRef<object | undefined>(undefined)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const duration = durationMs / 1000
  const updatePosition = (seconds: number) => setPosition(Math.max(0, Math.min(duration, seconds)))
  const progress = position / duration * 100

  const pause = useCallback(() => {
    attempt.current = undefined
    releasePlayback(pause)
    audio.current?.pause()
    setPlaying(false)
  }, [])

  useLayoutEffect(() => {
    const element = audio.current!
    return () => {
      releasePlayback(pause)
      attempt.current = undefined
      element.pause()
    }
  }, [pause])

  async function play() {
    const element = audio.current!
    claimPlayback(pause)
    const current = {}
    attempt.current = current
    element.playbackRate = 1
    setPlaying(true)
    try {
      await element.play()
    } catch {
      if (attempt.current === current) pause()
    }
  }

  const label = t(playing ? 'timeline.voicePause' : 'timeline.voicePlay')
  return (
    <>
      <audio
        ref={audio}
        src={url}
        hidden
        onError={pause}
        onTimeUpdate={(event) => updatePosition(event.currentTarget.currentTime)}
        onEnded={(event) => {
          pause()
          event.currentTarget.currentTime = 0
          setPosition(0)
        }}
      />
      <button type="button" className="voice-player__play" aria-label={label} title={label} onClick={playing ? pause : play}>
        <span className="voice-player__disc">{playing ? <Pause size={14} /> : <Play size={14} />}</span>
      </button>
      <div className="composer-voice__progress">
        <div className="voice-player__track">
          <div className="voice-player__bar" aria-hidden="true">
            <div className="voice-player__filled" style={{ width: `${progress}%` }} />
            <div className="voice-player__thumb" style={{ left: `${progress}%` }} />
          </div>
          <input
            type="range"
            min={0}
            max={duration}
            step="any"
            value={position}
            aria-label={t('timeline.voicePosition')}
            onChange={(event) => {
              const seconds = event.currentTarget.valueAsNumber
              audio.current!.currentTime = seconds
              updatePosition(seconds)
            }}
          />
        </div>
        <span className="voice-player__time">{voiceTimestamp(position)} / {voiceTimestamp(duration)}</span>
      </div>
    </>
  )
}
