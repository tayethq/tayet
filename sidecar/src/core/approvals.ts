// Approval cards in the sidecar (ADR-091 (Proposto); PLANO-AGENTES §0.3.16 items 5–7, 12; A3-3): sending,
// closing and editing the agent's own cards, reading their state, and the watch that turns the first valid
// answer into `approval.answered` and seals the card.
//
// - The SAME rule and the SAME source of order as the client (client/src/acl/internal/approval-state.ts):
//   `resolveApproval` over the card's relations filtered by the answer's relation type, read explicitly
//   FORWARD (the server's default is the reverse), page by page; the close is the author's FIRST closing
//   edit, read the same way. The original options only (an edit never changes them).
// - The watch covers the agent's OPEN cards. Each one is re-read whenever something touches it (an answer
//   arriving, decrypting or being removed; the boot; a sync that comes back): a valid answer that can be
//   read → the event, then the seal (the close write, keeping the request, through the write queue). An
//   answer that cannot be read yet → wait for its key (item 7). An invalid answer → one log line, no event.
// - At least once: the open cards live in `<store>/approvals.json` (only the lock holder writes it) as
//   API tokens — conversation `C…`/`D…` + `ts` + options — never a protocol id. A stop between the event and
//   the seal sends the event again on the next run; a card found closed on the server leaves the file.
// - A seal that fails does not undo the event; it is tried again (backoff), and so is a read that fails.
// - The agent's own close never hides a valid answer (the sidecar reaches the client's conclusion): the card
//   is read again BEFORE the close write (a decided answer → the event and the seal, which is the close) and
//   once more AFTER it, against the close event's server instant (an answer up to it → the event). An
//   answer that cannot be read yet keeps the card watched, closed or not, until it decrypts.
// - A card that declares how many answers it asks for (ADR-104, `needed`): read with `resolveMultiApproval`
//   (the client's rule), page by page until `approvalSettled` or the end. One `approval.answered` per answer
//   that counts once its option is read, with `count` and `needed`; the seal only with `needed` answers read.
//   What went out is kept per card as person token + instant (in memory and in the file, written AFTER the
//   event): the boot emits only what is missing, and a stop between the event and the write repeats it.
// - The writes of one card go one at a time (core/request-writes.ts): the edit, the close and the seal each read
//   it, build the content and send it with no other write of that card in between. The watch is never awaited
//   inside: it may seal, and the seal takes its own turn.
// - Nothing of the protocol reaches a log line: reasons and counts only.
import type { IEvent, MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk'
import { Direction, MatrixEventEvent, RelationType } from 'matrix-js-sdk'
import { readFile } from 'node:fs/promises'
import {
  APPROVAL_BLOCK,
  APPROVAL_ANSWERERS_MAX,
  APPROVAL_LABEL_MAX,
  APPROVAL_MAX_OPTIONS,
  APPROVAL_MSGTYPE,
  APPROVAL_NEEDED_MAX,
  APPROVAL_NEEDED_MIN,
  APPROVAL_OPTION_ID,
  RESPONSE_REL_TYPE,
  aggregateReactions,
  approvalClosed,
  editKindMatches,
  approvalSettled,
  brandUserId,
  buildApprovalContent,
  buildApprovalEditContent,
  CARD_MSGTYPE,
  cardFallbackText,
  checkCardEdit,
  displayedEdit,
  isAgentSender,
  mayAnswer,
  readApprovalAnswerers,
  readApprovalNeeded,
  readApprovalOptions,
  readCardBlocks,
  resolveApproval,
  resolveMultiApproval,
  responseOption,
  richFromContent,
  type ApprovalAccounts,
  type ApprovalAnswer,
} from '@tayet/shared/internal'
import type { ApprovalOption, ApprovalState, CardBlock, RichDoc, UserId } from '@tayet/shared'
import type { ApiApproval, ApiApprovalAnswer, ApiApprovalStatus, ApiEvent, ApiMessage, ApiRich } from '../api/contract'
import { PERSON_TOKEN, personToken } from '../api/ids'
import { writeJsonAtomic } from '../store'
import { cardBlocksView } from './card-blocks'
import { CARD_EDIT_TARGET, cardProblemError } from './cards'
import { infraAccounts, ReadError, type Resolver } from './read'
import { createRequestWrites, type AcceptedWrite, type ReadEdit } from './request-writes'
import { MENTIONS_MAX, WriteError, writeHelpers, type WriteDeps } from './write'
import { createFetchedEvents, eligibleReplacement, fetchedEdit, fetchedRow, withFreshReplacement } from './fetched-events'

type Log = (line: Record<string, unknown>) => void

// ── Options (§0.3.16 item 12): the shared constants; more than one `primary` is refused, never demoted
// (demoting is the Slack layer's, A3-4). ─────────────────────────────────────────────────────────────
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const OPTION_KEYS: ReadonlySet<string> = new Set(['id', 'label', 'style'])

// A card's declared number of answers (ADR-104 I7): an integer from 2 to 10.
export const neededValid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= APPROVAL_NEEDED_MIN && n <= APPROVAL_NEEDED_MAX

// The people a card names as the only ones who may answer it, as person tokens: 1 to 25, distinct, each of
// the token shape; with `needed`, at least that many. Anything else → invalid_argument. Who they are is
// checked against the server when the card is sent.
export function answerersOf(raw: unknown, needed: number | undefined): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > APPROVAL_ANSWERERS_MAX) throw new WriteError('invalid_argument')
  if (!raw.every((t): t is string => typeof t === 'string' && PERSON_TOKEN.test(t)) || new Set(raw).size !== raw.length) throw new WriteError('invalid_argument')
  if (needed !== undefined && needed > raw.length) throw new WriteError('invalid_argument')
  return [...raw]
}

// A card whose list of who may answer can never be read: the card was removed, or its original content (read
// and decrypted) is not a card with a valid list. The watch drops it; any other error is tried again later.
export class CardListGoneError extends Error {
  constructor() {
    super('card list gone')
    this.name = 'CardListGoneError'
  }
}

export function approvalOptionsOf(raw: unknown): ApprovalOption[] {
  const bad = (): never => {
    throw new WriteError('invalid_argument')
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > APPROVAL_MAX_OPTIONS) return bad()
  const ids = new Set<string>()
  let primaries = 0
  return raw.map((item: unknown) => {
    if (!isRecord(item) || Object.keys(item).some((k) => !OPTION_KEYS.has(k))) return bad()
    const { id, label, style } = item
    if (typeof id !== 'string' || !APPROVAL_OPTION_ID.test(id) || ids.has(id)) return bad()
    if (typeof label !== 'string' || label.trim() === '' || [...label].length > APPROVAL_LABEL_MAX) return bad()
    if (style !== undefined && style !== 'primary' && style !== 'danger') return bad()
    if (style === 'primary' && ++primaries > 1) return bad()
    ids.add(id)
    return { id, label, ...(style !== undefined && { style }) }
  })
}

// ── Reading a card's state ──────────────────────────────────────────────────────────────────────────
export type RelationsClient = Pick<MatrixClient, 'fetchRelations' | 'getEventMapper' | 'decryptEventIfNeeded'>

export type IgnoredReason = 'not-a-person' | 'not-an-answerer' | 'unknown-option' | 'after-close'

export interface CardReading {
  // open | answered | closed (resolveApproval never yields the client's sending/failed).
  state: ApprovalState
  // The author's first closing edit, or undefined while open.
  closedAt: number | undefined
  // Answers read that do not count, ahead of the one that decided (or all of them when none did).
  ignored: Array<{ eventId: string; reason: IgnoredReason }>
  // Every answer read (a removal of one of them is a reason to read again).
  answerIds: string[]
  // The deciding answer when it cannot be read yet: the watch waits for its key.
  pending?: MatrixEvent
  // The id of the answer that decided the card, when one did.
  decidedId?: string
  // Only for a card that declares `needed` (state `multi`): the answers that count, in the server's order
  // (the event id is internal), and EVERY one of them that cannot be read yet.
  counted?: Array<{ eventId: string; by: string; at: number; option?: string }>
  pendings?: MatrixEvent[]
}

export interface CardReader {
  // The card's state from the server. `fresh` skips the cache (a closed card's reading is kept: after the
  // close nothing counts any more).
  // `closedAt` is a close instant already known (the server's instant of the agent's own close event): the
  // edits are not read for it. `needed`: the card declares how many answers it asks for (ADR-104).
  // `answerers`: the account ids of the only people the card lets answer, as its ORIGINAL content names them,
  // when it names any. Compared with each answer's author as they are; a person token never decides.
  read(
    roomId: string,
    cardId: string,
    options: readonly ApprovalOption[],
    opts?: { fresh?: boolean; closedAt?: number; needed?: number; answerers?: readonly string[] },
  ): Promise<CardReading>
}

export const SETTLED_MAX = 500

type AnswerFact = ApprovalAnswer & { eventId: string; event: MatrixEvent }

const unreadable = (ev: MatrixEvent): boolean => ev.isDecryptionFailure() || (ev.isEncrypted() && ev.getClearContent() === null)

// One page of a card's relations of one type, explicitly FORWARD (ADR-091 dec. 5), each event decrypted
// (or failed) before it is read — the client's relationPage.
export async function relationPage(
  client: RelationsClient,
  roomId: string,
  cardId: string,
  relType: string,
  from: string | undefined,
  fetched = createFetchedEvents(client),
): Promise<{ events: { ev: MatrixEvent; content: Record<string, unknown> }[]; next?: string }> {
  const res = await client.fetchRelations(roomId, cardId, relType, null, { dir: Direction.Forward, ...(from !== undefined && { from }) })
  const events = await Promise.all(res.chunk.map(async (raw) => {
    const { ev, edit } = await fetchedRow(fetched, raw, true)
    const content = eligibleReplacement(ev, edit) ? (edit.getContent()['m.new_content'] ?? {}) as Record<string, unknown> : ev.getContent()
    return { ev, content }
  }))
  return { events, ...(res.next_batch ? { next: res.next_batch } : {}) }
}

function answerFactOf(event: MatrixEvent, content: Record<string, unknown>): AnswerFact | undefined {
  const eventId = event.getId()
  const sender = event.getSender()
  if (!eventId || !sender) return undefined
  const decrypted = !unreadable(event)
  const option = decrypted ? responseOption(content) : undefined
  return { eventId, event, sender, ts: event.getTs(), decrypted, ...(option !== undefined && { option }), ...(event.isRedacted() && { redacted: true }) }
}

// Whether this answer counts, and why not (the order of resolveApproval's checks).
function verdictOf(
  a: AnswerFact,
  options: readonly ApprovalOption[],
  closedAt: number | undefined,
  accounts: ApprovalAccounts,
  answerers: readonly string[] | undefined,
): IgnoredReason | 'redacted' | 'counts' {
  if (a.redacted === true) return 'redacted'
  if (!mayAnswer(a.sender, accounts)) return 'not-a-person'
  if (answerers !== undefined && !answerers.includes(a.sender)) return 'not-an-answerer'
  if (closedAt !== undefined && a.ts > closedAt) return 'after-close'
  if (!a.decrypted) return 'counts'
  return a.option !== undefined && options.some((o) => o.id === a.option) ? 'counts' : 'unknown-option'
}

// The reading of a card that declares `needed`: each answer that counts (the state's, one per person) with
// its event, the ones that cannot be read yet, and the answers that do not count ahead of the last one that
// does (a second answer of the same person, or one past the last that fits, is no line of the log).
function multiReading(
  state: Extract<ApprovalState, { kind: 'multi' }>,
  answers: readonly AnswerFact[],
  options: readonly ApprovalOption[],
  closedAt: number | undefined,
  accounts: ApprovalAccounts,
  answerers: readonly string[] | undefined,
): CardReading {
  const counted: NonNullable<CardReading['counted']> = []
  const pendings: MatrixEvent[] = []
  const ignored: CardReading['ignored'] = []
  const taken = new Set<AnswerFact>()
  for (const s of state.answers) {
    const fact = answers.find((a) => !taken.has(a) && a.sender === (s.by as unknown as string) && a.ts === (s.at as unknown as number) && verdictOf(a, options, closedAt, accounts, answerers) === 'counts')
    if (fact === undefined) continue
    taken.add(fact)
    counted.push({ eventId: fact.eventId, by: fact.sender, at: fact.ts, ...(s.option !== undefined && { option: s.option }) })
    if (!fact.decrypted) pendings.push(fact.event)
  }
  const last = counted.length > 0 ? answers.findIndex((a) => a.eventId === counted[counted.length - 1]?.eventId) : answers.length - 1
  const upTo = counted.length >= state.needed ? last : answers.length - 1
  for (const a of answers.slice(0, upTo + 1)) {
    const verdict = verdictOf(a, options, closedAt, accounts, answerers)
    if (verdict !== 'counts' && verdict !== 'redacted') ignored.push({ eventId: a.eventId, reason: verdict })
  }
  return { state, closedAt, ignored, answerIds: answers.map((a) => a.eventId), counted, pendings }
}

export function createCardReader(client: RelationsClient, accounts: () => ApprovalAccounts, author: () => string, max = SETTLED_MAX, fetched = createFetchedEvents(client)): CardReader {
  const settled = new Map<string, { reading?: CardReading }>()
  const readCard = async (
    roomId: string,
    cardId: string,
    options: readonly ApprovalOption[],
    opts: NonNullable<Parameters<CardReader['read']>[3]>,
  ): Promise<CardReading> => {
    // The close: the author's first edit carrying the mark (an edit that does not decrypt never closes).
    let closedAt: number | undefined = opts.closedAt
    let from: string | undefined
    while (closedAt === undefined) {
      const page = await relationPage(client, roomId, cardId, RelationType.Replace, from, fetched)
      const first = page.events.find(({ ev, content }) => {
        if (ev.getSender() !== author() || unreadable(ev) || ev.isRedacted()) return false
        const next = (content['m.new_content'] ?? {}) as Record<string, unknown>
        return editKindMatches(next, { msgtype: APPROVAL_MSGTYPE }) && approvalClosed(next)
      })
      if (first !== undefined) {
        closedAt = first.ev.getTs()
        break
      }
      if (page.next === undefined) break
      from = page.next
    }
    // The answers, until the end or the first one that resolves the card (with `needed`: until the card
    // holds all the answers it asks for).
    const answers: AnswerFact[] = []
    let state: ApprovalState
    const named = opts.answerers
    const closedOn = closedAt
    const { needed } = opts
    from = undefined
    for (;;) {
      const page = await relationPage(client, roomId, cardId, RESPONSE_REL_TYPE, from, fetched)
      for (const { ev, content } of page.events) {
        if (ev.getType() !== 'm.room.message' && !ev.isDecryptionFailure()) continue
        const fact = answerFactOf(ev, content)
        if (fact !== undefined) answers.push(fact)
      }
      state =
        needed !== undefined
          ? resolveMultiApproval(options, answers, closedOn, accounts(), needed, named)
          : resolveApproval(options, answers, closedOn, accounts(), named)
      if (approvalSettled(state) || page.next === undefined) break
      from = page.next
    }
    if (state.kind === 'multi') return multiReading(state, answers, options, closedAt, accounts(), named)
    const ignored: CardReading['ignored'] = []
    let pending: MatrixEvent | undefined
    let decidedId: string | undefined
    for (const a of answers) {
      const verdict = verdictOf(a, options, closedAt, accounts(), named)
      if (verdict === 'counts') {
        if (!a.decrypted) pending = a.event
        if (state.kind === 'answered') decidedId = a.eventId
        break
      }
      if (verdict !== 'redacted') ignored.push({ eventId: a.eventId, reason: verdict })
    }
    return {
      state,
      closedAt,
      ignored,
      answerIds: answers.map((a) => a.eventId),
      ...(pending !== undefined && { pending }),
      ...(decidedId !== undefined && { decidedId }),
    }
  }
  return {
    async read(roomId, cardId, options, opts = {}) {
      const key = `${roomId} ${cardId}`
      const kept = settled.get(key)
      if (kept?.reading !== undefined && opts.fresh !== true) return kept.reading
      // Only the current read can populate the settled cache.
      const slot: { reading?: CardReading } = { reading: kept?.reading }
      settled.set(key, slot)
      try {
        const reading = await readCard(roomId, cardId, options, opts)
        if (settled.get(key) === slot && reading.closedAt !== undefined && reading.pending === undefined && !reading.pendings?.length) {
          slot.reading = reading
          settled.delete(key)
          settled.set(key, slot)
          if (settled.size > max) {
            const cached = Array.from(settled).filter(([, entry]) => entry.reading !== undefined)
            const first = cached[0]
            if (cached.length > max && first !== undefined) settled.delete(first[0])
          }
        }
        return reading
      } finally {
        if (settled.get(key) === slot && slot.reading === undefined) settled.delete(key)
      }
    },
  }
}

// ── The facade (the native routes and the MCP tools) ─────────────────────────────────────────────────
// The blocks of a write, already converted: absent keeps the current ones, null removes them, a list
// replaces all of them. A request is created with a list or with none.
export type ApprovalBlocks = readonly CardBlock[] | null | undefined

export interface ApprovalRequest {
  // With blocks, the fallback a client that cannot draw them shows (may be empty); `rich` is not sent then.
  text: string
  rich?: RichDoc
  blocks?: readonly CardBlock[]
  options: ApprovalOption[]
  thread?: string
  // Instead of `thread`: the `ts` of the message whose place the request takes, in the same thread or at the
  // top. The relation is the message's own; a thread whose first message cannot be found → message_not_found.
  inPlaceOf?: string
  mentions?: string[]
  // ADR-104: how many answers the card asks for (2 to 10); absent → resolved by its first answer.
  needed?: number
  // The only people (person tokens) whose answer counts; absent → any person of the conversation.
  answerers?: string[]
}

// The edit of a request that names its blocks (the message PATCH with `blocks`). Without `text`, a list
// takes its generated fallback and null keeps the current text.
export interface ApprovalEdit {
  text?: string
  rich?: RichDoc
  blocks: readonly CardBlock[] | null
}

// A request that passed every check, ready to go: `send` sends what was checked, with no second look at the
// people or at the thread.
export interface PreparedRequest {
  send(): Promise<ApiMessage>
}

export interface ApprovalFacade {
  request(conversation: string, req: ApprovalRequest): Promise<ApiMessage>
  // Everything `request` checks (the options, the people against the server, the mentions, the size, the
  // thread), with nothing sent: throws what `request` would throw.
  prepare(conversation: string, req: ApprovalRequest): Promise<PreparedRequest>
  // Without `text` nor `blocks` the request stays as it is.
  close(conversation: string, ts: string, text?: string, rich?: RichDoc, blocks?: ApprovalBlocks): Promise<ApiMessage>
  // The agent's own request, before any write: someone else's → not_own_message, a structured card →
  // not_editable, any other message → not_approval.
  edit(conversation: string, ts: string, req: ApprovalEdit): Promise<ApiMessage>
  state(conversation: string, ts: string): Promise<ApiApprovalStatus>
}

export interface ApprovalDeps extends WriteDeps {
  reader: CardReader
  watch: Pick<ApprovalWatch, 'track' | 'settle'>
  client: WriteDeps['client'] & { getRoom: MatrixClient['getRoom']; getJoinedRoomMembers: MatrixClient['getJoinedRoomMembers'] }
  // The person token of an account id, as a request names people (the API's; replaceable in tests).
  personToken?: (userId: string) => string
}

interface Card {
  eventId: string
  ev: MatrixEvent
  options: ApprovalOption[]
  // ADR-104: the number of answers the ORIGINAL content declares, when it does.
  needed?: number
  // The only people whose answer counts, as the ORIGINAL content names them (account ids), when it does.
  answerers?: string[]
  // The content the card shows: the author's latest edit (PLANO-AGENTES §8.30), else the original.
  shown: Record<string, unknown>
}

export interface ApprovalCore {
  facade: ApprovalFacade
  // The PATCH of a card (write.ts `editCard`).
  editCard: NonNullable<WriteDeps['editCard']>
  // The seal of the watch: the close write, keeping the request (no write when already closed).
  seal: (roomId: string, eventId: string) => Promise<void>
  // The account ids a card's ORIGINAL content names as the only ones who may answer it, read from the
  // server (or the timeline). Throws when the card cannot be read, does not decrypt, or names none.
  answerersOf: (roomId: string, eventId: string) => Promise<string[]>
  // The `approval` of a message the read side projects: the state only on the agent's own cards; `needed`
  // and `answerers` (account ids in, person tokens out) on any card that declares them.
  approvalOf: (roomId: string, eventId: string, options: readonly ApprovalOption[], own: boolean, needed?: number, answerers?: readonly string[]) => Promise<ApiApproval>
}

// The `approval` of an own card from a reading's state.
function viewOf(options: readonly ApprovalOption[], state: ApprovalState, personToken: (userId: string) => string): ApiApproval {
  const view: ApiApproval = { options: optionsView(options) }
  switch (state.kind) {
    case 'answered':
      return { ...view, state: 'answered', answer: { ...(state.option !== undefined && { option: state.option }), by: personToken(state.by), at: state.at as unknown as number } }
    case 'closed':
      return { ...view, state: 'closed' }
    case 'multi': {
      // ADR-104 I2: `answered` only with the `needed` answers read; `closed` when closed short of that; an
      // answer that counts and cannot be read yet comes without its option. No singular `answer`.
      const answers: ApiApprovalAnswer[] = state.answers.map((a) => ({ ...(a.option !== undefined && { option: a.option }), by: personToken(a.by), at: a.at }))
      const read = state.answers.filter((a) => a.option !== undefined).length
      return { ...view, needed: state.needed, answers, state: read >= state.needed ? 'answered' : state.closed ? 'closed' : 'open' }
    }
    case 'open':
    case 'sending':
    case 'failed':
      // The client's local states never come out of resolveApproval.
      return { ...view, state: 'open' }
  }
}

const optionsView = (options: readonly ApprovalOption[]): ApiApproval['options'] =>
  options.map((o) => ({ id: o.id, label: o.label, ...(o.style !== undefined && { style: o.style }) }))

const bodyOf = (shown: Record<string, unknown>): string => (typeof shown.body === 'string' ? shown.body : '')

// The blocks a request shows now. Blocks that do not read count as none (the request shows its text), and
// the next write keeps it that way. Never throws: the seal relies on it. `wire`: the stored list as it is (a
// read and a new serialization are not byte for byte the same, so a write that keeps the blocks repeats these).
function currentBlocks(shown: Record<string, unknown>): { blocks: CardBlock[]; wire: unknown[] } | undefined {
  try {
    const block = shown[APPROVAL_BLOCK]
    if (!isRecord(block) || !Object.hasOwn(block, 'blocks') || !Array.isArray(block.blocks)) return undefined
    const read = readCardBlocks(block.blocks)
    return 'blocks' in read ? { blocks: read.blocks, wire: block.blocks as unknown[] } : undefined
  } catch {
    return undefined
  }
}

// The content a write leaves: absent blocks keep the current ones, null removes them, a list replaces them.
// A new list without text takes its fallback; no text otherwise keeps the current one. With blocks, no format.
function nextContent(shown: Record<string, unknown>, text: string | undefined, rich: RichDoc | undefined, blocks: ApprovalBlocks) {
  const kept = blocks === undefined ? currentBlocks(shown) : undefined
  const next = kept?.blocks ?? (blocks ?? undefined)
  const body = text ?? (blocks ? cardFallbackText(blocks) : bodyOf(shown))
  const doc = next !== undefined ? undefined : text !== undefined ? rich : richFromContent(shown)
  return { text: body, rich: doc, blocks: next, ...(kept !== undefined && { wire: kept.wire }) }
}

// The edit of a card with the content resolved: kept blocks go out as they were stored.
function editContentOf(card: Card, next: ReturnType<typeof nextContent>, closed: boolean) {
  const content = buildApprovalEditContent(next.text, next.rich, card.options, closed, card.eventId, card.needed, card.answerers?.map(brandUserId), next.blocks)
  if (next.wire !== undefined) (content['m.new_content'][APPROVAL_BLOCK] as { blocks?: unknown }).blocks = structuredClone(next.wire)
  return content
}

export function createApprovalCore(deps: ApprovalDeps): ApprovalCore {
  const { client, resolver, reader } = deps
  const h = writeHelpers(deps)
  const tokenOf = deps.personToken ?? personToken
  const writes = createRequestWrites()
  const lineOf = (room: Room, eventId: string): string => `${room.roomId} ${eventId}`
  // A card's list of who may answer, as person tokens, when it names any.
  const answerersView = (card: Card): { answerers?: string[] } =>
    card.answerers !== undefined ? { answerers: card.answerers.map((u) => resolver.tokenOfPerson(u)) } : {}

  // The agent's own card at a ts: own (not_own_message), a readable card (not_approval). An event read
  // from the server gets its latest edit applied — the author's only — as a listing page does.
  // What it shows starts from the last write the server accepted, also one the read does not have yet.
  const cardOf = async (room: Room, eventId: string, ev: MatrixEvent, raw?: Partial<IEvent>): Promise<Card> => {
    h.owned(ev)
    if (ev.isDecryptionFailure()) throw new WriteError('not_approval')
    const original = ev.getOriginalContent()
    const options = original.msgtype === APPROVAL_MSGTYPE ? readApprovalOptions(original) : undefined
    if (options === undefined) throw new WriteError('not_approval')
    // ADR-104 dec. 12: a declaration that is no integer from 2 to 10 makes the card malformed.
    const needed = readApprovalNeeded(original)
    if (needed === null) throw new WriteError('not_approval')
    // A list of who may answer that breaks the rule makes the card malformed the same way.
    const answerers = readApprovalAnswerers(original)
    if (answerers === null) throw new WriteError('not_approval')
    const show = (): Record<string, unknown> => {
      const edit = ev.replacingEvent()
      const applied: ReadEdit | undefined = edit === null || unreadable(edit) ? undefined : { id: edit.getId(), synced: edit.status === null, at: edit.getTs() }
      return writes.shownOf(lineOf(room, eventId), displayedEdit(ev).content, applied)
    }
    const shown = raw === undefined ? show() : withFreshReplacement(ev, raw, await fetchedEdit(h.fetched, raw), show)
    return { eventId, ev, options, ...(needed !== undefined && { needed }), ...(answerers !== undefined && { answerers }), shown }
  }

  const cardAt = async (room: Room, ts: string): Promise<Card> => {
    const { eventId, ev, raw } = await h.messageAt(room, ts)
    return cardOf(room, eventId, ev, raw)
  }

  const approvalOf = async (
    roomId: string,
    eventId: string,
    options: readonly ApprovalOption[],
    own: boolean,
    needed?: number,
    answerers?: readonly string[],
  ): Promise<ApiApproval> => {
    // The rule takes the account ids; the person tokens are only what the answer shows.
    const shown = answerers !== undefined ? { answerers: answerers.map((u) => resolver.tokenOfPerson(u)) } : {}
    if (!own) return { options: optionsView(options), ...(needed !== undefined && { needed }), ...shown }
    const opts = { ...(needed !== undefined && { needed }), ...(answerers !== undefined && { answerers }) }
    const { state } = await reader.read(roomId, eventId, options, Object.keys(opts).length > 0 ? opts : undefined)
    return { ...viewOf(options, state, (u) => resolver.tokenOfPerson(u)), ...shown }
  }

  // The people a request names, checked against the server's list of who is joined to the conversation now
  // (never the sync's): each token is a joined member's, and that member is a person (not an agent, the
  // custody account or `system`). The account ids, in the request's order. A failed read → upstream_failed; a
  // token that matches no such member, or more than one → invalid_argument.
  const answererIdsOf = async (room: Room, tokens: readonly string[]): Promise<string[]> => {
    let joined: string[]
    try {
      joined = Object.keys((await client.getJoinedRoomMembers(room.roomId)).joined ?? {})
    } catch {
      deps.log({ evt: 'approval-members-unavailable' })
      throw new WriteError('upstream_failed')
    }
    const infra = infraAccounts(h.me())
    const byToken = new Map<string, string[]>()
    for (const u of joined) {
      if (isAgentSender(u) || infra.has(u)) continue
      const t = tokenOf(u)
      byToken.set(t, [...(byToken.get(t) ?? []), u])
    }
    return tokens.map((t) => {
      const matches = byToken.get(t)
      if (matches === undefined || matches.length !== 1) throw new WriteError('invalid_argument')
      return matches[0] as string
    })
  }

  // The card as an ApiMessage (the answers of close and PATCH). `state`: the one a reading just gave.
  const messageOf = async (room: Room, card: Card, shown: Record<string, unknown>, editedAt?: number, state?: ApprovalState): Promise<ApiMessage> => {
    const blocks = currentBlocks(shown)?.blocks
    const rich = blocks === undefined ? richFromContent(shown) : undefined
    const ts = resolver.tsOf(room.roomId, card.eventId, card.ev.getTs())
    if (ts === null) throw new WriteError('upstream_failed')
    return {
      id: ts,
      conversation: resolver.tokenOfRoom(room.roomId),
      author: resolver.tokenOfPerson(h.me()),
      text: bodyOf(shown),
      ...(rich !== undefined && { rich: rich as unknown as ApiRich }),
      ...(blocks !== undefined && { blocks: cardBlocksView(blocks) }),
      ...(await h.tsOfRelation(room, card.ev)),
      mentionsMe: false,
      reactions: aggregateReactions(room, card.eventId, h.me()).map((r) => ({ emoji: r.emoji, count: r.count, mine: r.mine })),
      ...(editedAt !== undefined && { editedAt }),
      approval:
        state !== undefined
          ? { ...viewOf(card.options, state, (u) => resolver.tokenOfPerson(u)), ...answerersView(card) }
          : await approvalOf(room.roomId, card.eventId, card.options, true, card.needed, card.answerers),
    }
  }

  // The largest content a request can become is its closing edit: with blocks, it must fit the card limits
  // (the fallback, the blocks, the whole edit). `eventId` absent → a request not sent yet.
  const checkClosing = (text: string, blocks: readonly CardBlock[] | undefined, options: readonly ApprovalOption[], needed: number | undefined, answerers: readonly UserId[] | undefined, eventId = CARD_EDIT_TARGET): void => {
    if (blocks === undefined) return
    const problem = checkCardEdit(buildApprovalEditContent(text, undefined, options, true, eventId, needed, answerers, blocks))
    if (problem !== undefined) throw cardProblemError(problem)
  }
  const checkCard = (card: Card, next: ReturnType<typeof nextContent>): void => {
    if (next.blocks === undefined) return
    const problem = checkCardEdit(editContentOf(card, next, true))
    if (problem !== undefined) throw cardProblemError(problem)
  }

  // Sends an edit of the card (only in its turn): from the acceptance on, the next write starts from it.
  const send = async (room: Room, card: Card, next: ReturnType<typeof nextContent>, closed: boolean, op: string): Promise<AcceptedWrite> => {
    const content = editContentOf(card, next, closed)
    const sent: AcceptedWrite = { editId: await h.run({ kind: 'content', channel: room.roomId, content }, op), shown: content['m.new_content'] }
    writes.accept(lineOf(room, card.eventId), sent)
    return sent
  }
  // The server's instant of an accepted edit (out of its turn: the next write does not wait for it).
  const instantOf = async (room: Room, sent: AcceptedWrite): Promise<number> => {
    const at = await h.instantOf(room, sent.editId)
    sent.at = at
    return at
  }

  // An edit of the request: only the request changes (the original options and `needed`, and the close as it is).
  const writeEdit = async (room: Room, eventId: string, text: string | undefined, rich: RichDoc | undefined, blocks: ApprovalBlocks): Promise<ApiMessage> => {
    const { card, sent } = await writes.run(lineOf(room, eventId), async () => {
      const { ev, raw } = await h.messageById(room, eventId)
      h.owned(ev)
      // A structured card has its own write.
      if (!ev.isDecryptionFailure() && ev.getOriginalContent().msgtype === CARD_MSGTYPE) throw new WriteError('not_editable')
      const card = await cardOf(room, eventId, ev, raw)
      const next = nextContent(card.shown, text, rich, blocks)
      checkCard(card, next)
      return { card, sent: await send(room, card, next, approvalClosed(card.shown), 'approval-edit') }
    })
    return messageOf(room, card, sent.shown, await instantOf(room, sent))
  }

  // A settle whose read or seal failed: the close answers upstream_failed (the watch keeps trying).
  const settled = async (...args: Parameters<ApprovalWatch['settle']>): Promise<Settled> => {
    const out = await deps.watch.settle(...args)
    if (out.outcome === 'retry') throw new WriteError('upstream_failed')
    return out
  }

  // The request, checked and built; its send is the only effect.
  const prepare = async (conversation: string, req: ApprovalRequest): Promise<PreparedRequest> => {
    const options = approvalOptionsOf(req.options)
    // With blocks the text is their fallback, which may be empty.
    const { blocks } = req
    if (blocks === undefined && req.text.trim() === '') throw new WriteError('invalid_argument')
    const { needed } = req
    if (needed !== undefined && !neededValid(needed)) throw new WriteError('invalid_argument')
    const named = req.answerers !== undefined ? answerersOf(req.answerers, needed) : undefined
    const asked = req.mentions ?? []
    if (asked.length > MENTIONS_MAX || new Set(asked).size !== asked.length) throw new WriteError('invalid_argument')
    const room = h.joined(conversation)
    const asMentioned = asked.map((t) => brandUserId(resolver.userOf(t)))
    // The people named are mentioned too, after the ones the agent asked for.
    const answererIds = named !== undefined ? await answererIdsOf(room, named) : undefined
    const answerers: UserId[] | undefined = answererIds?.map(brandUserId)
    // Nothing is queued for a request that could not be closed.
    checkClosing(req.text, blocks, options, needed, answerers)
    const rich = blocks === undefined ? req.rich : undefined
    const mentions = [...asMentioned]
    const tokens = [...asked]
    for (const [i, id] of (answerers ?? []).entries()) {
      if (mentions.includes(id)) continue
      mentions.push(id)
      tokens.push(named?.[i] as string)
    }
    let thread: string | undefined
    let threadTs: string | undefined
    if (req.inPlaceOf !== undefined) {
      thread = await h.threadOf(room, req.inPlaceOf)
      if (thread !== undefined) {
        await h.messageById(room, thread)
        threadTs = await resolver.tsOfRelated(room, thread)
        if (threadTs === undefined) throw new ReadError('message_not_found')
      }
    } else if (req.thread !== undefined) {
      thread = await h.threadRoot(room, req.thread)
      threadTs = await resolver.tsOfRelated(room, thread)
    }
    const content = buildApprovalContent(req.text, rich, options, mentions, thread, needed, answerers, blocks)
    const send = async (): Promise<ApiMessage> => {
      const eventId = await h.run({ kind: 'content', channel: room.roomId, content, ...(thread !== undefined && { thread }) }, 'approval')
      const id = await h.acceptedTs(room, eventId)
      const token = resolver.tokenOfRoom(room.roomId)
      await deps.watch.track(
        { conversation: token, id, options, ...(needed !== undefined && { needed }), ...(answererIds !== undefined && { named: true as const, answererIds }) },
        { roomId: room.roomId, eventId },
      )
      return {
        id,
        conversation: token,
        author: resolver.tokenOfPerson(h.me()),
        text: req.text,
        ...(rich !== undefined && { rich: rich as unknown as ApiRich }),
        ...(blocks !== undefined && { blocks: cardBlocksView(blocks) }),
        ...(threadTs !== undefined && { thread: threadTs }),
        mentionsMe: false,
        ...(tokens.length > 0 && { mentions: tokens }),
        reactions: [],
        approval: {
          ...(needed !== undefined ? { options: optionsView(options), needed, answers: [], state: 'open' as const } : { options: optionsView(options), state: 'open' as const }),
          ...(named !== undefined && { answerers: named }),
        },
      }
    }
    return { send }
  }

  const facade: ApprovalFacade = {
    request: async (conversation, req) => (await prepare(conversation, req)).send(),

    prepare,

    // The agent's close never hides a valid answer: read before the write, and once more after it.
    async close(conversation, ts, text, rich, blocks) {
      const room = h.joined(conversation)
      const card = await cardAt(room, ts)
      const tracked: TrackedCard = {
        conversation: resolver.tokenOfRoom(room.roomId),
        id: ts,
        options: card.options,
        ...(card.needed !== undefined && { needed: card.needed }),
        ...(card.answerers !== undefined && { named: true as const, answererIds: card.answerers }),
      }
      const where = { roomId: room.roomId, eventId: card.eventId }
      // No write of this call: the request as it is after the answer check, an edit that completed meanwhile
      // included.
      const asItIs = async (out: Settled): Promise<ApiMessage> => {
        const now = await cardAt(room, ts)
        return messageOf(room, now, now.shown, undefined, out.reading?.state)
      }
      // Already closed: no write; an answer up to the close that was never reported goes out now.
      if (approvalClosed(card.shown)) return asItIs(await settled(tracked, where))
      const before = await settled(tracked, where)
      // A decided answer was there (with `needed`: all the answers, read): the event went out and the seal is
      // the close (no second close).
      if (before.outcome === 'answered') return asItIs(before)
      // Read again in its turn: an edit that completed during the answer check is what the close keeps.
      const written = await writes.run(lineOf(room, card.eventId), async () => {
        const current = await cardAt(room, ts)
        if (approvalClosed(current.shown)) return undefined
        const next = nextContent(current.shown, text, rich, blocks)
        // Only new content can be too large: the request as it is always closes.
        if (text !== undefined || blocks !== undefined) checkCard(current, next)
        return { card: current, sent: await send(room, current, next, true, 'approval-close') }
      })
      if (written === undefined) return asItIs(await settled(tracked, where))
      const closedAt = await instantOf(room, written.sent)
      const after = await deps.watch.settle(tracked, where, closedAt)
      return messageOf(room, written.card, written.sent.shown, closedAt, after.reading?.state)
    },

    async edit(conversation, ts, req) {
      const room = h.joined(conversation)
      return writeEdit(room, await resolver.eventOf(room, ts), req.text, req.rich, req.blocks)
    },

    async state(conversation, ts) {
      const room = h.joined(conversation)
      const card = await cardAt(room, ts)
      return {
        conversation: resolver.tokenOfRoom(room.roomId),
        id: ts,
        approval: await approvalOf(room.roomId, card.eventId, card.options, true, card.needed, card.answerers),
      }
    },
  }

  return {
    facade,
    async answerersOf(roomId, eventId) {
      const room = client.getRoom(roomId)
      if (room === null) throw new WriteError('not_member')
      const ev = await h.loadEvent(room, eventId)
      // Not fetched (loadEvent's null is any failed read of the server): tried again later.
      if (ev === null) throw new ReadError('message_not_found')
      if (ev.isRedacted()) throw new CardListGoneError()
      // Not decrypted yet (a failure, or not tried): tried again later.
      if (ev.isDecryptionFailure() || (ev.isEncrypted() && ev.getClearContent() === null)) throw new ReadError('message_not_found')
      // The ORIGINAL content: an edit never changes the list.
      const list = readApprovalAnswerers(ev.getOriginalContent())
      if (!Array.isArray(list)) throw new CardListGoneError()
      return list
    },
    // The text only: the request keeps its blocks.
    editCard: (room, eventId, text, rich) => writeEdit(room, eventId, text, rich, undefined),
    async seal(roomId, eventId) {
      const room = client.getRoom(roomId)
      if (room === null || room.getMyMembership() !== 'join') throw new WriteError('not_member')
      const sent = await writes.run(lineOf(room, eventId), async () => {
        const loaded = await h.loadWithRaw(room, eventId)
        if (loaded === null || loaded.ev.isRedacted()) throw new ReadError('message_not_found')
        const card = await cardOf(room, eventId, loaded.ev, loaded.raw)
        // Never checked for size: a request that could not be sealed would keep accepting answers.
        return approvalClosed(card.shown) ? undefined : send(room, card, nextContent(card.shown, undefined, undefined, undefined), true, 'approval-close')
      })
      if (sent !== undefined) await instantOf(room, sent)
    },
    approvalOf,
  }
}

// ── The watch ───────────────────────────────────────────────────────────────────────────────────────
export const APPROVALS_FILE = 'approvals.json'
// The waits between attempts of a seal (or of a read) that failed; the last one repeats.
export const RETRY_MS = [2_000, 5_000, 15_000, 60_000] as const
// A deciding answer that cannot be read: read again at this pace too, besides its key's arrival.
export const DECRYPT_RECHECK_MS = 60_000
// A card whose message cannot be found is given this many attempts before it leaves the file.
export const LOCATE_ATTEMPTS = 5

// What the file keeps: API tokens and the options, never a protocol id. A card that declares `needed`
// (ADR-104) also keeps it, and the answers already emitted (person token + instant).
export interface TrackedCard {
  conversation: string
  id: string
  options: ApprovalOption[]
  needed?: number
  // The card names who may answer it. The file says only that; who they are is read from the card.
  named?: true
  // Those people's account ids, read from the card's original content: in memory only, never in the file.
  answererIds?: string[]
}

export interface EmittedAnswer {
  by: string
  at: number
}

export type SetTimer = (fn: () => void, ms: number) => () => void
const realTimer: SetTimer = (fn, ms) => {
  const t = setTimeout(fn, ms)
  t.unref()
  return () => clearTimeout(t)
}

export interface WatchDeps {
  file: string
  reader: CardReader
  // The card's room and event; null when the card is gone for good (the conversation left, or the message
  // not found). Thrown errors are transient.
  locate(card: TrackedCard): Promise<{ roomId: string; eventId: string } | null>
  seal(roomId: string, eventId: string): Promise<void>
  // The account ids a card's original content names as the only ones who may answer it. A CardListGoneError
  // drops the card (removed, or its original content has no valid list); any other thrown error is tried
  // again later. Absent → a card that names who may answer is never read.
  answerers?(roomId: string, eventId: string): Promise<string[]>
  personToken(userId: string): string
  emit(event: ApiEvent): void
  log: Log
  setTimer?: SetTimer
}

// What the last read of a card concluded: open (nothing counts yet); waiting (a deciding answer cannot be
// read yet); answered (the event went out — sealed when it was open); closed (closed with no valid answer);
// retry (a read or the seal failed, tried again later); gone (the card left the watch for good).
export type Outcome = 'open' | 'waiting' | 'answered' | 'closed' | 'retry' | 'gone'
export interface Settled {
  outcome: Outcome
  reading?: CardReading
}

interface Watched extends TrackedCard {
  roomId?: string
  eventId?: string
  running: boolean
  again: boolean
  attempts: number
  locateMisses: number
  // The server's instant of the agent's own close, when this run wrote it.
  closedAt?: number
  // ADR-104: the answers of a card with `needed` whose event went out (this run or, from the file, earlier).
  emitted: EmittedAnswer[]
  current?: Promise<void>
  last?: Settled
  cancel?: () => void
  decryptListeners: Map<MatrixEvent, () => void>
}

const keyOf = (c: TrackedCard): string => `${c.conversation} ${c.id}`
const answerKeyOf = (c: TrackedCard, a: EmittedAnswer): string => `${keyOf(c)} ${a.by} ${a.at}`
const watchedOf = (card: TrackedCard, where?: { roomId: string; eventId: string }, emitted: EmittedAnswer[] = []): Watched => ({
  ...card,
  ...where,
  emitted,
  running: false,
  again: false,
  attempts: 0,
  locateMisses: 0,
  decryptListeners: new Map(),
})

export class ApprovalWatch {
  private readonly cards = new Map<string, Watched>()
  private readonly byEvent = new Map<string, Watched>()
  // Answer event id → its card (a removal of an answer names only the answer).
  private readonly byAnswer = new Map<string, Watched>()
  private readonly logged = new Set<string>()
  // Cards whose event went out in this run (kept past the card leaving the watch: never twice per run).
  private readonly emitted = new Set<string>()
  // ADR-104: the same per answer of a card with `needed` (card, person token, instant), with the file's.
  private readonly emittedAnswers = new Set<string>()
  private saving: Promise<void> = Promise.resolve()
  private readonly setTimer: SetTimer
  private stopped = false

  constructor(private readonly deps: WatchDeps) {
    this.setTimer = deps.setTimer ?? realTimer
  }

  // The open cards of earlier runs (a file that cannot be read is an empty watch, with a log line).
  async load(): Promise<void> {
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(this.deps.file, 'utf8'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.deps.log({ evt: 'approvals-file-unreadable' })
      return
    }
    const list = isRecord(raw) && Array.isArray(raw.cards) ? raw.cards : []
    for (const item of list) {
      if (!isRecord(item) || typeof item.conversation !== 'string' || typeof item.id !== 'string') continue
      const options = readApprovalOptions({ [APPROVAL_MSGTYPE]: { options: item.options } })
      if (options === undefined) continue
      // ADR-104: an invalid `needed` drops the entry like invalid options; a malformed `emitted` is empty.
      if ('needed' in item && !neededValid(item.needed)) continue
      const needed = neededValid(item.needed) ? item.needed : undefined
      // A card that names who may answer it: `named: true`. Any other value under `named` drops the entry.
      if ('named' in item && item.named !== true) continue
      const named = item.named === true
      const emitted = needed !== undefined && Array.isArray(item.emitted) && item.emitted.every((e) => isRecord(e) && typeof e.by === 'string' && typeof e.at === 'number')
        ? (item.emitted as EmittedAnswer[]).map(({ by, at }) => ({ by, at }))
        : []
      const card = watchedOf(
        { conversation: item.conversation, id: item.id, options, ...(needed !== undefined && { needed }), ...(named && { named: true as const }) },
        undefined,
        emitted,
      )
      for (const a of emitted) this.emittedAnswers.add(answerKeyOf(card, a))
      this.cards.set(keyOf(card), card)
    }
    if (this.cards.size > 0) this.deps.log({ evt: 'approvals-loaded', count: this.cards.size })
  }

  get size(): number {
    return this.cards.size
  }

  // A card just sent: kept (on disk before the answer of the send) and read once — an answer may have
  // come before the watch knew the card.
  async track(card: TrackedCard, where: { roomId: string; eventId: string }): Promise<void> {
    const watched = watchedOf(card, where)
    const previous = this.cards.get(keyOf(card))
    if (previous !== undefined) this.watchDecryptions(previous, [])
    this.cards.set(keyOf(card), watched)
    this.byEvent.set(where.eventId, watched)
    await this.persist()
    void this.check(watched)
  }

  // Read the card now and say what it concluded (the agent's close, before and after its write). A card
  // the watch does not hold (sent by an earlier run whose file was lost) is taken in for the read.
  // `closedAt`: the server's instant of the close this run just wrote.
  async settle(card: TrackedCard, where: { roomId: string; eventId: string }, closedAt?: number): Promise<Settled> {
    let watched = this.byEvent.get(where.eventId) ?? this.cards.get(keyOf(card))
    if (watched === undefined) {
      watched = watchedOf(card, where)
      this.cards.set(keyOf(card), watched)
      this.byEvent.set(where.eventId, watched)
    }
    if (closedAt !== undefined) watched.closedAt = closedAt
    // The caller read the card: its list, when the watch has not read it yet.
    if (watched.answererIds === undefined && card.answererIds !== undefined) watched.answererIds = card.answererIds
    watched.last = undefined
    await this.check(watched, true)
    return watched.last ?? { outcome: 'gone' }
  }

  // The boot and a sync that comes back: every open card is read again.
  recheckAll(): void {
    for (const card of this.cards.values()) void this.check(card)
  }

  // A live event (from the timeline, or a decryption): an answer to a watched card, or the removal of a
  // known answer, reads that card again.
  noteEvent(ev: MatrixEvent): void {
    const wire = ev.getWireContent() as Record<string, unknown>
    const rel = wire['m.relates_to'] as { rel_type?: unknown; event_id?: unknown } | undefined
    if (rel?.rel_type === RESPONSE_REL_TYPE && typeof rel.event_id === 'string') {
      const card = this.byEvent.get(rel.event_id)
      if (card !== undefined) void this.check(card)
      return
    }
    const redacts = ev.getType() === 'm.room.redaction' ? ((ev.event as { redacts?: unknown }).redacts ?? ev.getContent<{ redacts?: unknown }>().redacts) : undefined
    if (typeof redacts === 'string') {
      const card = this.byAnswer.get(redacts)
      if (card !== undefined) void this.check(card)
    }
  }

  // No more reads or timers; resolves once the file has the last set (the lock is released after it).
  stop(): Promise<void> {
    this.stopped = true
    for (const card of this.cards.values()) {
      card.cancel?.()
      this.watchDecryptions(card, [])
    }
    return this.saved()
  }

  // The pending writes of the file, settled.
  saved(): Promise<void> {
    return this.saving
  }

  // One card read at a time; a touch during a read reads it once more after (the promise settles after
  // that last read). `fresh`: a read that must start after this call, even if one is under way.
  private check(card: Watched, fresh = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (card.running && card.current !== undefined) {
      card.again = true
      if (!fresh) return card.current
    }
    if (card.running) return card.current ?? Promise.resolve()
    card.running = true
    card.cancel?.()
    card.cancel = undefined
    card.current = (async () => {
      try {
        do {
          card.again = false
          await this.once(card)
        } while (card.again && !this.stopped && this.cards.get(keyOf(card)) === card)
      } finally {
        card.running = false
      }
    })()
    return card.current
  }

  private later(card: Watched, ms: number): void {
    if (this.stopped || this.cards.get(keyOf(card)) !== card) return
    card.cancel?.()
    card.cancel = this.setTimer(() => {
      card.cancel = undefined
      void this.check(card)
    }, ms)
  }

  private retry(card: Watched): void {
    const ms = RETRY_MS[Math.min(card.attempts, RETRY_MS.length - 1)] as number
    card.attempts += 1
    this.later(card, ms)
  }

  private watchDecryptions(card: Watched, pending: readonly MatrixEvent[]): void {
    for (const [ev, listener] of card.decryptListeners) {
      if (pending.includes(ev)) continue
      ev.off(MatrixEventEvent.Decrypted, listener)
      card.decryptListeners.delete(ev)
    }
    if (this.stopped || this.cards.get(keyOf(card)) !== card) return
    for (const ev of pending) {
      if (card.decryptListeners.has(ev)) continue
      // The key may have arrived between reading the event and subscribing.
      if (!unreadable(ev)) {
        void this.check(card)
        continue
      }
      const listener = (): void => {
        card.decryptListeners.delete(ev)
        void this.check(card)
      }
      card.decryptListeners.set(ev, listener)
      ev.once(MatrixEventEvent.Decrypted, listener)
    }
  }

  private async once(card: Watched): Promise<void> {
    const { log } = this.deps
    if (card.roomId === undefined || card.eventId === undefined) {
      let where: { roomId: string; eventId: string } | null
      try {
        where = await this.deps.locate(card)
      } catch {
        log({ evt: 'approval-check-failed', stage: 'locate' })
        card.last = { outcome: 'retry' }
        return this.retry(card)
      }
      if (where === null) {
        card.locateMisses += 1
        card.last = { outcome: 'retry' }
        if (card.locateMisses < LOCATE_ATTEMPTS) return this.retry(card)
        log({ evt: 'approval-card-gone' })
        card.last = { outcome: 'gone' }
        return this.drop(card)
      }
      card.roomId = where.roomId
      card.eventId = where.eventId
      this.byEvent.set(where.eventId, card)
    }
    if (card.named === true && card.answererIds === undefined) {
      // Who may answer is read from the card itself before anything is judged; until it can be, the card is
      // not read at all (never as a card without a list).
      try {
        if (this.deps.answerers === undefined) throw new Error('no reader of the card')
        card.answererIds = await this.deps.answerers(card.roomId, card.eventId)
      } catch (err) {
        if (err instanceof CardListGoneError) {
          log({ evt: 'approval-card-gone', stage: 'answerers' })
          card.last = { outcome: 'gone' }
          return this.drop(card)
        }
        log({ evt: 'approval-check-failed', stage: 'answerers' })
        card.last = { outcome: 'retry' }
        return this.retry(card)
      }
    }
    let reading: CardReading
    try {
      reading = await this.deps.reader.read(card.roomId, card.eventId, card.options, {
        fresh: true,
        ...(card.closedAt !== undefined && { closedAt: card.closedAt }),
        ...(card.needed !== undefined && { needed: card.needed }),
        ...(card.answererIds !== undefined && { answerers: card.answererIds }),
      })
    } catch {
      log({ evt: 'approval-check-failed', stage: 'read' })
      card.last = { outcome: 'retry' }
      return this.retry(card)
    }
    this.watchDecryptions(card, reading.pendings ?? (reading.pending === undefined ? [] : [reading.pending]))
    for (const id of reading.answerIds) this.byAnswer.set(id, card)
    for (const { eventId, reason } of reading.ignored) {
      if (this.logged.has(eventId)) continue
      this.logged.add(eventId)
      log({ evt: 'approval-answer-ignored', reason })
    }
    const state = reading.state
    if (state.kind === 'multi') return this.onceMulti(card, reading, state)
    if (state.kind !== 'answered') {
      // Closed with no valid answer up to the close: nothing more to watch.
      if (reading.closedAt !== undefined) {
        card.last = { outcome: 'closed', reading }
        return this.drop(card)
      }
      card.last = { outcome: 'open', reading }
      return
    }
    if (state.option === undefined) {
      // Item 7: who and when are known, the option is not — wait for the key before the event, closed or not.
      card.last = { outcome: 'waiting', reading }
      return this.later(card, DECRYPT_RECHECK_MS)
    }
    if (!this.emitted.has(keyOf(card))) {
      this.emitted.add(keyOf(card))
      log({ evt: 'approval-answered' })
      this.deps.emit({
        type: 'approval.answered',
        conversation: card.conversation,
        id: card.id,
        option: state.option,
        by: this.deps.personToken(state.by),
        at: state.at as unknown as number,
      })
    }
    // Already closed (by the agent, or by the seal of an earlier run): the event was all that was missing.
    if (reading.closedAt !== undefined) {
      card.last = { outcome: 'answered', reading }
      return this.drop(card)
    }
    await this.sealOf(card, reading)
  }

  // ADR-104: a card that declares `needed`. One event per answer that counts and is read, not out yet, in
  // the server's order, then the file (emit, then write: a stop between them repeats the event). `count`
  // (I1) is the number of answers that count and are read, up to that event in this reading: the event
  // whose `count` equals `needed` is the last. The seal only with `needed` answers read; an answer that
  // cannot be read holds it, and its event goes out when it decrypts. A removed answer only reads again.
  private async onceMulti(card: Watched, reading: CardReading, state: Extract<ApprovalState, { kind: 'multi' }>): Promise<void> {
    const counted = reading.counted ?? []
    const read = counted.filter((a) => a.option !== undefined)
    const news: Array<{ answer: (typeof read)[number]; key: EmittedAnswer }> = []
    let count = 0
    for (const a of read) {
      const key = { by: this.deps.personToken(a.by), at: a.at }
      if (this.emittedAnswers.has(answerKeyOf(card, key))) count += 1
      else news.push({ answer: a, key })
    }
    for (const { answer, key } of news) {
      count += 1
      this.emittedAnswers.add(answerKeyOf(card, key))
      card.emitted.push(key)
      this.deps.log({ evt: 'approval-answered', count, needed: state.needed })
      this.deps.emit({
        type: 'approval.answered',
        conversation: card.conversation,
        id: card.id,
        option: answer.option as string,
        by: key.by,
        at: key.at,
        count,
        needed: state.needed,
      })
    }
    if (news.length > 0) void this.persist()
    const pendings = reading.pendings ?? []
    if (pendings.length > 0) {
      // Who and when are known, the option is not: wait for each key, closed or not (as item 7).
      card.last = { outcome: 'waiting', reading }
      return this.later(card, DECRYPT_RECHECK_MS)
    }
    if (read.length >= state.needed) {
      if (reading.closedAt !== undefined) {
        card.last = { outcome: 'answered', reading }
        return this.drop(card)
      }
      return this.sealOf(card, reading)
    }
    if (reading.closedAt !== undefined) {
      // Closed short of `needed`: what counted up to the close went out; nothing more to watch.
      card.last = { outcome: 'closed', reading }
      return this.drop(card)
    }
    card.last = { outcome: 'open', reading }
  }

  // The seal of a card whose answer(s) went out: the close write, tried again on failure.
  private async sealOf(card: Watched, reading: CardReading): Promise<void> {
    const { log } = this.deps
    if (card.roomId === undefined || card.eventId === undefined) return
    try {
      await this.deps.seal(card.roomId, card.eventId)
      card.last = { outcome: 'answered', reading }
      this.drop(card)
    } catch (err) {
      // Gone for good: the card leaves the watch. Anything else is tried again; the event stands.
      const code = err instanceof WriteError || err instanceof ReadError ? err.code : undefined
      if (code === 'not_member' || code === 'message_not_found' || code === 'not_approval' || code === 'not_own_message') {
        log({ evt: 'approval-seal-dropped', code })
        card.last = { outcome: 'gone', reading }
        return this.drop(card)
      }
      card.last = { outcome: 'retry', reading }
      if (code === 'revoked' || code === 'unavailable') return
      log({ evt: 'approval-seal-failed', attempt: card.attempts + 1, ...(code !== undefined && { code }) })
      this.retry(card)
    }
  }

  private drop(card: Watched): void {
    if (this.cards.get(keyOf(card)) !== card) return
    card.cancel?.()
    this.watchDecryptions(card, [])
    this.cards.delete(keyOf(card))
    if (card.eventId !== undefined) this.byEvent.delete(card.eventId)
    for (const [id, c] of this.byAnswer) if (c === card) this.byAnswer.delete(id)
    void this.persist()
  }

  // Writes are chained (writeJsonAtomic's temp name is per process); each one writes the latest set.
  private persist(): Promise<void> {
    this.saving = this.saving
      .then(() =>
        writeJsonAtomic(this.deps.file, {
          cards: [...this.cards.values()].map(({ conversation, id, options, needed, named, emitted }) => ({
            conversation,
            id,
            options,
            ...(needed !== undefined && { needed, emitted: emitted.map(({ by, at }) => ({ by, at })) }),
            ...(named === true && { named }),
          })),
        }),
      )
      .catch(() => this.deps.log({ evt: 'approvals-file-error' }))
    return this.saving
  }
}

// The watch's `locate` over the read side's reverse lookups: the token of a conversation the agent left,
// or a ts that names no message, is a card gone.
export function locateWith(resolver: Resolver): WatchDeps['locate'] {
  return async (card) => {
    let room: Room
    try {
      room = resolver.roomAnyOf(card.conversation)
    } catch {
      return null
    }
    if (room.getMyMembership() !== 'join') return null
    try {
      return { roomId: room.roomId, eventId: await resolver.eventOf(room, card.id) }
    } catch (err) {
      if (err instanceof ReadError) return null
      throw err
    }
  }
}
