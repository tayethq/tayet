// The MCP tools (PLANO-AGENTES §0.3.13 item 4): product names over the core's facades, the same values
// the native API answers (api/contract.ts), in `structuredContent` and as JSON text in `content`.
//
// - Every native value passes the edge scan (api/edge.ts) BEFORE it is serialized; a finding → `isError`
//   with `internal` and a `leak-blocked` line (`where: 'mcp:<tool>'`). The serialized JSON is never what
//   is scanned.
// - A write goes through the native preflight first (edge.ts `scanWriteProbe`): what the edge would
//   withhold after the send is refused before any effect — `content_refused` with `refused` when every
//   finding is an id shape in the content the tool was given, else `internal`.
// - Blocks are the core's to check: their schema here is loose, so an unknown field reaches the core and is refused
//   with its position (`invalid_blocks`, `card_too_large`) instead of vanishing. A position never names a value.
// - The facades' errors (ReadError/WriteError) → `isError` with the native code as text; anything else →
//   `internal` and one `mcp-error` line with the error's name only (an SDK message may carry a protocol
//   URL).
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { parseCompose } from '@tayet/shared'
import { PAGE_MAX, ReadError, type ReadFacade } from '../../core/read'
import { WriteError, type WriteFacade } from '../../core/write'
import { APPROVAL_ANSWERERS_MAX, APPROVAL_MAX_OPTIONS } from '../../core/approval-limits'
import { answerersOf, approvalOptionsOf, type ApprovalFacade, type ApprovalRequest } from '../../core/approvals'
import { approvalBlocksOf, approvalFallbackOf, CardWriteError, cardWriteOf, type CardFacade, type CardWrite } from '../../core/cards'
import { PANEL_TEXT_MAX, type PanelFacade } from '../../core/panels'
import { validateCommands, type CommandsFacade } from '../../core/commands'
import type { ApiApprovalOption, ApiApprovalStatus, ApiMessage, ApiRefused } from '../contract'
import { logLeaks, refusedOf, type EdgeLeak, scanApprovalProbe, scanCardProbe, scanCommandsProbe, scanEdge, scanPanelProbe, scanReactionProbe, scanWriteProbe, withholdMessages } from '../edge'
import { isEmojiArgument } from '../emoji'
import { dropInternal } from '../internal'
import {
  WAIT_DEFAULT_S,
  WAIT_MAX_S,
  type McpClearCommandsResult,
  type McpClearPanelResult,
  type McpCloseApprovalResult,
  type McpErrorCode,
  type McpSendCardResult,
  type McpSetCommandsResult,
  type McpSetPanelResult,
  type McpToolError,
  type McpUpdateCardResult,
  type McpWaitForApprovalResult,
  type McpWaitForMentionResult,
} from './contract'
import type { Waits } from './wait'

type Log = (line: Record<string, unknown>) => void

// §0.3.7 item 2: the native POST's text limit (server.ts TEXT_MAX).
const TEXT_MAX = 32 * 1024
const MENTIONS_MAX = 100

export interface ToolDeps {
  read: ReadFacade
  write: WriteFacade
  log: Log
  waits: Waits
  // The approval cards' facade (core/approvals.ts); absent → the three approval tools answer `unavailable`.
  approvals?: ApprovalFacade
  // The structured cards' facade (core/cards.ts); absent → send_card and update_card answer `unavailable`.
  cards?: CardFacade
  // The pinned panel's facade (core/panels.ts); absent → the two panel tools answer `unavailable`.
  panels?: PanelFacade
  // The agent's commands' facade (core/commands.ts); absent → the two command tools answer `unavailable`.
  commands?: CommandsFacade
}

interface ToolResult {
  [k: string]: unknown
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

// A refusal of this layer (an argument), with its native code; `refused` with `content_refused`.
class ToolFail extends Error {
  constructor(
    readonly code: McpErrorCode,
    readonly refused?: readonly ApiRefused[],
  ) {
    super(code)
    this.name = 'ToolFail'
  }
}

const failed = (code: McpErrorCode, retryAfterMs?: number, refused?: readonly ApiRefused[]): ToolResult => {
  const error: McpToolError = {
    code,
    ...(retryAfterMs !== undefined && { retryAfterMs: Math.max(retryAfterMs, 0) }),
    ...(refused !== undefined && { refused: [...refused] }),
  }
  return { isError: true, content: [{ type: 'text', text: code }], structuredContent: { ...error } }
}

// A refusal of the core's card validator: the code and the position, as the native routes name it.
const failedCard = ({ problem }: CardWriteError): ToolResult => {
  let error: McpToolError
  let text: string
  if (problem.code === 'invalid') {
    error = { code: 'invalid_blocks', path: problem.path }
    text = `invalid_blocks: ${problem.path}`
  } else {
    const { bytes, max } = problem
    const path = problem.code === 'too_large' ? 'blocks' : 'text'
    error = { code: 'card_too_large', path, bytes, max }
    text = `card_too_large: ${path} (${bytes} bytes, at most ${max})`
  }
  return { isError: true, content: [{ type: 'text', text }], structuredContent: { ...error } }
}

// ── Schemas (the descriptions are product words; a test scans them against the deny list) ────────────

const conversation = z.string().min(1).describe('A conversation id (C… or D…), from list_conversations or from a mention.')
const limit = z.number().int().min(1).max(PAGE_MAX).optional().describe(`How many items, 1–${PAGE_MAX} (default 100).`)
const cursor = z.string().min(1).optional().describe('The `next` of the previous page; absent for the first page.')
const ts = (what: string): z.ZodString => z.string().min(1).describe(what)
// No rule but the type: the count, the fields and the limits are the core's, which answers with the position.
// The parser drops a field named `__proto__`: a block that has one gets another unknown field, which the core refuses.
const markProto = (v: unknown): unknown => (typeof v === 'object' && v !== null && Object.hasOwn(v, '__proto__') ? { ...v, 'unknown field': true } : v)
const blockList = z.array(z.preprocess(markProto, z.looseObject({ type: z.string() })))
const cardText = z.string().optional().describe('Plain text for notifications, at most 4 KiB (absent: made from the blocks).')
const cardMarkdown = z.boolean().optional().describe('Render the texts of the blocks as Markdown (default true).')

const SEND_CARD = `Send a card: a message made of blocks. Use it for a report, a plan in progress or a status that changes (update_card then replaces it). Not for a short answer (send_message) nor for a decision (request_approval).

\`blocks\`: 1 to 50 objects, each with \`type\` and only these fields (? = optional; numbers in parentheses = most characters):
- header: text (150), level? (1 to 4)
- section: text? (3000), fields? (up to 10 strings, 2000 each); at least one of the two
- context: elements (up to 10), each {"type":"text","text"} (3000) or {"type":"image","alt_text"}, which shows only the alt_text
- alert: text (200), level? (default, info, warning, error, success)
- container: title (150), subtitle? (150), child_blocks (1 to 10, only header, section or context), is_collapsible? and default_collapsed? (booleans)
- task_card: task_id, title, status (pending, in_progress, complete, error), details?, output?
- plan: title, tasks (up to 50), each with the fields of task_card but no type; each task_id once
Every text is a plain string, never blank. Markdown is rendered in section text and fields, context text, and task details and output.

The whole card, formatting and \`text\` included, takes at most 32 KiB. \`text\` is what notifications show; absent, it is made from the blocks. An app too old for cards shows a notice instead of the card. An error says the position that failed, such as blocks[2].fields[0].

Example of \`blocks\`:
[{"type":"header","text":"Deploy 42"},{"type":"section","text":"**3 of 4** services updated","fields":["Region\\nEast","Risk\\nLow"]},{"type":"plan","title":"Steps","tasks":[{"task_id":"db","title":"Migrate","status":"complete"},{"task_id":"web","title":"Restart","status":"in_progress"}]}]`

export const TOOL_SPECS = {
  list_conversations: {
    description: 'The conversations this agent is a member of (channels and direct conversations), a page at a time.',
    inputSchema: z.object({ limit, cursor }),
  },
  list_members: {
    description: 'The people in a conversation, a page at a time.',
    inputSchema: z.object({ conversation, limit, cursor }),
  },
  read_messages: {
    description: 'Messages of a conversation, newest first, a page at a time; with `thread`, the replies of that thread.',
    inputSchema: z.object({
      conversation,
      after: ts('Only messages after this ts (exclusive).').optional(),
      limit,
      thread: ts('The ts of the first message of a thread: read its replies.').optional(),
      cursor,
    }),
  },
  send_message: {
    description: 'Send a text message to a conversation, or a reply in a thread.',
    inputSchema: z.object({
      conversation,
      text: z.string().describe('The text, rendered as Markdown unless markdown is false (at most 32 KiB).'),
      thread: ts('The ts of the first message of a thread: reply in that thread.').optional(),
      mentions: z.array(z.string().min(1)).max(MENTIONS_MAX).optional().describe('People to mention (U… ids), at most 100.'),
      markdown: z.boolean().optional().describe('Render text as Markdown (default true). Set false to send the text literally.'),
    }),
  },
  send_card: {
    description: SEND_CARD,
    inputSchema: z.object({
      conversation,
      blocks: blockList.describe('The blocks of the card, in the form above.'),
      text: cardText,
      thread: ts('The ts of the first message of a thread: send in that thread.').optional(),
      mentions: z.array(z.string().min(1)).max(MENTIONS_MAX).optional().describe('People to mention (U… ids), at most 100.'),
      markdown: cardMarkdown,
    }),
  },
  update_card: {
    description:
      'Replace the whole content of a card this agent sent with send_card; `blocks` has the form described in send_card. Answers at once with `pending: true`: ' +
      'the write goes out within 10 s when nothing else waits. The agent has one such write every 10 s, shared in turns with its panel and its commands, ' +
      'and a newer call replaces one still waiting for the same card. Notifies no one.',
    inputSchema: z.object({
      conversation,
      id: ts('The card’s ts (the `id` send_card answered).'),
      blocks: blockList.describe('All the blocks of the new version, in the form of send_card.'),
      text: cardText,
      markdown: cardMarkdown,
    }),
  },
  react: {
    description: 'Add a reaction to a message. Idempotent: `changed` is false when the agent had already reacted with it.',
    inputSchema: z.object({
      conversation,
      message: ts('The ts of the message.'),
      emoji: z.string().describe('The emoji character itself (for example 👍), not a :name:.'),
    }),
  },
  get_person: {
    description: 'A person by id: name and kind (member, guest or agent).',
    inputSchema: z.object({ id: z.string().min(1).describe('A person id (U…).') }),
  },
  wait_for_mention: {
    description:
      `Wait until someone mentions this agent, then answer with the conversation and the message. Waits up to \`timeout_s\` seconds (default ${WAIT_DEFAULT_S}, at most ${WAIT_MAX_S}). ` +
      'Pass the `cursor` of each answer as `after` in the next call so no mention is missed. `timedOut`: nothing came, call again. ' +
      '`resync`: the cursor is too old or from another run — re-read what you need with read_messages, then continue from the new `cursor`.',
    inputSchema: z.object({
      timeout_s: z.number().min(0).optional().describe(`Seconds to wait (default ${WAIT_DEFAULT_S}; more than ${WAIT_MAX_S} is cut to ${WAIT_MAX_S}).`),
      after: z.string().min(1).optional().describe('The `cursor` of the previous answer; absent: only mentions from now on.'),
    }),
  },
  request_approval: {
    description:
      'Ask the people of a conversation to choose one of 1–25 options (an approval card). Answers the card; its `id` (ts) is what wait_for_approval and close_approval take. ' +
      'Only a person (member or guest) can answer, and only the first valid answer counts; the card then closes by itself. ' +
      'With `needed` (2–10) the card asks for that many answers, one per person: it closes by itself once they are all in, and the answer carries `approval.needed`. ' +
      'With `answerers` only the people named can answer (with `needed`, a quorum among them): an answer from anyone else does not count, and the answer carries `approval.answerers`. ' +
      'With `blocks` (the form is the one of send_card) the request shows them above the options, and `text` is optional.',
    inputSchema: z.object({
      conversation,
      text: z
        .string()
        .optional()
        .describe(
          'The request, rendered as Markdown unless markdown is false (at most 32 KiB). Required without `blocks`; with them, plain text for notifications and older apps, at most 4 KiB (absent: made from the blocks).',
        ),
      blocks: blockList.optional().describe('What the request shows, in the form of send_card.'),
      options: z
        .array(
          z.object({
            id: z.string().describe('The option id: [a-z0-9_-], 1–32 characters, unique in the card. The answer carries it.'),
            label: z.string().describe('The button text, 1–75 characters.'),
            style: z.enum(['primary', 'danger']).optional().describe('primary (at most one) or danger.'),
          }),
        )
        .min(1)
        .max(APPROVAL_MAX_OPTIONS)
        .describe('The options, 1 to 25.'),
      thread: ts('The ts of the first message of a thread: ask in that thread.').optional(),
      mentions: z.array(z.string().min(1)).max(MENTIONS_MAX).optional().describe('People to mention (U… ids), at most 100.'),
      markdown: z.boolean().optional().describe('Render text, or the texts of the blocks, as Markdown (default true). Set false to send them literally.'),
      needed: z.number().int().min(2).max(10).optional().describe('How many answers the card asks for, 2 to 10, one per person (absent: the first valid answer decides).'),
      answerers: z
        .array(z.string().min(1))
        .min(1)
        .max(APPROVAL_ANSWERERS_MAX)
        .optional()
        .describe(
          'The only people (U… ids) whose answer counts, 1 to 25, each a person in the conversation now; they are mentioned. Anyone else’s answer is ignored. With `needed`, at least that many.',
        ),
    }),
  },
  wait_for_approval: {
    description:
      `Wait until an approval card of this agent is answered or closed. Waits up to \`timeout_s\` seconds (default ${WAIT_DEFAULT_S}, at most ${WAIT_MAX_S}); a card already answered or closed answers at once. ` +
      '`answered`: `answer` carries `option`, `by` (U…) and `at`. `closed`: closed with no answer. `timedOut`: still open, call again. ' +
      'A card with `needed`: the wait ends once all the answers are in (`answered`) or the card is closed (`closed`), with `answers`; `timedOut` also carries `approval`, the state so far.',
    inputSchema: z.object({
      conversation,
      id: ts('The card’s ts (the `id` request_approval answered).'),
      timeout_s: z.number().min(0).optional().describe(`Seconds to wait (default ${WAIT_DEFAULT_S}; more than ${WAIT_MAX_S} is cut to ${WAIT_MAX_S}).`),
    }),
  },
  close_approval: {
    description:
      'Close an approval card of this agent without waiting for an answer (no one can answer after it). Answers the final state: `closed`, or `answered` when a person answered first. ' +
      'A card with `needed` answers `needed` and `answers`: `answered` when they were all in, else `closed` with the answers there were. ' +
      '`blocks` changes the blocks of the request: a list, in the form of send_card, replaces them, null removes them, absent keeps them.',
    inputSchema: z.object({
      conversation,
      id: ts('The card’s ts.'),
      text: z
        .string()
        .optional()
        .describe('A new text for the request. Absent: the current text stays, except when `blocks` is a list: then it is made again from those blocks. Markdown unless markdown is false; plain, at most 4 KiB, when the request has blocks.'),
      blocks: blockList.nullable().optional().describe('A list in the form of send_card, or null to remove the blocks (absent: they stay).'),
      markdown: z.boolean().optional().describe('Render text, or the texts of the blocks, as Markdown (default true).'),
    }),
  },
  set_panel: {
    description:
      'Set this agent’s pinned panel in a conversation: a board the agent keeps up to date, shown above the conversation. ' +
      'It notifies no one and adds nothing to the conversation; each call replaces the content. Answers at once; the write goes out within 10 s.',
    inputSchema: z.object({
      conversation,
      text: z.string().describe('The panel’s content, rendered as Markdown unless markdown is false (at most 8 KiB).'),
      title: z.string().optional().describe('A title: plain text, one line, at most 75 characters.'),
      markdown: z.boolean().optional().describe('Render text as Markdown (default true).'),
    }),
  },
  clear_panel: {
    description: 'Clear this agent’s pinned panel in a conversation (it stops showing; set_panel shows it again). Notifies no one; goes out within 10 s.',
    inputSchema: z.object({ conversation }),
  },
  set_commands: {
    description:
      'Declare this agent’s `/` commands: the whole set, offered to the people of every conversation the agent is a member of (and of those it joins later). ' +
      'Each call replaces the set; an empty list clears it. Answers at once with how many conversations are still to update (one every 10 s).',
    inputSchema: z.object({
      commands: z
        .array(
          z.looseObject({
            name: z.string().describe('The name without the slash: lowercase letters, digits, - and _, at most 32, starting with a letter or digit.'),
            description: z.string().describe('What the command does: one line, 1–100 characters.'),
            hint: z.string().optional().describe('The arguments it takes, shown as a hint: one line, at most 60 characters.'),
          }),
        )
        .describe('At most 25 commands, each name once; the whole set at most 8 KiB.'),
    }),
  },
  clear_commands: {
    description: 'Clear this agent’s `/` commands in every conversation (set_commands declares them again). Notifies no one.',
    inputSchema: z.object({}),
  },
} as const

export type ToolName = keyof typeof TOOL_SPECS

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { read, write, log, waits } = deps
  const boards = (): PanelFacade => {
    if (deps.panels === undefined) throw new ToolFail('unavailable')
    return deps.panels
  }
  const commandSet = (): CommandsFacade => {
    if (deps.commands === undefined) throw new ToolFail('unavailable')
    return deps.commands
  }
  const approvals = (): ApprovalFacade => {
    if (deps.approvals === undefined) throw new ToolFail('unavailable')
    return deps.approvals
  }
  const cards = (): CardFacade => {
    if (deps.cards === undefined) throw new ToolFail('unavailable')
    return deps.cards
  }
  // Markdown by default (S-i): the formatted version only when there is formatting.
  const richOf = (text: string, markdown: boolean | undefined) => (markdown === false ? undefined : parseCompose(text).rich)
  const textOk = (text: string): void => {
    if (text.trim() === '') throw new ToolFail('invalid_argument')
    if (Buffer.byteLength(text, 'utf8') > TEXT_MAX) throw new ToolFail('payload_too_large')
  }

  // A native value → the tool's answer, through the edge first. A read of messages (`listing`) first withholds each
  // message whose content alone is at fault, as the native messages GET does; the rest of the page comes back.
  const answer = (tool: ToolName, value: object, listing = false): ToolResult => {
    value = dropInternal(value)
    if (listing) {
      const listed = withholdMessages(value)
      logLeaks(log, `mcp:${tool}`, listed.leaks)
      value = listed.body
    }
    const leaks = scanEdge(value)
    if (leaks.length > 0) {
      logLeaks(log, `mcp:${tool}`, leaks)
      return failed('internal')
    }
    return { structuredContent: value as Record<string, unknown>, content: [{ type: 'text', text: JSON.stringify(value) }] }
  }

  const run = async (tool: ToolName, fn: () => Promise<object> | object, listing = false): Promise<ToolResult> => {
    let value: object
    try {
      value = await fn()
    } catch (err) {
      if (err instanceof ToolFail) return failed(err.code, undefined, err.refused)
      if (err instanceof ReadError) return failed(err.code)
      if (err instanceof WriteError) return failed(err.code, err.code === 'rate_limited' ? (err.retryAfterMs ?? 0) : undefined)
      if (err instanceof CardWriteError) return failedCard(err)
      log({ evt: 'mcp-error', name: err instanceof Error ? err.name : typeof err })
      return failed('internal')
    }
    return answer(tool, value, listing)
  }

  // A write's probe found something, before any effect: the native rule (server.ts `refuse`).
  const refuse = (tool: ToolName, leaks: readonly EdgeLeak[]): never => {
    logLeaks(log, `mcp:${tool}`, leaks)
    const refused = refusedOf(leaks)
    throw refused === null ? new ToolFail('internal') : new ToolFail('content_refused', refused)
  }

  const preflight = (tool: ToolName, conv: string, text: string): void => {
    const leaks = scanWriteProbe(conv, text)
    if (leaks.length > 0) refuse(tool, leaks)
  }

  interface BlocksArgs {
    conversation: string
    blocks: unknown[]
    text?: string
    markdown?: boolean
  }

  // The write of a card: the conversion, the fallback and the size, then the probe — all before the facade.
  const cardWrite = (tool: ToolName, a: BlocksArgs): CardWrite => {
    if (a.text !== undefined && a.text.trim() === '') throw new ToolFail('invalid_argument')
    const write = cardWriteOf(a.blocks, a.markdown !== false, a.text)
    const leaks = scanCardProbe(a.conversation, write.text, write.blocks)
    if (leaks.length > 0) refuse(tool, leaks)
    return write
  }

  // The blocks of an approval write and its text, else the generated one. The probe names what the caller sent; when
  // that is clean and the text is generated, that one is probed too (its cut can form a shape no block has). The size
  // is the core's to check, on the request as it will be stored.
  const approvalWrite = (tool: ToolName, a: BlocksArgs, options: ApiApprovalOption[]): CardWrite => {
    const blocks = approvalBlocksOf(a.blocks, a.markdown !== false)
    const text = a.text ?? approvalFallbackOf(blocks)
    let leaks = scanApprovalProbe(a.conversation, a.text ?? '', options, blocks)
    if (leaks.length === 0 && a.text === undefined) leaks = scanApprovalProbe(a.conversation, text, options, blocks)
    if (leaks.length > 0) refuse(tool, leaks)
    return { text, blocks }
  }

  server.registerTool('list_conversations', TOOL_SPECS.list_conversations, (a) => run('list_conversations', () => read.conversations({ limit: a.limit, cursor: a.cursor })))

  server.registerTool('list_members', TOOL_SPECS.list_members, (a) => run('list_members', () => read.members(a.conversation, { limit: a.limit, cursor: a.cursor })))

  server.registerTool('read_messages', TOOL_SPECS.read_messages, (a) =>
    run('read_messages', () =>
      read.messages(a.conversation, {
        limit: a.limit,
        cursor: a.cursor,
        thread: a.thread,
        ...(a.after !== undefined && { oldest: a.after, inclusive: false }),
      }),
      true,
    ),
  )

  server.registerTool('send_message', TOOL_SPECS.send_message, (a) =>
    run('send_message', () => {
      textOk(a.text)
      preflight('send_message', a.conversation, a.text)
      // S-i (§0.3.15 item 2): default true — whoever speaks MCP is an LLM, and an LLM writes Markdown.
      // The formatted version goes only when there is formatting; the text stays the plain fallback.
      const rich = richOf(a.text, a.markdown)
      return write.post(a.conversation, {
        text: a.text,
        ...(rich !== undefined && { rich }),
        ...(a.thread !== undefined && { thread: a.thread }),
        ...(a.mentions !== undefined && { mentions: a.mentions }),
      })
    }),
  )

  server.registerTool('send_card', TOOL_SPECS.send_card, (a) =>
    run('send_card', (): Promise<McpSendCardResult> => {
      const facade = cards()
      return facade.create(a.conversation, {
        ...cardWrite('send_card', a),
        ...(a.thread !== undefined && { thread: a.thread }),
        ...(a.mentions !== undefined && { mentions: a.mentions }),
      })
    }),
  )

  server.registerTool('update_card', TOOL_SPECS.update_card, (a) =>
    run('update_card', (): Promise<McpUpdateCardResult> => {
      const facade = cards()
      return facade.replace(a.conversation, a.id, cardWrite('update_card', a))
    }),
  )

  server.registerTool('react', TOOL_SPECS.react, (a) =>
    run('react', async () => {
      if (!isEmojiArgument(a.emoji)) throw new ToolFail('invalid_argument')
      const leaks = scanReactionProbe(a.conversation, a.emoji)
      if (leaks.length > 0) refuse('react', leaks)
      return { changed: await write.react(a.conversation, a.message, a.emoji) }
    }),
  )

  server.registerTool('get_person', TOOL_SPECS.get_person, (a) => run('get_person', () => read.person(a.id)))

  server.registerTool('wait_for_mention', TOOL_SPECS.wait_for_mention, async (a, ctx) => {
    const seconds = Math.min(a.timeout_s ?? WAIT_DEFAULT_S, WAIT_MAX_S)
    const out = await waits.wait(a.after, seconds * 1000, ctx.mcpReq.signal)
    let value: McpWaitForMentionResult
    switch (out.kind) {
      case 'revoked':
        return failed('revoked')
      case 'closed':
        return failed('unavailable')
      case 'mention':
        value = { mention: { conversation: out.conversation, message: out.message }, cursor: out.cursor }
        break
      case 'timedOut':
        value = { timedOut: true, cursor: out.cursor }
        break
      case 'resync':
        value = { resync: true, cursor: out.cursor }
        break
    }
    return answer('wait_for_mention', value)
  })

  // ── Approval cards (A3-3b): the facade of the native routes, the same rules and the same preflight ──

  server.registerTool('request_approval', TOOL_SPECS.request_approval, (a) =>
    run('request_approval', (): Promise<ApiMessage> => {
      const facade = approvals()
      // Without blocks, a text.
      if (a.text !== undefined || a.blocks === undefined) textOk(a.text ?? '')
      // The native rules (unique ids, the id shape, at most one primary, label length) → invalid_argument.
      const options = approvalOptionsOf(a.options)
      let content: Pick<ApprovalRequest, 'text' | 'rich' | 'blocks'>
      if (a.blocks !== undefined) {
        content = approvalWrite('request_approval', { ...a, blocks: a.blocks }, options)
      } else {
        const text = a.text ?? ''
        const leaks = scanApprovalProbe(a.conversation, text, options)
        if (leaks.length > 0) refuse('request_approval', leaks)
        const rich = richOf(text, a.markdown)
        content = { text, ...(rich !== undefined && { rich }) }
      }
      return facade.request(a.conversation, {
        ...content,
        options,
        ...(a.thread !== undefined && { thread: a.thread }),
        ...(a.mentions !== undefined && { mentions: a.mentions }),
        ...(a.needed !== undefined && { needed: a.needed }),
        ...(a.answerers !== undefined && { answerers: answerersOf(a.answerers, a.needed) }),
      })
    }),
  )

  server.registerTool('wait_for_approval', TOOL_SPECS.wait_for_approval, async (a, ctx) => {
    let facade: ApprovalFacade
    try {
      facade = approvals()
    } catch (err) {
      return failed((err as ToolFail).code)
    }
    const seconds = Math.min(a.timeout_s ?? WAIT_DEFAULT_S, WAIT_MAX_S)
    return run('wait_for_approval', async (): Promise<McpWaitForApprovalResult> => {
      const out = await waits.approval({ conversation: a.conversation, id: a.id }, () => facade.state(a.conversation, a.id), seconds * 1000, ctx.mcpReq.signal)
      switch (out.kind) {
        case 'revoked':
          throw new ToolFail('revoked')
        case 'closed':
          throw new ToolFail('unavailable')
        case 'timedOut':
          // A card with `needed`: the state so far comes with it (ADR-104 I6).
          return out.status?.approval.needed !== undefined
            ? { conversation: a.conversation, id: a.id, timedOut: true, approval: out.status.approval }
            : { conversation: a.conversation, id: a.id, timedOut: true }
        case 'settled':
          return out.status
      }
    })
  })

  server.registerTool('close_approval', TOOL_SPECS.close_approval, (a) =>
    run('close_approval', async (): Promise<McpCloseApprovalResult> => {
      const facade = approvals()
      if (a.text !== undefined) textOk(a.text)
      let m: ApiMessage
      if (a.blocks) {
        const { text, blocks } = approvalWrite('close_approval', { ...a, blocks: a.blocks }, [])
        m = await facade.close(a.conversation, a.id, text, undefined, blocks)
      } else {
        let rich: ReturnType<typeof richOf>
        if (a.text !== undefined) {
          preflight('close_approval', a.conversation, a.text)
          rich = richOf(a.text, a.markdown)
        }
        if (a.blocks === null) {
          // The request shows this text with its format: a shape only the formatted text has is refused too.
          const leaks = rich === undefined ? [] : scanApprovalProbe(a.conversation, a.text ?? '', [], undefined, rich)
          if (leaks.length > 0) refuse('close_approval', leaks)
          m = await facade.close(a.conversation, a.id, a.text, rich, null)
        } else {
          m = await facade.close(a.conversation, a.id, a.text, rich)
        }
      }
      const status: ApiApprovalStatus = { conversation: m.conversation, id: m.id, approval: m.approval ?? { options: [] } }
      return status
    }),
  )

  server.registerTool('set_panel', TOOL_SPECS.set_panel, (a) =>
    run('set_panel', (): Promise<McpSetPanelResult> => {
      const facade = boards()
      if (a.text.trim() === '') throw new ToolFail('invalid_argument')
      if (Buffer.byteLength(a.text, 'utf8') > PANEL_TEXT_MAX) throw new ToolFail('payload_too_large')
      const leaks = scanPanelProbe(a.conversation, a.text, a.title)
      if (leaks.length > 0) refuse('set_panel', leaks)
      const rich = richOf(a.text, a.markdown)
      return facade.set(a.conversation, { text: a.text, ...(rich !== undefined && { rich }), ...(a.title !== undefined && { title: a.title }) })
    }),
  )

  server.registerTool('clear_panel', TOOL_SPECS.clear_panel, (a) =>
    run('clear_panel', async (): Promise<McpClearPanelResult> => {
      const out = await boards().clear(a.conversation)
      return { conversation: out.conversation, pending: out.pending }
    }),
  )

  server.registerTool('set_commands', TOOL_SPECS.set_commands, (a) =>
    run('set_commands', (): Promise<McpSetCommandsResult> => {
      const facade = commandSet()
      // The native rules and leak-scan, before the facade.
      const set = validateCommands(a.commands)
      const leaks = scanCommandsProbe(set)
      if (leaks.length > 0) refuse('set_commands', leaks)
      return facade.set(set)
    }),
  )

  server.registerTool('clear_commands', TOOL_SPECS.clear_commands, () =>
    run('clear_commands', async (): Promise<McpClearCommandsResult> => (await commandSet().clear()) ?? { pending: 0 }),
  )
}
