import { useLayoutEffect, useRef } from 'react'
import type { OutgoingBody } from '@tayet/client'
import { Microphone, PaperPlane, Stop, Trash } from '../icons'
import { Button } from '../primitives'
import { t } from '../i18n'
import { voiceTimestamp } from '../voice-playback'
import { VoicePreview } from './VoicePreview'
import type { useVoiceRecorder, VoiceNote } from './useVoiceRecorder'

export type SendAttachment = (file: File, voice?: Extract<OutgoingBody, { kind: 'attachment' }>['voice']) => void

export function VoiceMic({ narrow, disabled, start }: { narrow: boolean; disabled: boolean; start: () => void }) {
  const label = t('composer.voiceRecord')
  return narrow ? (
    <Button className="composer__send composer-voice__mic" aria-label={label} title={label} disabled={disabled} onClick={start}>
      <Microphone size={20} />
    </Button>
  ) : (
    <button type="button" className="composer-voice__mic composer-voice__quiet" aria-label={label} title={label} disabled={disabled} onClick={start}>
      <Microphone />
    </button>
  )
}

export function VoiceBar({ recorder, narrow, compact, onDiscard, onSend }: {
  recorder: ReturnType<typeof useVoiceRecorder>
  narrow: boolean
  compact: boolean
  onDiscard: () => void
  onSend: SendAttachment
}) {
  const { state, stop } = recorder
  const primary = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (state.kind === 'recording') primary.current?.focus()
  }, [state.kind])

  if (!('elapsed' in state) && state.kind !== 'preview') return null
  const discard = t('composer.voiceDiscard')
  const stopLabel = t('composer.voiceStop')
  const send = t('composer.send')
  return (
    <div className={state.kind === 'preview' ? 'composer-voice__bar composer-voice__preview' : 'composer-voice__bar composer-voice__recording'}>
      <button type="button" className="composer-voice__discard composer-voice__quiet" aria-label={discard} title={discard} onClick={onDiscard}>
        <Trash size={narrow ? 20 : 16} />
      </button>
      {state.kind === 'preview' ? (
        <>
          <VoicePreview url={state.url} durationMs={state.durationMs} />
          <Button
            autoFocus
            className="composer__send composer-voice__send"
            aria-label={send}
            title={send}
            onClick={() => onSend(new File([state.blob], `${t('composer.voiceFile')}.${state.extension}`, { type: state.blob.type }),
              { durationMs: state.durationMs })}
          >
            {!narrow && !compact && send}
            <PaperPlane size={narrow ? 18 : 16} />
          </Button>
        </>
      ) : (
        <>
          <span className="composer-voice__dot" aria-hidden="true" />
          <span className="composer-voice__timer" role="timer" aria-label={t('composer.voiceTimer', { time: voiceTimestamp(state.elapsed / 1000) })}>
            {voiceTimestamp(state.elapsed / 1000)}
          </span>
          <span className="composer-voice__limit">{t('composer.voiceMaximum')}</span>
          <button type="button" ref={primary} className="composer-voice__stop" aria-label={stopLabel} title={stopLabel} onClick={stop} disabled={state.kind === 'finishing'}>
            <Stop />
          </button>
        </>
      )}
    </div>
  )
}

export function VoiceStatus({ note }: { note: VoiceNote | undefined }) {
  if (!note) return null
  const error = note === 'voiceMicError' || note === 'voiceInterrupted'
  return <div className="composer-voice__note" role={error ? 'alert' : 'status'}>{t(`composer.${note}`)}</div>
}
