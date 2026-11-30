import { describe, it, expect } from 'vitest'
import { MatrixEvent } from 'matrix-js-sdk'
import {
  APPROVAL_ANSWERERS_MAX,
  APPROVAL_BLOCK,
  APPROVAL_MSGTYPE,
  brandUserId,
  buildApprovalContent,
  buildApprovalEditContent,
  eventToMessage,
  mayAnswerCard,
  readApprovalAnswerers,
  resolveApproval,
  resolveMultiApproval,
  type ApprovalAnswer,
  type ApprovalCardFacts,
  type Ctx,
} from '../src/internal'
import { UntranslatableConceptError, type ApprovalOption } from '../src'

// A card that names the only people whose answer counts: the read of the list, the translation (a
// malformed list degrades the card like an unknown type), the builders, and the rule (an answer from
// anyone else is ignored like an agent's).

const AGENT = '@a-abcdefghijkm:tayet.local'
const ALICE = '@alice:tayet.local'
const BOB = '@bob:tayet.local'
const CAROL = '@carol:tayet.local'
const DAVE = '@dave:tayet.local'
const CUSTODY = '@tayet-custody:tayet.local'
const SYSTEM = '@tayet-system:tayet.local'
const ROOM_ID = '!room:tayet.local'

const strict: Ctx = { mode: 'strict', telemetry: { untranslated: () => {} }, isDm: () => false, myUserId: ALICE }
const lenient = (seen: unknown[] = []): Ctx => ({ mode: 'lenient', telemetry: { untranslated: (e) => seen.push(e) }, isDm: () => false, myUserId: ALICE })

const RAW_OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' },
  { id: 'reject', label: 'Recusar' },
]
const OPTIONS: ApprovalOption[] = [
  { id: 'approve', label: 'Aprovar', style: 'primary' },
  { id: 'reject', label: 'Recusar' },
]
const ACCOUNTS = { custodian: CUSTODY, systemAccount: SYSTEM }

const cardContent = (block: Record<string, unknown>) => ({ msgtype: APPROVAL_MSGTYPE, body: 'Publicar?', [APPROVAL_BLOCK]: block })
const card = (content: Record<string, unknown>): MatrixEvent =>
  new MatrixEvent({ event_id: '$card', room_id: ROOM_ID, sender: AGENT, type: 'm.room.message', origin_server_ts: 1000, content })
const ans = (sender: string, ts: number, option?: string, extra: Partial<ApprovalAnswer> = {}): ApprovalAnswer => ({
  sender,
  ts,
  decrypted: true,
  ...(option !== undefined && { option }),
  ...extra,
})
const people = (n: number): string[] => Array.from({ length: n }, (_, i) => `@p${i}:tayet.local`)

describe('the list — reading it', () => {
  it('absent → undefined: any person may answer', () => {
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS }))).toBeUndefined()
  })

  it('1 to 25 distinct, well-formed account ids → the list, in its order', () => {
    expect(APPROVAL_ANSWERERS_MAX).toBe(25)
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, answerers: [BOB] }))).toEqual([BOB])
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, answerers: [CAROL, BOB] }))).toEqual([CAROL, BOB])
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, answerers: people(25) }))).toEqual(people(25))
  })

  it('each malformed shape → null', () => {
    const bad: unknown[] = [
      [],
      people(26),
      [BOB, BOB],
      ['bob'],
      ['@bob'],
      ['@Bob:tayet.local'],
      ['@bob: tayet.local'],
      [`@${'b'.repeat(250)}:tayet.local`],
      [''],
      [42],
      [null],
      [BOB, { id: CAROL }],
      BOB,
      null,
      { 0: BOB },
      true,
    ]
    for (const value of bad) expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, answerers: value }))).toBeNull()
  })

  it('a needed larger than the list → null; equal or smaller → the list', () => {
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, needed: 3, answerers: [BOB, CAROL] }))).toBeNull()
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, needed: 2, answerers: [BOB, CAROL] }))).toEqual([BOB, CAROL])
    expect(readApprovalAnswerers(cardContent({ options: RAW_OPTIONS, needed: 2, answerers: [BOB, CAROL, DAVE] }))).toEqual([BOB, CAROL, DAVE])
  })
})

describe('the list — the translation', () => {
  it('a valid list: the card carries it as opaque person ids, and the aggregator receives it in the facts', () => {
    const seen: ApprovalCardFacts[] = []
    const ctx: Ctx = { ...strict, approvalStateFor: (_id, facts) => (seen.push(facts), { kind: 'open' }) }
    const m = eventToMessage(card(cardContent({ options: RAW_OPTIONS, answerers: [BOB, CAROL] })), ctx)
    expect(m?.body).toMatchObject({ kind: 'approval', options: OPTIONS, answerers: [BOB, CAROL], state: { kind: 'open' } })
    expect(seen[0]?.answerers).toEqual([BOB, CAROL])
  })

  it('a card without the list has no answerers, in the body or in the facts', () => {
    const seen: ApprovalCardFacts[] = []
    const ctx: Ctx = { ...strict, approvalStateFor: (_id, facts) => (seen.push(facts), { kind: 'open' }) }
    const m = eventToMessage(card(cardContent({ options: RAW_OPTIONS })), ctx)
    expect(m?.body).not.toHaveProperty('answerers')
    expect(seen[0]).not.toHaveProperty('answerers')
  })

  it('a malformed list (or a needed larger than it) falls into the unknown-type treatment', () => {
    for (const block of [
      { options: RAW_OPTIONS, answerers: [] },
      { options: RAW_OPTIONS, answerers: [BOB, BOB] },
      { options: RAW_OPTIONS, answerers: 'bob' },
      { options: RAW_OPTIONS, needed: 3, answerers: [BOB, CAROL] },
    ]) {
      const seen: unknown[] = []
      const m = eventToMessage(card(cardContent(block)), lenient(seen))
      expect(m?.body).toEqual({ kind: 'unsupported', shape: { msgtype: APPROVAL_MSGTYPE, eventType: 'm.room.message' } })
      expect(seen).toHaveLength(1)
      expect(() => eventToMessage(card(cardContent(block)), strict)).toThrow(UntranslatableConceptError)
    }
  })

  it('the list is read from the original content: an edit that changes or drops it does not change it', () => {
    for (const next of [{ options: RAW_OPTIONS, answerers: [DAVE] }, { options: RAW_OPTIONS }]) {
      const original = card(cardContent({ options: RAW_OPTIONS, answerers: [BOB] }))
      const edit = new MatrixEvent({
        event_id: '$edit',
        room_id: ROOM_ID,
        sender: AGENT,
        type: 'm.room.message',
        origin_server_ts: 1500,
        content: {
          msgtype: APPROVAL_MSGTYPE,
          body: '* Publicar?',
          'm.new_content': cardContent(next),
          'm.relates_to': { rel_type: 'm.replace', event_id: '$card' },
        },
      })
      original.makeReplaced(edit)
      expect(eventToMessage(original, strict)?.body).toMatchObject({ answerers: [BOB] })
    }
  })
})

describe('the list — the builders', () => {
  it('the card carries the list beside needed; without it the block is unchanged', () => {
    const named = buildApprovalContent('x', undefined, OPTIONS, undefined, undefined, 2, [brandUserId(BOB), brandUserId(CAROL)])
    expect(named[APPROVAL_BLOCK]).toEqual({ options: RAW_OPTIONS, needed: 2, answerers: [BOB, CAROL] })
    expect(buildApprovalContent('x', undefined, OPTIONS)[APPROVAL_BLOCK]).toEqual({ options: RAW_OPTIONS })
    expect(buildApprovalContent('x', undefined, OPTIONS, undefined, undefined, undefined, [])[APPROVAL_BLOCK]).toEqual({ options: RAW_OPTIONS })
  })

  it('the edit repeats the original list, closed or not', () => {
    const edit = buildApprovalEditContent('x', undefined, OPTIONS, true, '$card', undefined, [brandUserId(BOB)])
    expect(edit['m.new_content'][APPROVAL_BLOCK]).toEqual({ options: RAW_OPTIONS, answerers: [BOB], closed: true })
    const open = buildApprovalEditContent('x', undefined, OPTIONS, false, '$card')
    expect(open['m.new_content'][APPROVAL_BLOCK]).toEqual({ options: RAW_OPTIONS })
  })

  it('what the builder writes, the reader reads back', () => {
    const named = buildApprovalContent('x', undefined, OPTIONS, undefined, undefined, 2, [brandUserId(BOB), brandUserId(CAROL)])
    expect(readApprovalAnswerers(named)).toEqual([BOB, CAROL])
  })
})

describe('the rule — a single answer', () => {
  const NAMED = [BOB, CAROL]

  it('mayAnswerCard: a named person yes; anyone else, an agent, custody and system no; without a list any person', () => {
    expect(mayAnswerCard(BOB, ACCOUNTS, NAMED)).toBe(true)
    for (const s of [ALICE, AGENT, CUSTODY, SYSTEM]) expect(mayAnswerCard(s, ACCOUNTS, NAMED)).toBe(false)
    expect(mayAnswerCard(ALICE, ACCOUNTS, undefined)).toBe(true)
    // A named agent still never answers.
    expect(mayAnswerCard(AGENT, ACCOUNTS, [AGENT])).toBe(false)
  })

  it('an answer from outside the list is ignored before a named one: the named one resolves the card', () => {
    const state = resolveApproval(OPTIONS, [ans(ALICE, 10, 'approve'), ans(BOB, 20, 'reject')], undefined, ACCOUNTS, NAMED)
    expect(state).toEqual({ kind: 'answered', by: BOB, at: 20, option: 'reject' })
  })

  it('only answers from outside the list: the card stays open, or closed when closed', () => {
    expect(resolveApproval(OPTIONS, [ans(ALICE, 10, 'approve'), ans(DAVE, 11, 'approve')], undefined, ACCOUNTS, NAMED)).toEqual({ kind: 'open' })
    expect(resolveApproval(OPTIONS, [ans(ALICE, 10, 'approve')], 50, ACCOUNTS, NAMED)).toEqual({ kind: 'closed' })
  })

  it('an answer from outside after a named one changes nothing', () => {
    const state = resolveApproval(OPTIONS, [ans(BOB, 10, 'approve'), ans(ALICE, 20, 'reject')], undefined, ACCOUNTS, NAMED)
    expect(state).toEqual({ kind: 'answered', by: BOB, at: 10, option: 'approve' })
  })

  it('an unreadable answer from outside does not resolve the card; one from a named person does', () => {
    expect(resolveApproval(OPTIONS, [ans(ALICE, 10, undefined, { decrypted: false })], undefined, ACCOUNTS, NAMED)).toEqual({ kind: 'open' })
    expect(resolveApproval(OPTIONS, [ans(CAROL, 10, undefined, { decrypted: false })], undefined, ACCOUNTS, NAMED)).toEqual({ kind: 'answered', by: CAROL, at: 10 })
  })

  it('without a list the first person still resolves it (unchanged)', () => {
    expect(resolveApproval(OPTIONS, [ans(ALICE, 10, 'approve'), ans(BOB, 20, 'reject')], undefined, ACCOUNTS)).toEqual({ kind: 'answered', by: ALICE, at: 10, option: 'approve' })
  })
})

describe('the rule — a quorum among the named', () => {
  const NAMED = [BOB, CAROL, DAVE]
  const multi = (answers: ApprovalAnswer[], needed = 2, closedAt?: number) => resolveMultiApproval(OPTIONS, answers, closedAt, ACCOUNTS, needed, NAMED)

  it('the answers that count come only from the named, in the server order', () => {
    const state = multi([ans(BOB, 10, 'approve'), ans(DAVE, 30, 'reject')])
    expect(state).toEqual({ kind: 'multi', needed: 2, answers: [{ by: BOB, at: 10, option: 'approve' }, { by: DAVE, at: 30, option: 'reject' }], closed: false })
  })

  it('an answer from outside takes no place under needed, before or between the named ones', () => {
    const state = multi([ans(ALICE, 5, 'approve'), ans(BOB, 10, 'approve'), ans(AGENT, 15, 'approve'), ans('@eve:tayet.local', 20, 'reject'), ans(CAROL, 30, 'reject')])
    expect(state.answers).toEqual([
      { by: BOB, at: 10, option: 'approve' },
      { by: CAROL, at: 30, option: 'reject' },
    ])
  })

  it('answers from outside alone leave the card with none', () => {
    expect(multi([ans(ALICE, 5, 'approve'), ans('@eve:tayet.local', 6, 'approve')]).answers).toEqual([])
  })

  it('closed short of needed: only the named answers before the close', () => {
    const state = multi([ans(ALICE, 5, 'approve'), ans(BOB, 10, 'approve'), ans(CAROL, 60, 'approve')], 2, 50)
    expect(state).toEqual({ kind: 'multi', needed: 2, answers: [{ by: BOB, at: 10, option: 'approve' }], closed: true })
  })
})
