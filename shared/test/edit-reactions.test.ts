import { MatrixEvent } from 'matrix-js-sdk'
import { describe, expect, it, vi } from 'vitest'
import { editToMessage, type Ctx } from '../src/internal'

const originalId = '$original:tayet.local'
const stableId = 'stable-target'
const original = new MatrixEvent({
  event_id: originalId,
  type: 'm.room.message',
  content: { msgtype: 'm.text', body: 'original' },
  origin_server_ts: 1000,
})
const edit = new MatrixEvent({
  event_id: '$edit:tayet.local',
  type: 'm.room.message',
  content: {
    'm.new_content': { msgtype: 'm.text', body: 'edited' },
    'm.relates_to': { rel_type: 'm.replace', event_id: originalId },
  },
  origin_server_ts: 2000,
})
const ctx: Ctx = { mode: 'strict', telemetry: { untranslated: () => {} }, isDm: () => false }
const reactions = [{ emoji: '👍', count: 2, mine: true }, { emoji: '🎉', count: 1, mine: false }]

describe('editToMessage reactions', () => {
  it('reads reactions using the original event ID', () => {
    const reactionsFor = vi.fn((id: string) => id === originalId ? reactions : [])

    expect(editToMessage(edit, stableId, { ...ctx, reactionsFor }, original).reactions).toEqual(reactions)
    expect(reactionsFor).toHaveBeenCalledExactlyOnceWith(originalId)
  })

  it('returns an empty list when the context has no lookup', () => {
    expect(editToMessage(edit, stableId, ctx, original).reactions).toEqual([])
  })

  it('returns an empty list without a lookup when the original is unavailable', () => {
    const reactionsFor = vi.fn(() => reactions)

    expect(editToMessage(edit, stableId, { ...ctx, reactionsFor }).reactions).toEqual([])
    expect(reactionsFor).not.toHaveBeenCalled()
  })
})
