import { describe, expect, it, vi } from 'vitest'
import { eventToMessage, type Ctx } from '../src/internal'
import type { MediaRef } from '../src'

const ref = 'opaque-media' as MediaRef
const url = 'mxc://tayet.local/voice'
const mark = 'org.matrix.msc3245.voice'
const audio = 'org.matrix.msc1767.audio'
const mediaRefFor = vi.fn(() => ref)
const ctx: Ctx = { mode: 'strict', telemetry: { untranslated: () => {} }, isDm: () => false, mediaRefFor }

function translate(over: Record<string, unknown>, type = 'm.room.message') {
  const content = { msgtype: 'm.audio', body: 'voice.wav', url, ...over }
  const event = {
    getType: () => type,
    isRedacted: () => false,
    isDecryptionFailure: () => false,
    getContent: () => content,
    getOriginalContent: () => content,
    getId: () => '$voice:tayet.local',
    getTxnId: () => undefined,
    getSender: () => '@other:tayet.local',
    getRoomId: () => '!room:tayet.local',
    getTs: () => 1000,
    replacingEventDate: () => undefined,
    getServerAggregatedRelation: () => undefined,
    status: null,
  } as unknown as Parameters<typeof eventToMessage>[0]
  return eventToMessage(event, ctx)?.body
}

describe('inbound voice metadata', () => {
  it('prefers info.duration and rounds to milliseconds', () => {
    expect(translate({ [mark]: {}, info: { duration: 3123.6 }, [audio]: { duration: 4000 } }))
      .toMatchObject({ kind: 'file', voice: { durationMs: 3124 } })
  })

  it('accepts a duration of exactly 24 hours', () => {
    expect(translate({ [mark]: {}, info: { duration: 86_400_000 }, [audio]: { duration: 4000 } }))
      .toMatchObject({ kind: 'file', voice: { durationMs: 86_400_000 } })
  })

  it.each([undefined, 0, -1, NaN, Infinity, '3000', 86_400_001, 1e300])('uses the audio block if info.duration is %s', (duration) => {
    expect(translate({ [mark]: {}, info: { duration }, [audio]: { duration: 2123.4 } }))
      .toMatchObject({ kind: 'file', voice: { durationMs: 2123 } })
    const withoutDuration = translate({ [mark]: {}, info: { duration }, [audio]: { duration } })
    expect(withoutDuration).toMatchObject({ kind: 'file' })
    expect(withoutDuration).not.toHaveProperty('voice')
  })

  it.each([undefined, null, [], true, 'voice'])('omits the field for a missing or malformed mark (%j)', (value) => {
    const body = translate({ [mark]: value, info: { duration: 3000 }, 'org.matrix.msc2516.voice': {} })
    expect(body).toMatchObject({ kind: 'file' })
    expect(body).not.toHaveProperty('voice')
  })

  it.each(['m.file', 'm.video'])('keeps %s an ordinary file despite the mark', (msgtype) => {
    const body = translate({ msgtype, [mark]: {}, info: { duration: 3000 } })
    expect(body).toMatchObject({ kind: 'file' })
    expect(body).not.toHaveProperty('voice')
  })

  it('does not read the proposed voice event type', () => {
    expect(translate({ [mark]: {}, info: { duration: 3000 } }, 'org.matrix.msc3245.voice.v2')).toBeUndefined()
  })

  it('keeps the encrypted envelope behind the opaque reference', () => {
    const file = { url, v: 'v2', key: {}, iv: 'iv', hashes: {} }
    expect(translate({ url: undefined, file, [mark]: {}, info: { duration: 3000, mimetype: 'audio/wav' } }))
      .toEqual({ kind: 'file', name: 'voice.wav', media: ref, size: 0, mimetype: 'audio/wav', voice: { durationMs: 3000 } })
    expect(mediaRefFor).toHaveBeenLastCalledWith(url, file, 'audio/wav')
  })
})
