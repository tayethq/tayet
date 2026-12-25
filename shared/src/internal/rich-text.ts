import type { RichDoc, RichBlock, RichInline } from '../domain'
import { safeHref } from '../href'
import { MENTIONS_MAX } from './product-events'

// ── Rich-text boundary (ADR-012, Opção C) ───────────────────────────────────────────────────
// This module owns the HTML format identifier and the conversion between formatted_body and RichDoc.
// The ACL barrel carries only the structured document.
//
// INBOUND is fail-closed BY CONSTRUCTION: a hand-rolled, allowlist-driven parser maps a bounded
// set of tags to known nodes; everything else is dropped (dangerous subtrees like <script> wholesale,
// other unknown wrappers unwrapped to their safe text). There is NO HTML string in the output and
// NO dangerouslySetInnerHTML anywhere — XSS is structurally impossible. We do NOT use DOMParser:
// translateBody runs in Node (integration tests) as well as the browser, so the parser must be
// environment-agnostic.
//
// Tool-drift (matrix-js-sdk 41.x): the rich content lives in `format: org.matrix.custom.html` +
// `formatted_body` on the message content, and for an EDIT inside `m.new_content` (not the top-level
// content). translateBody is the single inbound entry point and is fed the right dict by the caller
// (the m.new_content dict for edits), so this module only ever sees "a content object" and reads the
// same two fields regardless.

const MATRIX_HTML_FORMAT = 'org.matrix.custom.html'

// Extract a RichDoc from a Matrix message-content object, or undefined when there is no rich
// content (then the domain carries only the plain `text`). The literals stay confined here.
export type MentionAnchor = (index: number, text: string) => Extract<RichInline, { t: 'mention' }> | undefined

export function isHtmlFormat(value: unknown): boolean {
  return value === MATRIX_HTML_FORMAT
}

export function richFromContent(content: Record<string, unknown>, anchor?: MentionAnchor): RichDoc | undefined {
  if (!isHtmlFormat(content['format'])) return undefined
  const formattedBody = content['formatted_body']
  if (typeof formattedBody !== 'string') return undefined
  return htmlToRichDoc(formattedBody, anchor)
}

// ── Tokenizer ───────────────────────────────────────────────────────────────────────────────
type Token =
  | { k: 'text'; text: string }
  | { k: 'start'; name: string; attrs: Record<string, string>; mentionIndex?: number; self: boolean }
  | { k: 'end'; name: string }

// Void elements never have children/closing tags.
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'wbr'])

// Find the index of the '>' that closes the tag opening at `start` ('<'), respecting quoted
// attribute values so a `>` inside an attribute does not end the tag early (a known XSS trick).
function findTagEnd(html: string, start: number): number {
  let quote: string | undefined
  for (let i = start + 1; i < html.length; i++) {
    const c = html[i]
    if (quote) {
      if (c === quote) quote = undefined
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '>') {
      return i
    }
  }
  return -1
}

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  let m: RegExpExecArray | null
  ATTR_RE.lastIndex = 0
  while ((m = ATTR_RE.exec(s)) !== null) {
    const name = m[1]!.toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    if (!(name in out)) out[name] = decodeEntities(value)
  }
  return out
}

function tokenize(html: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      tokens.push({ k: 'text', text: html.slice(i) })
      break
    }
    if (lt > i) tokens.push({ k: 'text', text: html.slice(i, lt) })
    // Comment / CDATA / doctype — skipped entirely.
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end === -1 ? html.length : end + 3
      continue
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt)
      i = end === -1 ? html.length : end + 1
      continue
    }
    const gt = findTagEnd(html, lt)
    if (gt === -1) {
      tokens.push({ k: 'text', text: html.slice(lt) })
      break
    }
    let raw = html.slice(lt + 1, gt).trim()
    i = gt + 1
    if (raw.startsWith('/')) {
      tokens.push({ k: 'end', name: raw.slice(1).trim().toLowerCase() })
      continue
    }
    const self = raw.endsWith('/')
    if (self) raw = raw.slice(0, -1)
    // Hyphens are part of a tag name (custom elements): <mx-reply> must tokenize as ONE name so
    // its HARD_DROP entry matches — as "mx" + stray attr it would be unwrapped, duplicating the
    // quoted fallback (PLANO-FASE-1-REPLY §2.3).
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw)
    if (!nameMatch) continue
    const name = nameMatch[1]!.toLowerCase()
    const attributes = raw.slice(nameMatch[1]!.length)
    const attrs = parseAttrs(attributes)
    // Check the original attribute list: the ordinary parser keeps only the first value per name.
    const index = attrs['data-tayet-mention']
    const mentionIndex = name === 'span' && !self && index !== undefined &&
      /^\s+data-tayet-mention\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)\s*$/i.test(attributes) &&
      /^(0|[1-9][0-9]?)$/.test(index) && Number(index) < MENTIONS_MAX ? Number(index) : undefined
    tokens.push({ k: 'start', name, attrs, mentionIndex, self: self || VOID.has(name) })
  }
  return tokens
}

// ── Tree ───────────────────────────────────────────────────────────────────────────────────
type DomNode =
  | { type: 'text'; text: string }
  | { type: 'element'; tag: string; attrs: Record<string, string>; mentionIndex?: number; children: DomNode[] }

// A tag that cannot appear inside a <p> (would imply-close it). Keeps malformed input sane.
const BLOCKISH = new Set(['p', 'ul', 'ol', 'li', 'blockquote', 'pre', 'div'])

function buildTree(tokens: Token[]): DomNode[] {
  const root: { type: 'element'; tag: ''; attrs: Record<string, string>; mentionIndex?: number; children: DomNode[] } = {
    type: 'element',
    tag: '',
    attrs: {},
    children: [],
  }
  const stack: Array<typeof root | Extract<DomNode, { type: 'element' }>> = [root]
  const top = (): (typeof stack)[number] => stack[stack.length - 1]!

  // Each opening is pushed and popped once, even with repeated unmatched closing tags.
  const open = new Map<string, number[]>()
  const pop = () => {
    const element = stack.pop()!
    const indices = open.get(element.tag)!
    indices.pop()
    if (!indices.length) open.delete(element.tag)
  }

  for (const t of tokens) {
    if (t.k === 'text') {
      top().children.push({ type: 'text', text: t.text })
      continue
    }
    if (t.k === 'start') {
      // Imply-close an open <li> when a sibling <li> starts, and an open <p> when a block starts.
      while (
        stack.length > 1 &&
        ((t.name === 'li' && top().tag === 'li') || (BLOCKISH.has(t.name) && top().tag === 'p'))
      ) {
        pop()
      }
      const el: Extract<DomNode, { type: 'element' }> = {
        type: 'element',
        tag: t.name,
        attrs: t.attrs,
        mentionIndex: t.mentionIndex,
        children: [],
      }
      top().children.push(el)
      if (!t.self) {
        const indices = open.get(t.name)
        if (indices) indices.push(stack.length)
        else open.set(t.name, [stack.length])
        stack.push(el)
      }
      continue
    }
    // end tag: close down to the nearest matching open element, if any.
    const index = open.get(t.name)?.at(-1)
    if (index !== undefined) while (stack.length > index) pop()
  }
  return root.children
}

// ── Entity decoding ──────────────────────────────────────────────────────────────────────────
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      try {
        return Number.isFinite(code) ? String.fromCodePoint(code) : m
      } catch {
        return m
      }
    }
    return NAMED[e] ?? m
  })
}

// ── Allowlist mapping (HTML tree → RichDoc) ───────────────────────────────────────────────────
// Dangerous/active-content elements: drop the element AND its subtree (the text is code/markup, not
// content). Everything else that is not a known node is UNWRAPPED (its safe text/known descendants
// are kept; the tag and all its attributes are discarded) — fail-closed without gratuitous loss.
const HARD_DROP = new Set([
  'script',
  'style',
  'head',
  'title',
  'textarea',
  'iframe',
  'object',
  'embed',
  'template',
  'noscript',
  'svg',
  'math',
  'meta',
  'link',
  // The legacy reply fallback wrapper (PLANO-FASE-1-REPLY §2.3): the quoted block inside <mx-reply> is
  // REPRESENTATION of the reply relation, not content — same criterion as <script> (element AND
  // subtree discarded). The default unwrap would duplicate the quoted text inside the bubble;
  // the reply itself reaches the domain as Message.replyTo, minted from m.in_reply_to.
  'mx-reply',
])

const INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'del', 's', 'strike', 'code', 'a', 'br', 'span', 'u'])

const MAX_DEPTH = 100

// Only http(s)/mailto links survive. javascript:/data:/vbscript:/file: (and anything else) are
// rejected — the <a> is unwrapped to its text, so no dangerous href ever reaches a node. This is
// the construction behind the XSS negative gate (PLANO §5.3). matrix.to is refused as well (P1,
// PLANO-AGENTES §0.3.15 item 4): the predicate is ../href.ts, shared with the parser.
function sanitizeHref(href: string | undefined): string | undefined {
  if (typeof href !== 'string') return undefined
  const h = href.trim()
  if (!h) return undefined
  if (safeHref(h)) return h
  return undefined
}

function whitespaceCollapse(s: string): string {
  return s.replace(/\s+/g, ' ')
}

function textToInline(raw: string): RichInline[] {
  const text = whitespaceCollapse(decodeEntities(raw))
  return text ? [{ t: 'text', text }] : []
}

// Unwrap selected elements in document order without using the call stack for HTML nesting.
function* unwrap(nodes: DomNode[], shouldUnwrap: (tag: string) => boolean): Generator<DomNode> {
  const stack = [nodes.values()]
  while (stack.length) {
    const next = stack.at(-1)!.next()
    if (next.done) stack.pop()
    else if (next.value.type === 'element' && shouldUnwrap(next.value.tag)) stack.push(next.value.children.values())
    else yield next.value
  }
}

// Verbatim text content for <code>/<pre> (no whitespace collapse, <br> becomes a newline).
function rawText(nodes: DomNode[]): string {
  const out: string[] = []
  for (const n of unwrap(nodes, (tag) => tag !== 'br' && !HARD_DROP.has(tag))) {
    if (n.type === 'text') out.push(decodeEntities(n.text))
    else if (n.tag === 'br') out.push('\n')
  }
  return out.join('')
}

function mapInline(nodes: DomNode[], depth: number, anchor?: MentionAnchor): RichInline[] {
  if (depth > MAX_DEPTH) return []
  const out: RichInline[] = []
  for (const n of nodes) {
    if (n.type === 'text') {
      out.push(...textToInline(n.text))
      continue
    }
    const tag = n.tag
    if (HARD_DROP.has(tag)) continue
    if (tag === 'br') {
      out.push({ t: 'text', text: '\n' })
    } else if (tag === 'strong' || tag === 'b') {
      out.push({ t: 'strong', children: mapInline(n.children, depth + 1, anchor) })
    } else if (tag === 'em' || tag === 'i') {
      out.push({ t: 'em', children: mapInline(n.children, depth + 1, anchor) })
    } else if (tag === 'del' || tag === 's' || tag === 'strike') {
      out.push({ t: 'strike', children: mapInline(n.children, depth + 1, anchor) })
    } else if (tag === 'code') {
      out.push({ t: 'code', text: rawText(n.children) })
    } else if (tag === 'a') {
      const href = sanitizeHref(n.attrs['href'])
      const children = mapInline(n.children, depth + 1)
      // Safe href → a link node; otherwise unwrap (keep the visible text, drop the href).
      if (href) out.push({ t: 'link', href, children })
      else out.push(...children)
    } else if (anchor && tag === 'span' && Object.hasOwn(n.attrs, 'data-tayet-mention')) {
      const children = mapInline(n.children, depth + 1)
      const child = children[0]
      const mention = n.mentionIndex !== undefined && n.children.length === 1 && n.children[0]?.type === 'text' &&
        children.length === 1 && child?.t === 'text' ? anchor(n.mentionIndex, child.text) : undefined
      if (mention) out.push(mention)
      else out.push(...children)
    } else {
      // Unknown/neutral inline wrapper (span, u, …) → unwrap to its inline children.
      out.push(...mapInline(n.children, depth + 1, tag === 'pre' ? undefined : anchor))
    }
  }
  return out
}

export function isInlineEmpty(inline: RichInline[]): boolean {
  return inline.every((n) => {
    if (n.t === 'text') return n.text.trim() === ''
    if (n.t === 'code') return n.text === ''
    if (n.t === 'mention') return false
    if (n.t === 'link') return isInlineEmpty(n.children)
    return isInlineEmpty(n.children)
  })
}

function mapBlocks(nodes: DomNode[], depth: number, anchor?: MentionAnchor): RichBlock[] {
  if (depth > MAX_DEPTH) return []
  const blocks: RichBlock[] = []
  let inlineRun: RichInline[] = []
  const flush = (): void => {
    if (inlineRun.length && !isInlineEmpty(inlineRun)) blocks.push({ t: 'p', children: inlineRun })
    inlineRun = []
  }

  const wrappers = (tag: string) => !HARD_DROP.has(tag) && !INLINE_TAGS.has(tag) &&
    tag !== 'p' && tag !== 'ul' && tag !== 'ol' && tag !== 'blockquote' && tag !== 'pre'
  for (const n of unwrap(nodes, wrappers)) {
    if (n.type === 'text') {
      if (n.text.trim() !== '') inlineRun.push(...textToInline(n.text))
      continue
    }
    const tag = n.tag
    if (HARD_DROP.has(tag)) continue
    if (tag === 'p') {
      flush()
      const children = mapInline(n.children, depth + 1, anchor)
      if (!isInlineEmpty(children)) blocks.push({ t: 'p', children })
    } else if (tag === 'ul' || tag === 'ol') {
      flush()
      const list2 = mapList(n, tag, depth + 1, anchor)
      if (list2) blocks.push(list2)
    } else if (tag === 'blockquote') {
      flush()
      const inner = mapBlocks(n.children, depth + 1, anchor)
      if (inner.length) blocks.push({ t: 'quote', children: inner })
    } else if (tag === 'pre') {
      flush()
      const text = rawText(n.children).replace(/\n$/, '')
      const lang = codeLang(n)
      if (text) blocks.push(lang ? { t: 'codeblock', text, lang } : { t: 'codeblock', text })
    } else if (INLINE_TAGS.has(tag)) {
      inlineRun.push(...mapInline([n], depth + 1, anchor))
    }
  }

  flush()
  return blocks
}

// A <pre><code class="language-x"> hint, if present.
function codeLang(pre: Extract<DomNode, { type: 'element' }>): string | undefined {
  const code = pre.children.find(
    (c): c is Extract<DomNode, { type: 'element' }> => c.type === 'element' && c.tag === 'code',
  )
  const cls = code?.attrs['class'] ?? pre.attrs['class'] ?? ''
  const m = /language-([a-zA-Z0-9_+-]+)/.exec(cls)
  return m?.[1]
}

function mapList(
  node: Extract<DomNode, { type: 'element' }>,
  tag: 'ul' | 'ol',
  depth: number,
  anchor?: MentionAnchor,
): RichBlock | undefined {
  const items: RichBlock[][] = []
  for (const child of node.children) {
    if (child.type !== 'element' || child.tag !== 'li') continue
    const blocks = mapBlocks(child.children, depth + 1, anchor)
    items.push(blocks)
  }
  if (items.length === 0) return undefined
  return { t: tag, items }
}

// Parse a Matrix formatted_body (HTML subset) into a RichDoc, or undefined when there is nothing
// renderable (so the renderer falls back to the plain `text`). Fail-closed: only known nodes survive.
export function htmlToRichDoc(html: string, anchor?: MentionAnchor): RichDoc | undefined {
  if (typeof html !== 'string' || html.trim() === '') return undefined
  const tree = buildTree(tokenize(html))
  const doc = mapBlocks(tree, 0, anchor)
  return doc.length ? doc : undefined
}

// ── OUTBOUND: RichDoc → sanitized HTML + plain body ───────────────────────────────────────────
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function inlineToHtml(nodes: RichInline[], anchors: boolean): string {
  let out = ''
  for (const n of nodes) {
    switch (n.t) {
      case 'text':
        // A modelled newline becomes a <br/>; the rest is escaped.
        out += escapeHtml(n.text).replace(/\n/g, '<br/>')
        break
      case 'strong':
        out += `<strong>${inlineToHtml(n.children, anchors)}</strong>`
        break
      case 'em':
        out += `<em>${inlineToHtml(n.children, anchors)}</em>`
        break
      case 'strike':
        out += `<del>${inlineToHtml(n.children, anchors)}</del>`
        break
      case 'code':
        out += `<code>${escapeHtml(n.text)}</code>`
        break
      case 'mention': {
        const label = escapeHtml('@' + ('ref' in n ? n.label : n.handle))
        out += anchors && 'ref' in n && Number.isInteger(n.ref) && n.ref >= 0 && n.ref < MENTIONS_MAX
          ? `<span data-tayet-mention="${n.ref}">${label}</span>`
          : label
        break
      }
      case 'link': {
        // Re-sanitize on the way out too: a RichDoc built in the UI is not trusted more than one
        // parsed inbound. An unsafe href drops the anchor, keeping the visible text.
        const href = sanitizeHref(n.href)
        const inner = inlineToHtml(n.children, false)
        out += href ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner
        break
      }
    }
  }
  return out
}

function blocksToHtml(blocks: RichBlock[], anchors: boolean): string {
  let out = ''
  for (const b of blocks) {
    switch (b.t) {
      case 'p':
        out += `<p>${inlineToHtml(b.children, anchors)}</p>`
        break
      case 'ul':
        out += `<ul>${b.items.map((it) => `<li>${blocksToHtml(it, anchors)}</li>`).join('')}</ul>`
        break
      case 'ol':
        out += `<ol>${b.items.map((it) => `<li>${blocksToHtml(it, anchors)}</li>`).join('')}</ol>`
        break
      case 'quote':
        out += `<blockquote>${blocksToHtml(b.children, anchors)}</blockquote>`
        break
      case 'codeblock': {
        const cls = b.lang ? ` class="language-${escapeHtml(b.lang)}"` : ''
        out += `<pre><code${cls}>${escapeHtml(b.text)}</code></pre>`
        break
      }
    }
  }
  return out
}

function inlineToPlain(nodes: RichInline[]): string {
  let out = ''
  for (const n of nodes) {
    if (n.t === 'text') out += n.text
    else if (n.t === 'code') out += n.text
    else if (n.t === 'mention') out += '@' + ('ref' in n ? n.label : n.handle)
    else out += inlineToPlain(n.children)
  }
  return out
}

function blocksToPlain(blocks: RichBlock[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    switch (b.t) {
      case 'p':
        parts.push(inlineToPlain(b.children))
        break
      case 'ul':
      case 'ol':
        parts.push(b.items.map((it) => `- ${blocksToPlain(it)}`).join('\n'))
        break
      case 'quote':
        parts.push(
          blocksToPlain(b.children)
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n'),
        )
        break
      case 'codeblock':
        parts.push(b.text)
        break
    }
  }
  return parts.join('\n\n')
}

// ── Legacy reply fallback strip (plain body) — PLANO-FASE-1-REPLY §2.3 ──────────────────────────────
// The spec's (deprecated) reply fallback prefixes the plain `body` with `> `-quoted lines up to
// the first blank line. Strip them — but ONLY when the caller signals the event is a genuine
// reply (m.in_reply_to present): a `> ` quote typed by a user in a non-reply is untouchable.
// The caller owns that signal; this function only does the mechanical strip.
export function stripReplyFallback(body: string): string {
  if (!body.startsWith('> ')) return body
  const lines = body.split('\n')
  let i = 0
  while (i < lines.length && /^>( |$)/.test(lines[i]!)) i++
  // The blank separator line(s) between the fallback and the real message.
  while (i < lines.length && lines[i]!.trim() === '') i++
  return lines.slice(i).join('\n')
}

// Serialize a text send/edit into the Matrix message-content fragment. Without `rich`, returns just
// `{ body }` — byte-for-byte the prior plain-text contract. With `rich`, returns the plain fallback
// (`body`, NEVER omitted — PLANO §6 "plain fallback obrigatório") PLUS the sanitized HTML in
// `formatted_body` with `format: org.matrix.custom.html`. The serializer NEVER emits only
// formatted_body. This module owns the HTML format identifier.
export function richTextContent(
  text: string,
  rich?: RichDoc,
  { anchors = false } = {},
): { body: string; format?: string; formatted_body?: string } {
  if (!rich || rich.length === 0) return { body: text }
  const formattedBody = blocksToHtml(rich, anchors)
  const plain = text && text.length > 0 ? text : blocksToPlain(rich)
  return { body: plain, format: MATRIX_HTML_FORMAT, formatted_body: formattedBody }
}
