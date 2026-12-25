import type { MatrixClient } from 'matrix-js-sdk'
import type { CardBlock } from '@tayet/shared'
import { brandUserId, buildCardContent, buildCardEditContent, CARD_MAX_BLOCKS, CARD_MAX_BYTES, CARD_MSGTYPE, cardBlocksWire, cardFallbackText, checkCardEdit, type CardProblem } from '@tayet/shared/internal'
import type { ApiCardAccepted, ApiCardStatus, ApiMessage } from '../api/contract'
import { anchoredOutcomeOf, type AnchoredOutcome, type AnchoredScheduler } from './anchored'
import { cardBlocksOf, cardBlocksView, cardInputPath } from './card-blocks'
import type { ReadFacade } from './read'
import { MENTIONS_MAX, WriteError, writeHelpers, type WriteDeps } from './write'

export interface CardWrite {
  blocks: CardBlock[]
  text: string
}

export interface CardFacade {
  create(conversation: string, req: CardWrite & { thread?: string; mentions?: string[] }): Promise<ApiMessage>
  replace(conversation: string, ts: string, req: CardWrite): Promise<ApiCardAccepted>
  get(conversation: string, ts: string): Promise<ApiCardStatus>
}

export class CardWriteError extends Error {
  constructor(readonly problem: CardProblem) {
    super(problem.code)
    this.name = 'CardWriteError'
  }
}

// The target of a message's future edit has the same length as this placeholder.
export const CARD_EDIT_TARGET = '$' + 'x'.repeat(43)

// A problem of a built edit as the API names it: an invalid block by the caller's path.
export function cardProblemError(problem: CardProblem): CardWriteError {
  return new CardWriteError(problem.code === 'invalid' ? { ...problem, path: cardInputPath(problem.path) } : problem)
}

function checkWrite({ text, blocks }: CardWrite, eventId = CARD_EDIT_TARGET): void {
  const problem = checkCardEdit(buildCardEditContent(text, blocks, eventId))
  if (problem !== undefined) throw cardProblemError(problem)
}

export function cardWriteOf(raw: unknown, markdown: boolean, text?: string): CardWrite {
  const result = cardBlocksOf(raw, markdown)
  if ('problem' in result) throw new CardWriteError(result.problem)
  const write = { blocks: result.blocks, text: text ?? cardFallbackText(result.blocks) }
  checkWrite(write)
  return write
}

// The same write from blocks already in the domain's form (the Slack layer's), checked by the same validator as
// they are stored. Without `text`, the generated fallback. A list over the block limit that is over the byte
// ceiling too answers the ceiling: a long text split into many sections is too large, not invalid.
export function cardWriteOfBlocks(blocks: CardBlock[], text?: string): CardWrite {
  if (blocks.length > CARD_MAX_BLOCKS) {
    const bytes = Buffer.byteLength(JSON.stringify(cardBlocksWire(blocks)))
    if (bytes > CARD_MAX_BYTES) throw new CardWriteError({ code: 'too_large', bytes, max: CARD_MAX_BYTES })
  }
  const write = { blocks, text: text ?? cardFallbackText(blocks) }
  checkWrite(write)
  return write
}

// A text as a card's fallback: cut at the fallback's limit, as the generated one is.
export const cutFallback = (text: string): string => cardFallbackText([{ kind: 'header', text }])

// Whether the generated fallback of these blocks is cut: once every ellipsis of theirs is another character of
// the same size, only the cut can end the text in one.
export const fallbackIsCut = (blocks: readonly CardBlock[]): boolean =>
  cardFallbackText(JSON.parse(JSON.stringify(blocks).replaceAll('…', '⋯')) as CardBlock[]).endsWith('…')

// The blocks of an approval write, converted. Their size is checked by the approval core, on the largest
// content the request can become.
export function approvalBlocksOf(raw: unknown, markdown: boolean): CardBlock[] {
  const result = cardBlocksOf(raw, markdown)
  if ('problem' in result) throw new CardWriteError(result.problem)
  return result.blocks
}

// The text an approval write with blocks and without its own text takes.
export const approvalFallbackOf = (blocks: readonly CardBlock[]): string => cardFallbackText(blocks)

interface CardDeps extends WriteDeps {
  client: WriteDeps['client'] & Pick<MatrixClient, 'getRoom'>
  read: Pick<ReadFacade, 'message'>
  scheduler: AnchoredScheduler
}

const keyOf = (roomId: string, eventId: string): string => roomId + '\0' + eventId

export function createCardCore(deps: CardDeps): { facade: CardFacade; dropFor: (roomId: string, eventId: string) => void } {
  const { client, log, read, resolver, scheduler } = deps
  const h = writeHelpers(deps)
  const ownCard = async (conversation: string, ts: string) => {
    const room = h.joined(conversation)
    const { ev, eventId } = await h.messageAt(room, ts)
    h.owned(ev)
    if (ev.isDecryptionFailure() || ev.getOriginalContent().msgtype !== CARD_MSGTYPE) throw new WriteError('not_card')
    return { room, eventId }
  }

  // A successful removal can invalidate the writer's snapshot while its target lookup is in flight.
  let active: { key: string; removed: boolean } | undefined
  const removed = (): AnchoredOutcome => {
    log({ evt: 'card-dropped', reason: 'removed' })
    return { kind: 'ok' }
  }
  const lane = scheduler.lane<CardWrite>('card', async (key, version): Promise<AnchoredOutcome> => {
    const separator = key.indexOf('\0')
    const roomId = key.slice(0, separator)
    const eventId = key.slice(separator + 1)
    const room = client.getRoom(roomId)
    if (room === null || room.getMyMembership() !== 'join') return { kind: 'not-member' }
    const flight = { key, removed: false }
    active = flight
    try {
      const loaded = await h.loadWithRaw(room, eventId)
      const marked = loaded !== null && (loaded.ev.isRedacted() || loaded.ev.localRedactionEvent() !== null)
      if (flight.removed || marked || room.getPendingEvents().some((ev) => ev.isRedaction() && ev.getAssociatedId() === eventId)) return removed()
      if (loaded === null) return { kind: 'failed' }
      const content = buildCardEditContent(version.text, version.blocks, eventId)
      const result = await h.enqueue({ kind: 'card', channel: roomId, content })
      return flight.removed ? removed() : anchoredOutcomeOf(result)
    } finally {
      active = undefined
    }
  })

  const facade: CardFacade = {
    async create(conversation, req) {
      checkWrite(req)
      const asked = req.mentions ?? []
      if (asked.length > MENTIONS_MAX || new Set(asked).size !== asked.length) throw new WriteError('invalid_argument')
      const room = h.joined(conversation)
      const mentions = asked.map((token) => brandUserId(resolver.userOf(token)))
      let thread: string | undefined
      let threadTs: string | undefined
      if (req.thread !== undefined) {
        thread = await h.threadRoot(room, req.thread)
        threadTs = await resolver.tsOfRelated(room, thread)
      }
      const content = buildCardContent(req.text, req.blocks, { mentions, thread })
      const eventId = await h.run({ kind: 'content', channel: room.roomId, content, ...(thread !== undefined && { thread }) }, 'card')
      return {
        id: await h.acceptedTs(room, eventId),
        conversation: resolver.tokenOfRoom(room.roomId),
        author: resolver.tokenOfPerson(h.me()),
        text: req.text,
        blocks: cardBlocksView(req.blocks),
        ...(threadTs !== undefined && { thread: threadTs }),
        mentionsMe: false,
        ...(asked.length > 0 && { mentions: asked }),
        reactions: [],
      }
    },
    async replace(conversation, ts, req) {
      checkWrite(req)
      const { room, eventId } = await ownCard(conversation, ts)
      if (Buffer.byteLength(JSON.stringify(eventId)) !== CARD_EDIT_TARGET.length + 2) checkWrite(req, eventId)
      lane.schedule(keyOf(room.roomId, eventId), req)
      return { conversation, id: ts, pending: true }
    },
    async get(conversation, ts) {
      const { room, eventId } = await ownCard(conversation, ts)
      const message = await read.message(conversation, ts)
      return { message, pending: lane.pending(keyOf(room.roomId, eventId)) }
    },
  }
  return {
    facade,
    dropFor(roomId, eventId) {
      const key = keyOf(roomId, eventId)
      if (active?.key === key) active.removed = true
      lane.drop(key)
    },
  }
}
