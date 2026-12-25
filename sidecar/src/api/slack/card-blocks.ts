// Block Kit ↔ the blocks of a card. Pure; slack/chat.ts decides the target and sends, slack/translate.ts reads.
//
// Inbound (chat.postMessage, chat.update and the response_url):
// - a call is STRUCTURED when one of its blocks is an `alert`, a `container`, a `plan`, a `task_card` or a
//   `section` whose `fields` is a non-empty list. Nothing else counts;
// - each block becomes zero or more blocks of the card, in order: `header`, `section`, `context`, `alert`,
//   `container`, `plan` and `task_card` one to one; `rich_text` and `markdown` one or more sections. `divider` is
//   dropped; any other type is dropped with `blocks_unsupported:<type>`. `sources`, `icon` and `hide_title: true`
//   are ignored with a warning; `block_id`, `width`, `has_header_divider`, `expand`, `verbatim` and `emoji`
//   without one;
// - headers, alerts, titles and subtitles are plain: the text without its marks, a mention as `@name`;
// - an empty piece is dropped, and so is a container with no child left (`blocks_unsupported:container`). A
//   MALFORMED value (another type of text object, a text that is not a string, a level or a status outside the
//   list, a missing `task_id`) is `invalid_blocks`, checked here because the conversion would erase it. The
//   limits are checked on the converted card, by the shared validator (core/cards.ts);
// - a `rich_text`, a `markdown` or a text longer than a section takes becomes several sections (`sectionsOf`).
//
// Outbound (reads): the reverse. The text of a section, a field and a context is mrkdwn with no mention token: a
// person is plain `@name`, since a card stores no position of a mention. `details` and `output` are `rich_text`,
// lists with their levels.
import type { CardBlock, CardInnerBlock, CardTask, CardText, RichBlock, RichDoc, RichInline } from '@tayet/shared'
import type { ApiCardBlock, ApiCardInnerBlock, ApiCardTask, ApiCardText } from '../contract'
import { markdownBlock, richText, textPiece, type BlockResolve, type Piece } from './blocks'
import type { SlackCardBlock, SlackCardInnerBlock, SlackCardTask, SlackMrkdwn, SlackRichElement, SlackRichInline, SlackRichSection, SlackRichText, SlackTextStyle } from './contract'
import { SlackError } from './errors'
import { richToMrkdwn, richToPlain } from './mrkdwn'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | undefined => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined)

const invalid = (): never => {
  throw new SlackError('invalid_blocks')
}
const object = (v: unknown): Obj => obj(v) ?? invalid()
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : invalid())
const string = (v: unknown): string => (typeof v === 'string' ? v : invalid())
const named = (v: unknown): void => {
  if (string(v).trim() === '') invalid()
}
const flag = (v: unknown): boolean => (v === undefined ? false : typeof v === 'boolean' ? v : invalid())

// ── What is structured ───────────────────────────────────────────────────────────────────────────

const TRIGGERS: ReadonlySet<unknown> = new Set(['alert', 'container', 'plan', 'task_card'])

export const isStructured = (blocks: readonly unknown[]): boolean =>
  blocks.some((raw) => {
    const b = obj(raw)
    return b !== undefined && (TRIGGERS.has(b.type) || (b.type === 'section' && Array.isArray(b.fields) && b.fields.length > 0))
  })

const isTrigger = (b: CardBlock): boolean => (b.kind === 'section' ? (b.fields?.length ?? 0) > 0 : b.kind !== 'header' && b.kind !== 'context')

// ── Long texts ───────────────────────────────────────────────────────────────────────────────────

// The longest text of a section, in characters of its plain form.
export const SECTION_TEXT_MAX = 3000

// The size ceiling of a card, in bytes: sections with more characters than this never fit, and the cut stops there.
const CARD_BYTES_MAX = 32 * 1024

// A part of a long code can be spaces only, and a section takes no blank text: its text then ends in this mark,
// which has no width and is not a space. The formatted code, which people see, stays as it was sent.
const BLANK_MARK = '\u200b'

// The characters of a section's text, the mark of a blank one included.
const lengthOf = (doc: RichDoc): number => {
  const text = richToPlain(doc)
  return [...text].length + (text.trim() === '' ? 1 : 0)
}

// The characters of a node by position: its texts, with one line break between two items or two blocks.
const inlineChars = (nodes: readonly RichInline[]): string[] =>
  nodes.flatMap((n) => ('children' in n ? inlineChars(n.children) : [...richToPlain([{ t: 'p', children: [n] }])]))
const joined = (parts: string[][]): string[] => parts.flatMap((p, i) => (i === 0 ? p : ['\n', ...p]))
function charsOf(block: RichBlock): string[] {
  switch (block.t) {
    case 'p':
      return inlineChars(block.children)
    case 'codeblock':
      return [...block.text]
    case 'quote':
      return joined(block.children.map(charsOf))
    case 'ul':
    case 'ol':
      return joined(block.items.map((item) => joined(item.map(charsOf))))
  }
}

// What each part has between two positions: `gap` is the line break between parts.
function sliceEach<T>(parts: readonly T[], size: (part: T) => number, cut: (part: T, from: number, to: number) => T, from: number, to: number, gap: number): T[] {
  const out: T[] = []
  let at = 0
  for (const part of parts) {
    const end = at + size(part)
    if (Math.max(from, at) < Math.min(to, end)) out.push(from <= at && end <= to ? part : cut(part, Math.max(from - at, 0), Math.min(to, end) - at))
    at = end + gap
  }
  return out
}

const sliceInline = (nodes: readonly RichInline[], from: number, to: number): RichInline[] =>
  sliceEach(
    nodes,
    (n) => inlineChars([n]).length,
    (n, a, b): RichInline => {
      if ('children' in n) return { ...n, children: sliceInline(n.children, a, b) }
      const text = inlineChars([n]).slice(a, b).join('')
      return n.t === 'code' ? { t: 'code', text } : { t: 'text', text }
    },
    from,
    to,
    0,
  )
const sliceBlocks = (blocks: readonly RichBlock[], from: number, to: number): RichBlock[] => sliceEach(blocks, (b) => charsOf(b).length, slice, from, to, 1)
function slice(block: RichBlock, from: number, to: number): RichBlock {
  switch (block.t) {
    case 'p':
      return { t: 'p', children: sliceInline(block.children, from, to) }
    case 'codeblock':
      return { ...block, text: [...block.text].slice(from, to).join('') }
    case 'quote':
      return { t: 'quote', children: sliceBlocks(block.children, from, to) }
    case 'ul':
    case 'ol':
      return { t: block.t, items: sliceEach(block.items, (item) => joined(item.map(charsOf)).length, sliceBlocks, from, to, 1) }
  }
}

// One block over the limit: cut at the last line break before the limit, or at the limit when there is none.
// Every part keeps the block's kind. A position is a whole character, never half of a surrogate pair. Parts of a
// paragraph that would be blank are skipped: no section takes them. The line break of a cut stays at the end of its
// part in a code, where it is content; in any other block the two sections stand for it.
function* cutBlock(block: RichBlock): Generator<RichBlock> {
  let rest = block
  while (lengthOf([rest]) > SECTION_TEXT_MAX) {
    const chars = charsOf(rest)
    const lead = rest.t === 'p' ? chars.findIndex((c) => c.trim() !== '') : 0
    if (lead < 0) return
    if (lead >= SECTION_TEXT_MAX) {
      rest = slice(rest, lead - (lead % SECTION_TEXT_MAX), chars.length)
      continue
    }
    // The most characters whose part fits, with the prefixes the plain form adds to a quote and a list.
    let fits = 1
    let over = Math.min(chars.length, SECTION_TEXT_MAX) + 1
    while (over - fits > 1) {
      const mid = Math.floor((fits + over) / 2)
      if (lengthOf([slice(rest, 0, mid)]) <= SECTION_TEXT_MAX) fits = mid
      else over = mid
    }
    const kept = rest.t === 'codeblock' ? 1 : 0
    const line = chars.lastIndexOf('\n', fits - kept)
    yield slice(rest, 0, line > 0 ? line + kept : fits)
    rest = slice(rest, line > 0 ? line + 1 : fits, chars.length)
  }
  yield rest
}

// A document as the sections that hold it whole, filled in order between its blocks. A blank document has none; a
// blank part of another has one only when it is code, where a space is content. Only what a section holds counts
// towards the ceiling.
export function sectionsOf(doc: RichDoc): Extract<CardInnerBlock, { kind: 'section' }>[] {
  if (richToPlain(doc).trim() === '') return []
  const out: Extract<CardInnerBlock, { kind: 'section' }>[] = []
  let total = 0
  let part: RichDoc = []
  // The stored form of a code loses one line break at its end when it is read: a part that ends in one takes another.
  const cut = new Set<RichBlock>()
  const stored = (b: RichBlock): RichBlock => (b.t === 'codeblock' && cut.has(b) && b.text.endsWith('\n') ? { ...b, text: `${b.text}\n` } : b)
  const close = (): void => {
    const code = part.some((b) => b.t === 'codeblock' && b.text !== '')
    const text = cardText(part) ?? (code ? { text: richToPlain(part) + BLANK_MARK, rich: part } : undefined)
    part = []
    if (text === undefined) return
    total += [...text.text].length
    if (total > CARD_BYTES_MAX) throw new SlackError('msg_blocks_too_long')
    out.push({ kind: 'section', text: { ...text, ...(text.rich !== undefined && { rich: text.rich.map(stored) }) } })
  }
  for (const block of doc) {
    const long = lengthOf([block]) > SECTION_TEXT_MAX
    for (const piece of long ? cutBlock(block) : [block]) {
      if (long) cut.add(piece)
      if (part.length > 0 && lengthOf([...part, piece]) > SECTION_TEXT_MAX) close()
      part.push(piece)
    }
  }
  close()
  return out
}

// ── Inbound ──────────────────────────────────────────────────────────────────────────────────────

export interface CardRead {
  // Absent when nothing structured is left: the call is then a text.
  blocks?: CardBlock[]
  mentions: string[]
  warnings: string[]
}

// A document as a text of the card; undefined when it has nothing to show.
function cardText(doc: RichDoc): CardText | undefined {
  const text = richToPlain(doc)
  if (text.trim() === '') return undefined
  const plain = doc.length === 1 && doc[0]?.t === 'p' && doc[0].children.every((n) => n.t === 'text')
  return { text, ...(!plain && { rich: doc }) }
}

const LEVELS: ReadonlySet<unknown> = new Set([1, 2, 3, 4])
const ALERT_LEVELS: ReadonlySet<unknown> = new Set(['default', 'info', 'warning', 'error', 'success'])
const STATUS: ReadonlyMap<unknown, CardTask['status']> = new Map<unknown, CardTask['status']>([
  ['pending', 'pending'],
  ['in_progress', 'running'],
  ['complete', 'done'],
  ['error', 'error'],
])
const STYLES: ReadonlySet<unknown> = new Set(['bullet', 'ordered'])

const INLINE_STYLES = ['bold', 'italic', 'strike', 'code'] as const
const RANGES: ReadonlySet<unknown> = new Set(['here', 'channel', 'everyone'])

// The shape of an inline element, for each type the reader draws; any other type is dropped, as in a text message.
function checkInline(raw: unknown): void {
  const e = object(raw)
  if (e.style !== undefined) {
    const style = object(e.style)
    for (const s of INLINE_STYLES) flag(style[s])
  }
  switch (string(e.type)) {
    case 'text':
      string(e.text)
      break
    case 'link':
      named(e.url)
      if (e.text !== undefined) string(e.text)
      break
    case 'user':
      named(e.user_id)
      break
    case 'channel':
      named(e.channel_id)
      break
    case 'emoji':
      named(e.name)
      if (e.skin_tone !== undefined && typeof e.skin_tone !== 'number') invalid()
      break
    case 'broadcast':
      if (!RANGES.has(e.range)) invalid()
      break
  }
}

// The shape of a `rich_text` block: the reader below skips what it does not know, so a malformed one is refused
// first.
function checkRichText(v: unknown): Obj {
  const block = object(v)
  if (block.type !== 'rich_text') invalid()
  const inline = (raw: unknown): void => list(raw).forEach(checkInline)
  for (const raw of list(block.elements)) {
    const e = object(raw)
    switch (e.type) {
      case 'rich_text_section':
      case 'rich_text_quote':
      case 'rich_text_preformatted':
        inline(e.elements)
        break
      case 'rich_text_list':
        if (!STYLES.has(e.style) || (e.indent !== undefined && !(Number.isInteger(e.indent) && (e.indent as number) >= 0))) invalid()
        for (const item of list(e.elements)) {
          const section = object(item)
          if (section.type !== 'rich_text_section') invalid()
          inline(section.elements)
        }
        break
      default:
        invalid()
    }
  }
  return block
}

export function readCardBlocks(blocks: readonly unknown[], resolve: BlockResolve): CardRead {
  const mentions: string[] = []
  const warnings: string[] = []
  const warn = (type: string): void => {
    const w = `blocks_unsupported:${type}`
    if (!warnings.includes(w)) warnings.push(w)
  }
  const taken = (piece: Piece): RichDoc => {
    for (const m of piece.mentions) if (!mentions.includes(m)) mentions.push(m)
    return piece.doc
  }
  // A text object: `mrkdwn` or `plain_text`, with a string.
  const textDoc = (v: unknown): RichDoc => {
    const t = object(v)
    if (t.type !== 'mrkdwn' && t.type !== 'plain_text') invalid()
    string(t.text)
    return taken(textPiece(t, resolve))
  }
  const plain = (v: unknown): string => richToPlain(textDoc(v))
  const optional = <T>(v: unknown, read: (v: unknown) => T): T | undefined => (v === undefined ? undefined : read(v))
  const formatted = (v: unknown): CardText | undefined => cardText(taken(richText(checkRichText(v), resolve, true)))
  // The ceiling is a card's, and whether this is one is known only when every block is read. Until then one
  // section stands for a text over it, so that a container that holds nothing else still counts.
  let tooLong: SlackError | undefined
  const sections = (doc: RichDoc): CardInnerBlock[] => {
    try {
      return sectionsOf(doc)
    } catch (err) {
      if (!(err instanceof SlackError)) throw err
      tooLong = err
      return [{ kind: 'section', text: { text: '…' } }]
    }
  }

  const task = (v: unknown): CardTask => {
    const t = object(v)
    if (t.sources !== undefined) warn('sources')
    if (t.icon !== undefined) warn('icon')
    if (flag(t.hide_title)) warn('hide_title')
    const id = string(t.task_id)
    const title = string(t.title)
    const status = STATUS.get(t.status) ?? invalid()
    const details = optional(t.details, formatted)
    const output = optional(t.output, formatted)
    return { id, title, status, ...(details !== undefined && { details }), ...(output !== undefined && { output }) }
  }

  // The blocks a container takes too; undefined for any other type.
  const inner = (b: Obj): CardInnerBlock[] | undefined => {
    switch (b.type) {
      case 'header': {
        if (b.level !== undefined && !LEVELS.has(b.level)) invalid()
        return [{ kind: 'header', text: plain(b.text), ...(b.level !== undefined && { level: b.level as 1 | 2 | 3 | 4 }) }]
      }
      case 'section': {
        const accessory = obj(b.accessory)
        if (accessory !== undefined) warn(typeof accessory.type === 'string' && accessory.type !== '' ? accessory.type : 'accessory')
        const text = optional(b.text, (v) => cardText(textDoc(v)))
        const fields = (optional(b.fields, list) ?? []).flatMap((f) => cardText(textDoc(f)) ?? [])
        return text === undefined && fields.length === 0 ? [] : [{ kind: 'section', ...(text !== undefined && { text }), ...(fields.length > 0 && { fields }) }]
      }
      case 'context': {
        const items = list(b.elements).flatMap((raw): Extract<CardInnerBlock, { kind: 'context' }>['items'] => {
          const e = object(raw)
          if (e.type === 'image') return string(e.alt_text).trim() === '' ? [] : [{ kind: 'image', alt: string(e.alt_text) }]
          const text = cardText(textDoc(e))
          return text === undefined ? [] : [{ kind: 'text', ...text }]
        })
        return items.length === 0 ? [] : [{ kind: 'context', items }]
      }
      case 'rich_text':
        return sections(taken(richText(checkRichText(b), resolve)))
      case 'markdown':
        string(b.text)
        return sections(taken(markdownBlock(b, resolve)))
      case 'divider':
        return []
      default:
        return undefined
    }
  }
  const dropped = (b: Obj): [] => {
    warn(typeof b.type === 'string' && b.type !== '' ? b.type : 'unknown')
    return []
  }

  const container = (b: Obj): CardBlock[] => {
    if (b.icon !== undefined) warn('icon')
    const title = b.rich_text_title !== undefined ? richToPlain(taken(richText(checkRichText(b.rich_text_title), resolve))) : plain(b.title)
    const subtitle = optional(b.subtitle, plain)
    const collapsible = flag(b.is_collapsible)
    const collapsed = flag(b.default_collapsed) && collapsible
    const children = list(b.child_blocks).flatMap((raw) => {
      const child = object(raw)
      return inner(child) ?? dropped(child)
    })
    if (children.length === 0) return dropped(b)
    return [{ kind: 'container', title, ...(subtitle !== undefined && subtitle.trim() !== '' && { subtitle }), collapsible, collapsed, blocks: children }]
  }

  const out = blocks.flatMap((raw): CardBlock[] => {
    const b = object(raw)
    switch (b.type) {
      case 'alert': {
        const level = b.level ?? 'default'
        if (b.level === null || !ALERT_LEVELS.has(level)) invalid()
        return [{ kind: 'alert', text: plain(b.text), level: level as Extract<CardBlock, { kind: 'alert' }>['level'] }]
      }
      case 'container':
        return container(b)
      case 'task_card':
        return [{ kind: 'task', task: task(b) }]
      case 'plan':
        return [{ kind: 'plan', title: string(b.title), tasks: list(b.tasks).map(task) }]
      default:
        return inner(b) ?? dropped(b)
    }
  })
  if (!out.some(isTrigger)) return { mentions, warnings }
  if (tooLong !== undefined) throw tooLong
  return { blocks: out, mentions, warnings }
}

// ── Outbound ─────────────────────────────────────────────────────────────────────────────────────

const plainText = (text: string) => ({ type: 'plain_text' as const, text })
const mrkdwn = ({ text, rich }: ApiCardText): SlackMrkdwn => ({ type: 'mrkdwn', text: richToMrkdwn(text, rich, [], { person: () => undefined }) })

const STYLE_OF = { strong: 'bold', em: 'italic', strike: 'strike' } as const

function richInlines(nodes: readonly RichInline[], style: SlackTextStyle = {}): SlackRichInline[] {
  const styled = (s: SlackTextStyle) => (Object.keys(s).length > 0 ? { style: s } : {})
  return nodes.flatMap((n): SlackRichInline[] => {
    switch (n.t) {
      case 'strong':
      case 'em':
      case 'strike':
        return richInlines(n.children, { ...style, [STYLE_OF[n.t]]: true })
      case 'link':
        return [{ type: 'link', url: n.href, text: inlineChars(n.children).join(''), ...styled(style) }]
      case 'code':
        return [{ type: 'text', text: n.text, ...styled({ ...style, code: true }) }]
      default: {
        const text = inlineChars([n]).join('')
        return text === '' ? [] : [{ type: 'text', text, ...styled(style) }]
      }
    }
  })
}

// Blocks in a place that holds one line of elements only (a list item, a quote): side by side, a line apart.
const flatInlines = (blocks: readonly RichBlock[]): SlackRichInline[] =>
  blocks.flatMap((b, i) => [...(i > 0 ? [{ type: 'text' as const, text: '\n' }] : []), ...(b.t === 'p' ? richInlines(b.children) : [{ type: 'text' as const, text: richToPlain([b]) }])])

const isList = (b: RichBlock): b is Extract<RichBlock, { t: 'ul' | 'ol' }> => b.t === 'ul' || b.t === 'ol'

function listElements(block: Extract<RichBlock, { t: 'ul' | 'ol' }>, indent: number): SlackRichElement[] {
  const out: SlackRichElement[] = []
  let run: SlackRichSection[] = []
  const flush = (): void => {
    if (run.length > 0) out.push({ type: 'rich_text_list', style: block.t === 'ol' ? 'ordered' : 'bullet', indent, elements: run })
    run = []
  }
  for (const item of block.items) {
    run.push({ type: 'rich_text_section', elements: flatInlines(item.filter((b) => !isList(b))) })
    const nested = item.filter(isList)
    if (nested.length === 0) continue
    flush()
    for (const n of nested) out.push(...listElements(n, indent + 1))
  }
  flush()
  return out
}

function slackRichText({ text, rich }: ApiCardText): SlackRichText {
  const doc = Array.isArray(rich) && rich.length > 0 ? (rich as RichDoc) : [{ t: 'p' as const, children: [{ t: 'text' as const, text }] }]
  return {
    type: 'rich_text',
    elements: doc.flatMap((b): SlackRichElement[] => {
      switch (b.t) {
        case 'p':
          return [{ type: 'rich_text_section', elements: richInlines(b.children) }]
        case 'codeblock':
          return [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: b.text }] }]
        case 'quote':
          return [{ type: 'rich_text_quote', elements: flatInlines(b.children) }]
        case 'ul':
        case 'ol':
          return listElements(b, 0)
      }
    }),
  }
}

const slackTask = ({ task_id, title, status, details, output }: ApiCardTask): SlackCardTask => ({
  task_id,
  title,
  status,
  ...(details !== undefined && { details: slackRichText(details) }),
  ...(output !== undefined && { output: slackRichText(output) }),
})

function slackInner(b: ApiCardInnerBlock): SlackCardInnerBlock {
  switch (b.type) {
    case 'header':
      return { type: 'header', text: plainText(b.text), ...(b.level !== undefined && { level: b.level }) }
    case 'section':
      return { type: 'section', ...(b.text !== undefined && { text: mrkdwn(b.text) }), ...(b.fields !== undefined && { fields: b.fields.map(mrkdwn) }) }
    case 'context':
      return { type: 'context', elements: b.elements.map((e) => (e.type === 'image' ? { type: 'image', alt_text: e.alt_text } : mrkdwn(e))) }
  }
}

// The blocks of a card or of a request, as a read returns them.
export function slackBlocks(blocks: readonly ApiCardBlock[]): SlackCardBlock[] {
  return blocks.map((b): SlackCardBlock => {
    switch (b.type) {
      case 'alert':
        return { type: 'alert', text: plainText(b.text), level: b.level }
      case 'container':
        return {
          type: 'container',
          title: plainText(b.title),
          ...(b.subtitle !== undefined && { subtitle: plainText(b.subtitle) }),
          child_blocks: b.child_blocks.map(slackInner),
          ...(b.is_collapsible === true && { is_collapsible: true }),
          ...(b.default_collapsed === true && { default_collapsed: true }),
        }
      case 'task_card':
        return { type: 'task_card', ...slackTask(b) }
      case 'plan':
        return { type: 'plan', title: b.title, tasks: b.tasks.map(slackTask) }
      default:
        return slackInner(b)
    }
  })
}
