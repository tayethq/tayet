import { describe, it, expect } from 'vitest'
import { mentionsUser, eventToMessage, editToMessage, type Ctx } from '../src/internal'
import type { AclTelemetry } from '../src'
import { MatrixEvent } from 'matrix-js-sdk'

// ADR-037 addendum (M1 inbound): menção = INTENÇÃO declarada em `m.mentions.user_ids` (espelho inbound
// do M2 outbound), NÃO o highlight amplo da push-rule (que casava display name como substring — "oi
// bob" destacava). Message.mentionsMe é o booleano derivado para o domínio (P1).

const ME = '@me:tayet.local'
const OTHER = '@other:tayet.local'

function fakeContent(content: Record<string, unknown>): MatrixEvent {
  return fakeEvent({ content })
}

describe('mentionsUser (intentional m.mentions, ADR-037 addendum M1)', () => {
  it('m.mentions.user_ids includes me → true', () => {
    expect(mentionsUser(fakeContent({ 'm.mentions': { user_ids: [ME] } }), ME)).toBe(true)
  })

  it('m.mentions.user_ids only another id → false', () => {
    expect(mentionsUser(fakeContent({ 'm.mentions': { user_ids: [OTHER] } }), ME)).toBe(false)
  })

  it('body "oi bob" without m.mentions → false (a display-name substring never highlights)', () => {
    expect(mentionsUser(fakeContent({ body: 'oi bob' }), ME)).toBe(false)
  })

  it('no m.mentions at all → false', () => {
    expect(mentionsUser(fakeContent({}), ME)).toBe(false)
  })

  it('myUserId null (room-agnostic ctx) → false even with an m.mentions', () => {
    expect(mentionsUser(fakeContent({ 'm.mentions': { user_ids: [ME] } }), null)).toBe(false)
  })

  it('reads the original mentions on a decrypted message with an applied edit', () => {
    expect(mentionsUser(fakeEditedEvent({}), ME)).toBe(true)
    expect(mentionsUser(fakeEditedEvent({ 'm.mentions': {} }), ME)).toBe(false)
  })
})

// Wiring: eventToMessage derives Message.mentionsMe from the event's own m.mentions (not a ctx hook).
const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ROOM_ID = '!room:tayet.local'
const baseCtx: Ctx = { mode: 'strict', telemetry: noopTelemetry, isDm: () => false, myUserId: ME }

type SdkEvent = Parameters<typeof eventToMessage>[0]

function fakeEvent(over: {
  sender?: string
  txnId?: string
  id?: string
  status?: string
  content?: Record<string, unknown>
}): SdkEvent {
  const content = { msgtype: 'm.text', body: 'hi', ...over.content }
  return {
    getType: () => 'm.room.message',
    isRedacted: () => false,
    isDecryptionFailure: () => false,
    getContent: () => content,
    getOriginalContent: () => content,
    getId: () => over.id ?? '$evt:tayet.local',
    getTxnId: () => over.txnId,
    getSender: () => over.sender ?? OTHER,
    getRoomId: () => ROOM_ID,
    getTs: () => 1000,
    replacingEventDate: () => undefined,
    getServerAggregatedRelation: () => undefined,
    status: over.status ?? null,
  } as unknown as SdkEvent
}

function fakeEditedEvent(
  replacement: Record<string, unknown>,
  original: Record<string, unknown> = {},
  editEnvelope: Record<string, unknown> = {},
): SdkEvent {
  const event = new MatrixEvent({
    event_id: '$original', room_id: ROOM_ID, sender: OTHER, type: 'm.room.message', origin_server_ts: 1000,
    content: { msgtype: 'm.text', body: 'hi @me', 'm.mentions': { user_ids: [ME] }, ...original },
  })
  event.makeReplaced(new MatrixEvent({
    event_id: '$edit', room_id: ROOM_ID, sender: OTHER, type: 'm.room.message', origin_server_ts: 2000,
    content: {
      'm.relates_to': { rel_type: 'm.replace', event_id: '$original' },
      'm.new_content': { msgtype: 'm.text', body: 'revised', ...replacement },
      ...editEnvelope,
    },
  }))
  return event
}

describe('eventToMessage wires mentionsMe from m.mentions (ADR-037 addendum M1)', () => {
  it('event carries m.mentions with my id → mentionsMe true', () => {
    const msg = eventToMessage(fakeEvent({ content: { 'm.mentions': { user_ids: [ME] } } }), baseCtx)
    expect(msg?.mentionsMe).toBe(true)
  })

  it('event with no m.mentions → mentionsMe false', () => {
    const msg = eventToMessage(fakeEvent({ content: { body: 'oi bob' } }), baseCtx)
    expect(msg?.mentionsMe).toBe(false)
  })

  it('an own send never self-highlights (own echo carries no self-mention → false)', () => {
    const msg = eventToMessage(
      fakeEvent({ sender: ME, txnId: 'txn-echo', id: `~${ROOM_ID}:txn-echo`, status: 'sending' }),
      baseCtx,
    )
    expect(msg?.mine).toBe(true)
    expect(msg?.mentionsMe).toBe(false)
  })

  it('an applied edit with no m.mentions keeps the person highlight and omits the mention list', () => {
    const msg = eventToMessage(fakeEditedEvent({}), baseCtx)
    expect(msg).toMatchObject({
      body: { kind: 'text', text: 'revised' }, editedAt: 2000, mentionsMe: true,
    })
    expect(msg).not.toHaveProperty('mentions')
  })

  it('an applied edit with an empty envelope mention set keeps the original highlight', () => {
    const msg = eventToMessage(fakeEditedEvent({}, {}, { 'm.mentions': {} }), baseCtx)
    expect(msg).toMatchObject({ body: { kind: 'text', text: 'revised' }, mentionsMe: true })
    expect(msg).not.toHaveProperty('mentions')
  })

  it('an applied edit with no m.mentions keeps the original group mention', () => {
    const original = {
      body: 'hi @backend',
      'io.tayet.mention_groups': [{ id: '01234567-abcd-4321-8abc-000000000001', handle: 'backend' }],
    }
    const msg = eventToMessage(fakeEditedEvent({ body: 'hi @backend revised' }, original), baseCtx)
    expect(msg).toMatchObject({ editedAt: 2000, mentionsMe: true })
    expect(msg).not.toHaveProperty('mentions')
  })

  it('an applied edit with its own m.mentions replaces the original set', () => {
    const msg = eventToMessage(fakeEditedEvent({ 'm.mentions': { user_ids: [OTHER] } }), baseCtx)
    expect(msg).toMatchObject({ editedAt: 2000, mentionsMe: false, mentions: [OTHER] })
  })
})

function fakeEditEvent(newMentions: Record<string, unknown>, topLevelMentions: Record<string, unknown>): SdkEvent {
  const content: Record<string, unknown> = {
    'm.new_content': { msgtype: 'm.text', body: 'oi @bob', ...newMentions },
    ...topLevelMentions,
  }
  return {
    getContent: () => content,
    getSender: () => OTHER,
    getRoomId: () => ROOM_ID,
    getTs: () => 1000,
  } as unknown as SdkEvent
}

describe('editToMessage wires mentionsMe from m.new_content (ADR-037 addendum M1)', () => {
  it('m.new_content mentions me while the top-level is empty → mentionsMe true (reads new_content)', () => {
    const msg = editToMessage(
      fakeEditEvent({ 'm.mentions': { user_ids: [ME] } }, { 'm.mentions': { user_ids: [] } }),
      'stable-target',
      baseCtx,
    )
    expect(msg.mentionsMe).toBe(true)
  })

  it('m.new_content mentions only another id → mentionsMe false', () => {
    const msg = editToMessage(
      fakeEditEvent({ 'm.mentions': { user_ids: [OTHER] } }, {}),
      'stable-target',
      baseCtx,
    )
    expect(msg.mentionsMe).toBe(false)
  })

  const originalContent = { 'm.mentions': { user_ids: [ME] } }

  it('uses getOriginalContent of the target when m.new_content omits m.mentions', () => {
    const original = fakeEditedEvent({})
    const edit = fakeEditEvent({}, { 'm.mentions': { user_ids: [OTHER] } })
    const msg = editToMessage(edit, 'stable-target', baseCtx, original)
    expect(msg.mentionsMe).toBe(true)
    expect(msg).not.toHaveProperty('mentions')
  })

  it('a live edit with an empty envelope mention set keeps the original highlight', () => {
    const msg = editToMessage(fakeEditEvent({}, { 'm.mentions': {} }), 'stable-target', baseCtx, fakeEditedEvent({}))
    expect(msg.mentionsMe).toBe(true)
    expect(msg).not.toHaveProperty('mentions')
  })

  it('uses the fetched target content when no target event is at hand', () => {
    const msg = editToMessage(fakeEditEvent({}, {}), 'stable-target', baseCtx, undefined, originalContent)
    expect(msg.mentionsMe).toBe(true)
    expect(msg).not.toHaveProperty('mentions')
  })

  it('leaves mentions absent if neither new content nor the target supplies them', () => {
    const msg = editToMessage(fakeEditEvent({}, originalContent), 'stable-target', baseCtx)
    expect(msg.mentionsMe).toBe(false)
    expect(msg).not.toHaveProperty('mentions')
  })

  it('uses the edit’s mention list when it supplies one', () => {
    const edit = fakeEditEvent({ 'm.mentions': { user_ids: [OTHER] } }, {})
    const msg = editToMessage(edit, 'stable-target', baseCtx, fakeEvent({ content: originalContent }))
    expect(msg).toMatchObject({ mentionsMe: false, mentions: [OTHER] })
  })

  it.each([{}, { user_ids: [] }, undefined])('an own m.mentions key with %j clears the original set', (mentions) => {
    const edit = fakeEditEvent({ 'm.mentions': mentions }, {})
    const msg = editToMessage(edit, 'stable-target', baseCtx, fakeEvent({ content: originalContent }))
    expect(msg.mentionsMe).toBe(false)
    expect(msg).not.toHaveProperty('mentions')
  })
})
