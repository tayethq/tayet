import { Fragment, type ReactNode } from 'react'
import { LinkedText, MessageLink } from './LinkedText'
import { PersonMention } from './PersonMention'
import type { RichDoc, RichBlock, RichInline } from '@tayet/client'

// Structural renderer for the domain's RichDoc (ADR-012, Opção C). It maps the BOUNDED node set to
// React elements via JSX only — it NEVER injects a raw HTML string (the render-scan gate greps this
// source to prove that). An unknown/dangerous node cannot be rendered: it does not exist in the
// union. This is the construction that makes XSS impossible on screen; the DOM tag-set scan backstops it.

// Defense-in-depth: only http(s)/mailto hrefs become a real link. The ACL already sanitizes inbound
// and outbound hrefs, but the renderer is the last line — a link node from any source is re-checked.
const SAFE_HREF = /^(https?:|mailto:)/i

export type MentionRenderer = (node: Extract<RichInline, { group: unknown }>, key: number) => ReactNode

function renderInline(nodes: RichInline[], mention?: MentionRenderer, insideLink = false): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        // A modelled newline becomes a <br/>; text is rendered as a React string (auto-escaped).
        return (
          <Fragment key={i}>
            {n.text.split('\n').map((line, j, arr) => (
              <Fragment key={j}>
                {insideLink ? line : <LinkedText text={line} />}
                {j < arr.length - 1 && <br />}
              </Fragment>
            ))}
          </Fragment>
        )
      case 'strong':
        return <strong key={i}>{renderInline(n.children, mention, insideLink)}</strong>
      case 'em':
        return <em key={i}>{renderInline(n.children, mention, insideLink)}</em>
      case 'strike':
        return <del key={i}>{renderInline(n.children, mention, insideLink)}</del>
      case 'code':
        return (
          <code key={i} className="rich__code">
            {n.text}
          </code>
        )
      case 'mention':
        if ('ref' in n) return <PersonMention key={i} label={n.label} />
        return mention ? mention(n, i) : <Fragment key={i}>@{n.handle}</Fragment>
      case 'link': {
        const inner = renderInline(n.children, mention, true)
        if (insideLink || !SAFE_HREF.test(n.href.trim())) return <Fragment key={i}>{inner}</Fragment>
        return <MessageLink key={i} href={n.href}>{inner}</MessageLink>
      }
    }
  })
}

export function RichInlineText({ nodes, mention }: { nodes: RichInline[]; mention?: MentionRenderer }) {
  return <>{renderInline(nodes, mention)}</>
}

function renderBlock(block: RichBlock, key: number, mention?: MentionRenderer): ReactNode {
  switch (block.t) {
    case 'p':
      return (
        <p key={key} className="rich__p">
          {renderInline(block.children, mention)}
        </p>
      )
    case 'ul':
      return (
        <ul key={key} className="rich__ul">
          {block.items.map((item, i) => (
            <li key={i}>{item.map((b, j) => renderBlock(b, j, mention))}</li>
          ))}
        </ul>
      )
    case 'ol':
      return (
        <ol key={key} className="rich__ol">
          {block.items.map((item, i) => (
            <li key={i}>{item.map((b, j) => renderBlock(b, j, mention))}</li>
          ))}
        </ol>
      )
    case 'quote':
      return (
        <blockquote key={key} className="rich__quote">
          {block.children.map((b, i) => renderBlock(b, i, mention))}
        </blockquote>
      )
    case 'codeblock':
      return (
        <pre key={key} className="rich__pre">
          <code>{block.text}</code>
        </pre>
      )
  }
}

// Render a full RichDoc. Used for received rich messages and the live rich preview.
// `lead` (ADR-093, Proposto): an element drawn at the start of the first paragraph — a command message's
// chip, whose "/nome" the caller already took out of the doc. Ignored when the doc does not open with a
// paragraph.
export function RichText({ doc, lead, mention }: { doc: RichDoc; lead?: ReactNode; mention?: MentionRenderer }) {
  const [first] = doc
  if (lead && first?.t === 'p') {
    return (
      <div className="rich">
        <p className="rich__p">
          {lead}
          {renderInline(first.children, mention)}
        </p>
        {doc.slice(1).map((b, i) => renderBlock(b, i + 1, mention))}
      </div>
    )
  }
  return <div className="rich">{doc.map((b, i) => renderBlock(b, i, mention))}</div>
}
