// chat.postMessage / update / delete (PLANO-AGENTES §0.3.12 items 4, 7, 11; §0.3.17, A3-4).
// - `text` (mrkdwn unless `mrkdwn: false`) → the product's rich text + mentions (slack/mrkdwn.ts); with no
//   `text`, `blocks` are flattened (slack/blocks.ts), their warnings in `response_metadata.warnings`. With a
//   `markdown` block among the `blocks`, the blocks are the content and the `text` is ignored.
//   `markdown_text` is read as a single `markdown` block; with a non-empty `text` or with `blocks` in the same
//   call → `markdown_text_conflict`, nothing sent. Nothing left → `no_text`.
// - STRUCTURED blocks (slack/card-blocks.ts `isStructured`; with the cards facade, and the approval facade too for
//   a call with `actions`) are not flattened: the call becomes a card — or a request with blocks, when it has
//   buttons — and `text` is only its fallback (generated from the blocks when the call has none), cut at the
//   fallback's limit with `message_truncated`. A bad block → `invalid_blocks`; over the size ceiling →
//   `msg_blocks_too_long`. The rest of this comment says "card" for the approval card.
// - chat.update of a structured card replaces its whole content: with the blocks of a structured call, or with
//   the call's text in sections. A text message never becomes a card: a structured call edits it as a text, with
//   the warning `card_on_text_message`. A request takes the call's blocks in the one edit, or loses the ones it had.
//   A message whose kind could not be read is not edited: the read's error is the answer.
// - The warnings name what the app sent: one the edge would withhold is `internal_error` before any effect.
// - An `actions` block (A3-4, with the approval facade): chat.postMessage sends an approval card
//   (slack/actions.ts) — read even when there is `text`, which is then the request; with no `text`, the
//   request is the other blocks flattened. The card's `action_id`/`block_id`/`value` go to the layer's file
//   (slack/cards.ts) before the answer. Preflight before any effect: the card's probe (request + options) and
//   the content scan of every `action_id`, `value` and `block_id`. Without the facade, `actions` is dropped
//   with `blocks_unsupported:actions`, as before.
// - Who may answer the card (with the facade, on a call that has a card): `event_payload.approvers` of a
//   `metadata` whose `event_type` is `approval` (or `slack_approval`), read by slack/actions.ts `readApprovers`.
//   The list goes to the facade as the request's `answerers`; the core checks who they are (a person joined
//   to the conversation now) before anything is sent. No list → any person answers. On a call with no card the
//   metadata is ignored. No other field of the metadata is read.
// - chat.update on one of the agent's own cards, no `actions` block: the request is edited (the core keeps
//   the close as it is), then the card is closed when it is still open (after the automatic seal, it is only
//   the edit). The response_url (slack/router.ts) takes this same path.
// - chat.update with an `actions` block (with the facade), on one of the agent's own cards:
//   - the card is open (no valid answer) and the buttons give the same options (id, label and style, in
//     order): the request is edited and the card stays open; the card's entry in the layer's file takes the
//     new `action_id`/`block_id`/`value`;
//   - otherwise (answered, closed, or other options): the card is closed if still open (the core's close,
//     which never hides an answer) and a NEW card is posted with the call's request and buttons, in the same
//     place (the live card's thread, or the root), its entry in the file before the answer. The old card is not
//     edited.
//   - The first card's `ts` (the chain's origin) then stands for the live card (slack/cards.ts aliases):
//     chat.update and the response_url on the origin or on any card of the chain act on the live card;
//     chat.update answers the `ts` the app passed, with the live card in `message`. chat.delete acts on the
//     literal `ts`.
//   - Who may answer: the call's list, else (no approval metadata, or one with no list) the live card's. The
//     same options and the same list (as a set) on an open card edit in place; a different list is another
//     card. A new card is checked whole first — the list, the mentions, the size, the thread (the facade's
//     `prepare`): a refusal comes before any close, edit or send, and what was checked is what is sent. The
//     response_url passes no metadata, so it keeps the live card's list.
//   On any other message, an `actions` block → `invalid_blocks`.
// - `thread_ts` → the native `thread` (a reply's ts names its thread, as the native write does).
// - `reply_broadcast`, `username`, `icon_url`, `icon_emoji` and `as_user` are ignored with a warning: the
//   agent always speaks as itself, marked as an agent (P6, ADR-086 dec. 6).
// - update / delete: only the agent's own messages (`cant_update_message` / `cant_delete_message`).
// The answer's `message` is the sent message as a read shows it (mrkdwn, `<@U…>`).
import type { CardBlock, RichDoc } from '@tayet/shared'
import type { ApprovalRequest } from '../../core/approvals'
import { cardBlocksView } from '../../core/card-blocks'
import { cardWriteOfBlocks, cutFallback, fallbackIsCut } from '../../core/cards'
import { ReadError } from '../../core/read'
import { WriteError } from '../../core/write'
import type { ApiMessage } from '../contract'
import { logLeaks, scanApprovalProbe, scanCardProbe, scanContent, scanEdge, type EdgeLeak } from '../edge'
import { readActions, readApprovers, type CardSpec } from './actions'
import { flattenBlocks, type BlockResolve } from './blocks'
import { isStructured, readCardBlocks, sectionsOf } from './card-blocks'
import { scanSlack } from './edge'
import { emojiOf } from './emoji'
import { personName, viewOf } from './conversations'
import { mrkdwnToRich, unescapeMrkdwn, type Parsed } from './mrkdwn'
import { refusalOf } from './errors'
import { bool, nested, required, SLACK_TEXT_MAX, SlackError, str, type SlackArgs, type SlackCtx, type SlackMethods, type SlackResult } from './router'
import { slackMessage } from './translate'

const IGNORED = ['reply_broadcast', 'username', 'icon_url', 'icon_emoji', 'as_user'] as const

export function resolverOf(ctx: SlackCtx): BlockResolve {
  return {
    person: personName(ctx),
    conversation: (id) => {
      try {
        return ctx.read.conversation(id).name
      } catch {
        return undefined
      }
    },
    // The iamcal table (slack/emoji.ts); an unknown name stays `:name:`.
    emoji: emojiOf,
  }
}

// The call as the app sent it: `text`, the blocks without the `actions` one, and what `actions` holds.
interface Call {
  text?: string
  blocks?: unknown[]
  // Whether the call had an `actions` block (read only with the facade).
  actions: boolean
  // The approval card of an `actions` block (with the facade, A3-4).
  card?: CardSpec
  // Who may answer the card, from the call's approval metadata (read only with a card); absent → no list.
  approvers?: string[]
  // The warnings of the `actions` block.
  warnings: string[]
}

interface Content extends Parsed {
  warnings: string[]
  // The blocks of a structured call: `text` is then their fallback, and there is no `rich`.
  blocks?: CardBlock[]
}

const hasBlock = (blocks: readonly unknown[], type: string): boolean =>
  blocks.some((b) => b !== null && typeof b === 'object' && (b as { type?: unknown }).type === type)

// `markdown_text` stands for one `markdown` block and takes neither `text` nor `blocks` beside it. With the
// approval facade, an `actions` block is read whatever the `text` (A3-4): the card of a post or of an update.
function callOf(args: SlackArgs, ctx: SlackCtx): Call {
  const text = str(args, 'text')
  let raw = nested(args, 'blocks')
  if (raw !== undefined && !Array.isArray(raw)) throw new SlackError('invalid_arguments')
  const markdown = args.markdown_text
  if (markdown !== undefined && markdown !== null && typeof markdown !== 'string') throw new SlackError('invalid_arguments')
  if (typeof markdown === 'string' && markdown !== '') {
    if (text !== undefined || raw !== undefined) throw new SlackError('markdown_text_conflict')
    raw = [{ type: 'markdown', text: markdown }]
  }
  const blocks = raw as unknown[] | undefined
  const actions = ctx.approvals !== undefined && blocks !== undefined ? readActions(blocks) : undefined
  const rest = actions?.rest ?? blocks
  const approvers = actions?.card !== undefined ? readApprovers(nested(args, 'metadata')) : undefined
  return {
    ...(text !== undefined && text.trim() !== '' && { text }),
    ...(rest !== undefined && { blocks: rest }),
    actions: actions?.present ?? false,
    ...(actions?.card !== undefined && { card: actions.card }),
    ...(approvers !== undefined && { approvers }),
    warnings: actions?.warnings ?? [],
  }
}

const textOf = (args: SlackArgs, text: string, resolve: BlockResolve): Parsed =>
  bool(args, 'mrkdwn', true) ? mrkdwnToRich(text, resolve) : { text: unescapeMrkdwn(text), mentions: [] }

const sized = <T extends { text: string }>(content: T): T => {
  if (Buffer.byteLength(content.text, 'utf8') > SLACK_TEXT_MAX) throw new SlackError('msg_too_long')
  return content
}

// The content of a text: `text` wins over `blocks`, unless the blocks hold a `markdown` block. `before`: the
// warnings already found in the same blocks.
function textContent(args: SlackArgs, ctx: SlackCtx, call: Call, before: readonly string[] = []): Content {
  const resolve = resolverOf(ctx)
  const { text, blocks } = call
  let out: Content
  if (text !== undefined && !(blocks !== undefined && hasBlock(blocks, 'markdown'))) out = { ...textOf(args, text, resolve), warnings: [] }
  else {
    if (blocks === undefined) throw new SlackError('no_text')
    out = flattenBlocks(blocks, resolve)
  }
  if (out.text.trim() === '') throw new SlackError('no_text')
  return sized({ ...out, warnings: [...new Set([...before, ...out.warnings]), ...call.warnings] })
}

// Whether the core can take the call on a card: with the cards facade, and the approval facade too for a call
// with `actions` (that block is still among the others only when the approval facade is absent).
const takesCards = (ctx: SlackCtx, { blocks }: Call): boolean => ctx.structured !== undefined && !(blocks !== undefined && hasBlock(blocks, 'actions'))
const structured = (ctx: SlackCtx, call: Call): boolean => takesCards(ctx, call) && call.blocks !== undefined && isStructured(call.blocks)

// The fallback of blocks from the call's own text: its plain form, cut at the fallback's limit with a warning.
function fallbackOf(plain: Parsed): { text: string; warnings: string[] } {
  const text = cutFallback(sized(plain).text)
  return { text, warnings: text === plain.text ? [] : ['message_truncated'] }
}

// The content of a structured call: the blocks converted and checked, and their fallback. Nothing structured
// left once converted → a text, with the warnings of both. The `text` is measured as it was sent (a blank
// one too: reading it drops blank lines) and again as it reads (a name can be longer than its token).
function cardContent(args: SlackArgs, ctx: SlackCtx, call: Call): Content {
  const resolve = resolverOf(ctx)
  const read = readCardBlocks(call.blocks ?? [], resolve)
  if (read.blocks === undefined) return textContent(args, ctx, call, read.warnings)
  sized({ text: str(args, 'text') ?? '' })
  const own = call.text !== undefined ? textOf(args, call.text, resolve) : undefined
  const fallback = own !== undefined && own.text.trim() !== '' ? fallbackOf(own) : undefined
  const write = cardWriteOfBlocks(read.blocks, fallback?.text)
  const cut = fallback?.warnings ?? (fallbackIsCut(write.blocks) ? ['message_truncated'] : [])
  return {
    ...write,
    mentions: [...new Set([...(own?.mentions ?? []), ...read.mentions])],
    warnings: [...read.warnings, ...call.warnings, ...cut],
  }
}

// A text as the content of a card: the whole of it in sections, and its fallback.
function sectionsContent({ text, rich, mentions, warnings }: Content): Content & { blocks: CardBlock[] } {
  const fallback = fallbackOf({ text, mentions })
  const blocks = sectionsOf(rich ?? [{ t: 'p', children: [{ t: 'text', text }] }])
  return { ...cardWriteOfBlocks(blocks, fallback.text), mentions, warnings: [...warnings, ...fallback.warnings] }
}

const metadata = (warnings: string[]): Pick<SlackResult, 'response_metadata'> => (warnings.length > 0 ? { response_metadata: { warnings } } : {})

async function shown(ctx: SlackCtx, m: ApiMessage, where: string) {
  return slackMessage(ctx.native(m, where), await viewOf(ctx))
}

// What the edge would withhold after a write is refused before any effect.
function refuse(ctx: SlackCtx, where: string, leaks: readonly EdgeLeak[]): void {
  if (leaks.length === 0) return
  logLeaks(ctx.log, `slack ${where}`, leaks)
  throw refusalOf(leaks)
}

// The same for the answer's warnings, which name the types the app sent: they are structural there.
function preflightWarnings(ctx: SlackCtx, where: string, channel: string, warnings: string[]): void {
  const leaks = scanSlack({ ok: true, channel, ...metadata(warnings) })
  if (leaks.length === 0) return
  logLeaks(ctx.log, `slack ${where}`, leaks)
  throw new SlackError('internal_error')
}

// The card's preflight (A3-4): the request and the options as the card's answer carries them, and the agent's
// own button fields as content. `rich`: the formatted request, where the answer has it beside the text.
function preflightCard(ctx: SlackCtx, where: string, channel: string, content: Content, card: CardSpec, rich?: RichDoc): void {
  refuse(ctx, where, [
    ...scanApprovalProbe(
      channel,
      content.text,
      card.buttons.map((b) => b.option),
      content.blocks,
      rich,
    ),
    ...scanContent({ block_id: card.block_id, actions: card.buttons.map((b) => ({ action_id: b.action_id, ...(b.value !== undefined && { value: b.value }) })) }),
  ])
}

const entryOf = (card: CardSpec) => card.buttons.map((b) => ({ option: b.option.id, action_id: b.action_id, ...(b.value !== undefined && { value: b.value }) }))

// The request of a call with buttons. `answerers`: who may answer it (absent → anyone of the conversation).
const requestOf = (content: Content, card: CardSpec, answerers: readonly string[] | undefined): ApprovalRequest => ({
  text: content.text,
  ...(content.rich !== undefined && { rich: content.rich }),
  ...(content.blocks !== undefined && { blocks: content.blocks }),
  options: card.buttons.map((b) => b.option),
  ...(content.mentions.length > 0 && { mentions: content.mentions }),
  ...(answerers !== undefined && { answerers: [...answerers] }),
})

// A place in a thread that is not there → `thread_not_found`.
async function inThread<T>(named: boolean, write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (err) {
    if (named && err instanceof ReadError && err.code === 'message_not_found') throw new SlackError('thread_not_found')
    throw err
  }
}

// What an update acts on. A card is known by its type in the core, so one with unreadable blocks is still one.
// `failure`: the message was not read as one of the agent's texts (it is gone, someone else's, or a read failed).
// It is then never edited as one: the error is the answer, after the call's own errors.
type Target = { kind: 'request' | 'card'; message: ApiMessage } | { kind: 'text'; failure?: Error }

const NOT_OURS: ReadonlySet<string> = new Set(['not_own_message', 'not_member', 'conversation_not_found', 'message_not_found'])

async function targetOf(ctx: SlackCtx, call: Call, channel: string, ts: string): Promise<Target> {
  let request: ApiMessage | undefined
  let failure: Error | undefined
  try {
    request = await ownRequest(ctx, channel, ts)
  } catch (err) {
    failure = err instanceof Error ? err : new SlackError('internal_error')
  }
  if (request !== undefined) return { kind: 'request', message: request }
  // Without a facade the call needs, a card and a failed read are left to the edit's errors, as before.
  if (ctx.structured === undefined || !takesCards(ctx, call)) return { kind: 'text' }
  try {
    return { kind: 'card', message: (await ctx.structured.get(channel, ts)).message }
  } catch (err) {
    if (!(err instanceof WriteError || err instanceof ReadError)) throw err
    // Not a card; still maybe a request, when the read above failed.
    if (err.code === 'not_card') return { kind: 'text', ...(failure !== undefined && { failure }) }
    if (NOT_OURS.has(err.code)) return { kind: 'text', failure: err }
    throw err
  }
}

// The target when it is one of the agent's own approval cards.
async function ownRequest(ctx: SlackCtx, channel: string, ts: string): Promise<ApiMessage | undefined> {
  if (ctx.approvals === undefined) return undefined
  const m = await ctx.read.message(channel, ts)
  return m.approval !== undefined && m.author === (await ctx.me()).id ? m : undefined
}

type Option = CardSpec['buttons'][number]['option']
const sameOptions = (a: readonly Option[], b: readonly Option[]): boolean =>
  a.length === b.length && a.every((o, i) => o.id === b[i]?.id && o.label === b[i]?.label && o.style === b[i]?.style)
// Two lists of who may answer, as sets (no list = an empty one).
const sameAnswerers = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  const x = new Set(a ?? [])
  const y = new Set(b ?? [])
  return x.size === y.size && [...x].every((v) => y.has(v))
}

// The answer of a chat.update on `ts`, whatever message took it.
async function updated(ctx: SlackCtx, channel: string, ts: string, m: ApiMessage, warnings: string[]) {
  const message = await shown(ctx, m, 'chat.update')
  return { channel, ts, text: message.text, message, ...metadata(warnings) }
}

// The one edit of a request: its text and the call's blocks, or none. Without the cards facade no blocks are
// handled here, and the ones a request has stay.
const editRequest = (ctx: SlackCtx, channel: string, ts: string, { text, rich, blocks }: Content): Promise<ApiMessage> =>
  ctx.approvals === undefined || ctx.structured === undefined
    ? ctx.write.edit(channel, ts, text, rich)
    : ctx.approvals.edit(channel, ts, { text, ...(rich !== undefined && { rich }), blocks: blocks ?? null })

// chat.update with buttons on one of the agent's own cards (`live`, the chain's live card; `ts`, what the
// app passed). Every check before any effect.
async function updateCard(ctx: SlackCtx, channel: string, ts: string, live: ApiMessage, content: Content, card: CardSpec, approvers: readonly string[] | undefined) {
  const approvals = ctx.approvals
  if (approvals === undefined) throw new SlackError('internal_error')
  preflightCard(ctx, 'chat.update', channel, content, card, ctx.structured !== undefined ? content.rich : undefined)
  preflightWarnings(ctx, 'chat.update', channel, content.warnings)
  const options = card.buttons.map((b) => b.option)
  const status = (await approvals.state(channel, live.id)).approval
  // The call's list, else the live card's.
  const answerers = approvers ?? status.answerers
  if (status.state === 'open' && sameOptions(status.options, options) && sameAnswerers(answerers, status.answerers)) {
    // The same card, still open: edit the request in place; the click gives back the new fields.
    const edited = await editRequest(ctx, channel, live.id, content)
    const entry = ctx.cards.get(channel, live.id)
    const actions = entryOf(card)
    if (entry === undefined || entry.block_id !== card.block_id || JSON.stringify(entry.actions) !== JSON.stringify(actions)) {
      await ctx.cards.add({ conversation: channel, id: live.id, block_id: card.block_id, actions, at: entry?.at ?? ctx.now() })
    }
    return updated(ctx, channel, ts, edited, content.warnings)
  }
  // Another card, in the live one's place: checked whole, and only then this one is closed if still open (an
  // answer is never hidden) and the checked request sent.
  const next = await inThread(true, () => approvals.prepare(channel, { ...requestOf(content, card, answerers), inPlaceOf: live.id }))
  if (status.state === 'open') await closeRequest(ctx, channel, live.id)
  const sent = await next.send()
  await ctx.cards.add({ conversation: channel, id: sent.id, block_id: card.block_id, actions: entryOf(card), at: ctx.now() })
  await ctx.cards.alias({ conversation: channel, origin: ctx.cards.originOf(channel, live.id), live: sent.id, at: ctx.now() })
  return updated(ctx, channel, ts, sent, content.warnings)
}

// A card the layer closes leaves its file (no click can come any more); one an answer reached first stays until
// the click is acked.
async function closeRequest(ctx: SlackCtx, channel: string, ts: string): Promise<void> {
  const closed = await ctx.approvals?.close(channel, ts)
  if (closed?.approval?.state === 'closed') await ctx.cards.remove(channel, ts)
}

// chat.update with no buttons on one of the agent's own approval cards: one edit, then the close if still open.
async function settleRequest(ctx: SlackCtx, channel: string, ts: string, live: ApiMessage, content: Content) {
  if (ctx.structured !== undefined) refuse(ctx, 'chat.update', scanApprovalProbe(channel, content.text, live.approval?.options ?? [], content.blocks, content.rich))
  preflightWarnings(ctx, 'chat.update', channel, content.warnings)
  const edited = await editRequest(ctx, channel, live.id, content)
  if ((await ctx.approvals?.state(channel, live.id))?.approval.state === 'open') await closeRequest(ctx, channel, live.id)
  return updated(ctx, channel, ts, edited, content.warnings)
}

// chat.update on one of the agent's own structured cards: the whole content is replaced. The core queues the
// write and answers at once, so the answer is the message just read with the new content over it, built (and
// scanned) before the write.
async function replaceCard(ctx: SlackCtx, channel: string, ts: string, live: ApiMessage, content: Content & { blocks: CardBlock[] }) {
  const { text, blocks, warnings } = content
  refuse(ctx, 'chat.update', scanCardProbe(channel, text, blocks))
  preflightWarnings(ctx, 'chat.update', channel, warnings)
  const next: ApiMessage = {
    id: live.id,
    conversation: live.conversation,
    author: live.author,
    text,
    blocks: cardBlocksView(blocks),
    ...(live.thread !== undefined && { thread: live.thread }),
    ...(live.threadSummary !== undefined && { threadSummary: live.threadSummary }),
    mentionsMe: false,
    reactions: [],
    editedAt: ctx.now(),
  }
  // Someone's reaction never stops the agent's own update: one the edge would withhold is left out.
  const reacted = { ...next, reactions: live.reactions }
  const answer = await updated(ctx, channel, ts, scanEdge(reacted).length === 0 ? reacted : next, warnings)
  await ctx.structured?.replace(channel, live.id, { blocks, text })
  return answer
}

export const CHAT_METHODS: SlackMethods = {
  'chat.postMessage': async (args, ctx) => {
    const channel = required(args, 'channel', 'channel_not_found')
    const call = callOf(args, ctx)
    const content = structured(ctx, call) ? cardContent(args, ctx, call) : textContent(args, ctx, call)
    const warnings = [...content.warnings, ...IGNORED.filter((k) => args[k] !== undefined && args[k] !== '').map((k) => `ignored_argument:${k}`)]
    const thread = str(args, 'thread_ts')
    const { text, blocks } = content
    const { card } = call
    const place = {
      ...(content.mentions.length > 0 && { mentions: content.mentions }),
      ...(thread !== undefined && { thread }),
    }
    const { approvals, structured: cards } = ctx
    let write: () => Promise<ApiMessage>
    if (card !== undefined && approvals !== undefined) {
      preflightCard(ctx, 'chat.postMessage', channel, content, card)
      write = async () => {
        const sent = await approvals.request(channel, { ...requestOf(content, card, call.approvers), ...place })
        // The layer's file has the card before the caller answers.
        await ctx.cards.add({ conversation: channel, id: sent.id, block_id: card.block_id, actions: entryOf(card), at: ctx.now() })
        return sent
      }
    } else if (blocks !== undefined && cards !== undefined) {
      refuse(ctx, 'chat.postMessage', scanCardProbe(channel, text, blocks))
      write = () => cards.create(channel, { text, blocks, ...place })
    } else {
      ctx.preflight('chat.postMessage', channel, text)
      write = () => ctx.write.post(channel, { text, ...(content.rich !== undefined && { rich: content.rich }), ...place })
    }
    preflightWarnings(ctx, 'chat.postMessage', channel, warnings)
    const sent = await inThread(thread !== undefined, write)
    return { channel, ts: sent.id, message: await shown(ctx, sent, 'chat.postMessage'), ...metadata(warnings) }
  },

  'chat.update': async (args, ctx) => {
    const channel = required(args, 'channel', 'channel_not_found')
    const ts = required(args, 'ts', 'message_not_found')
    const call = callOf(args, ctx)
    const asText = (): Content => {
      const content = textContent(args, ctx, call)
      ctx.preflight('chat.update', channel, content.text)
      return content
    }
    // What a structured call becomes depends on the target, which is read first.
    let text = structured(ctx, call) ? undefined : asText()
    // The origin of a chain, or any card of it, stands for the live card.
    await ctx.cards.load()
    const at = ctx.cards.liveOf(channel, ts)
    const target = await targetOf(ctx, call, channel, at)
    if (target.kind === 'text' && text === undefined) {
      text = asText()
      text.warnings.push('card_on_text_message')
    }
    if (call.actions && target.kind !== 'request') throw new SlackError('invalid_blocks')
    const content = text ?? cardContent(args, ctx, call)
    switch (target.kind) {
      case 'request':
        return call.card !== undefined
          ? updateCard(ctx, channel, ts, target.message, content, call.card, call.approvers)
          : settleRequest(ctx, channel, ts, target.message, content)
      case 'card': {
        const { blocks } = content
        return replaceCard(ctx, channel, ts, target.message, blocks !== undefined ? { ...content, blocks } : sectionsContent(content))
      }
      case 'text':
        if (target.failure !== undefined) throw target.failure
        preflightWarnings(ctx, 'chat.update', channel, content.warnings)
        return updated(ctx, channel, ts, await ctx.write.edit(channel, at, content.text, content.rich), content.warnings)
    }
  },

  'chat.delete': async (args, ctx) => {
    const channel = required(args, 'channel', 'channel_not_found')
    const ts = required(args, 'ts', 'message_not_found')
    try {
      await ctx.write.remove(channel, ts)
    } catch (err) {
      if (err instanceof WriteError && err.code === 'not_own_message') throw new SlackError('cant_delete_message')
      throw err
    }
    return { channel, ts }
  },
}
