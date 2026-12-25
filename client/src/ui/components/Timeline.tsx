import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type AnimationEvent, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { AgentColor, Message, MessageBody, MessageId, Presence, RichDoc, User, UserId } from '@tayet/client'
import { QuickReact, Reactions } from './Reactions'
import { RichText, type MentionRenderer } from './RichText'
import { CardBlocks, StructuredCard } from './CardBlocks'
import { cardView } from '../card-view'
import { CardToggleContext } from '../card-interaction'
import { LinkedText } from './LinkedText'
import { GroupMention, type GroupMentionContext } from './GroupMention'
import { VoicePlayer } from './VoicePlayer'
import { Avatar, Button, Sweep, type ButtonVariant } from '../primitives'
import { AgentAvatar } from './AgentAvatar'
import { resolveAuthor, initialsOf } from '../author'
import { Reply, Thread, Edit, Trash, Copy, Check, More, Retry, Download, File as FileIcon } from '../icons'
import { useMedia, useLazyMedia } from '../MediaContext'
import { saveFile } from '../save-file'
import { fileMeta, shownName } from '../file-card'
import { OpenImageContext } from './ImageViewer'
import { RichComposer } from '../composer/RichComposer'
import { richDocToHTML, escapeToParagraph } from '../composer/rich-to-html'
import { copyTextOf } from '../composer/copy-text'
import { useLongPress } from '../long-press'
import type { ComposeResult } from '../compose'
import type { AgentExitLine } from '../useChat'
import { t, GLYPH, getLocale, type Key } from '../i18n'

// Avatar monogram derived from a clean display name (P1: never an id) — lives in author.ts since the
// composer's suggestion popup shows it too; re-exported for the existing importers.
export { initialsOf }

// Wall-clock label for a message (HH:MM, 24 h). Derived from the clean domain timestamp — never an
// id. The catalog's locale, never the browser's (ADR-080 D3): the gutter is sized for "HH:MM".
export function timeOf(sentAt: Message['sentAt']): string {
  return new Date(sentAt as unknown as number).toLocaleTimeString(getLocale(), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

// The device-local calendar day of a timestamp: the identity of a day divider and of a day break in
// the grouping (manifest workspace.md §10 item 1). Local year/month/day, never a 24 h difference.
function dayKeyOf(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

const dayOf = (m: Message): string => dayKeyOf(m.sentAt as unknown as number)

// Day divider label (manifest workspace.md §10 item 2), in the catalog's locale (ADR-080 D3): the
// format has no catalog key, it is Intl's. Computed at render (it does not tick on its own).
export function dayLabelOf(sentAt: Message['sentAt'], now: number = Date.now()): string {
  const at = sentAt as unknown as number
  const today = new Date(now)
  if (dayKeyOf(at) === dayKeyOf(now)) return t('timeline.dayToday')
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (dayKeyOf(at) === dayKeyOf(yesterday.getTime())) return t('timeline.dayYesterday')
  const sameYear = new Date(at).getFullYear() === today.getFullYear()
  return new Intl.DateTimeFormat(getLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: sameYear ? undefined : 'numeric',
  }).format(at)
}

// Suffix of a thread summary (manifest workspace.md §11 item 6): the time when the latest reply is
// from today (device-local day), else its short date in the catalog's locale (ADR-080 D3). Computed
// at render (it does not tick on its own).
export function lastReplyOf(at: Message['sentAt'], now: number = Date.now()): string {
  const when = at as unknown as number
  if (dayKeyOf(when) === dayKeyOf(now)) return t('timeline.lastReplyAt', { time: timeOf(at) })
  return t('timeline.lastReplyOn', { date: shortDateOf(at, now) })
}

// The pinned panel's "atualizado às/em" (manifest workspace.md §17.4): the same two formatters as the
// thread summary (§11 item 6) — the time when it is from today (device-local day), else the short date.
export function updatedOf(at: Message['sentAt'], now: number = Date.now()): string {
  const when = at as unknown as number
  if (dayKeyOf(when) === dayKeyOf(now)) return t('panel.updatedAt', { time: timeOf(at) })
  return t('panel.updatedOn', { date: shortDateOf(at, now) })
}

// The short date of §11 item 6: day and short month in the catalog's locale, plus the year when it is
// not this year's.
function shortDateOf(at: Message['sentAt'], now: number): string {
  const when = at as unknown as number
  const sameYear = new Date(when).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(getLocale(), {
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
  }).format(when)
}

// Relative label for a moment ("agora há pouco", "há 5 minutos", "ontem"), no locale do catálogo
// (ADR-080 D3). Derived from the clean domain timestamp; computed at render (it does not tick on its
// own).
export function relativeTimeOf(at: Message['sentAt'], now: number = Date.now()): string {
  const seconds = Math.round(((at as unknown as number) - now) / 1000)
  if (seconds > -60) return t('timeline.justNow')
  const relative = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' })
  const minutes = Math.round(seconds / 60)
  if (minutes > -60) return relative.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours > -24) return relative.format(hours, 'hour')
  return relative.format(Math.round(hours / 24), 'day')
}

// Short, protocol-free excerpt of a message body for the quoted reply preview (and the composer's
// reply indicator). Always derived from clean domain fields — never an id.
export function excerptOf(body: MessageBody): string {
  switch (body.kind) {
    // ADR-091: a card is quoted by the text of its request.
    case 'text':
    case 'card':
    case 'approval': {
      const flat = body.text.replace(/\s+/g, ' ').trim()
      return flat.length > 80 ? `${flat.slice(0, 79)}${GLYPH.ellipsis}` : flat
    }
    case 'image':
      return `${GLYPH.image} ${body.alt ?? t('timeline.image')}`
    case 'file':
      return `${GLYPH.file} ${body.name}`
    case 'unsupported':
      return t('timeline.unsupported')
    case 'unavailable':
      // ADR-057 dec. 7: graduated but still neutral — 'awaited' reads as in-flight; 'stalled'
      // keeps the promise-free label. PR-5 lean (proposta p/ ratificação no PR): 'lost' mantém
      // a MESMA copy de 'stalled' — a distinção é de contrato, não de superfície, nesta fatia.
      return body.arrival === 'awaited' ? t('timeline.awaited') : t('timeline.unavailable')
  }
}

// The quoted preview of a reply's target, resolved by the PARENT against the already-loaded
// timeline (PLANO-FASE-1-REPLY §0.5 — no new read verb; lookup by id in useChat's state). `loaded: false`
// is the degraded preview: target outside the loaded window → a neutral, non-clickable label.
// `onJump` (only when loaded) scrolls to the target row. The UI never decides what is a reply —
// it only renders Message.replyTo (ADR-007).
export interface QuotedPreview {
  loaded: boolean
  author?: string
  // ADR-086: the quoted author is an agent — the preview carries the agent avatar beside the name.
  authorAgent?: AgentColor
  excerpt?: string
  onJump?: () => void
}

// Image body: lazily resolves a MediaRef → blob URL (ADR-009). Shows alt text while pending; on
// failure the alt placeholder stays and offers a retry (ADR-007 §3 — visible, never a silent drop).
// With the domain's dimensions (§8.27 B) the box is reserved BEFORE the bytes arrive: the <img>
// carries width/height and the CSS fits it by aspect ratio (--image-ratio), and the pending state
// is a box of the same shape — so the timeline does not grow when the image loads. Without
// dimensions the Timeline re-anchors to the bottom when the row grows (see Timeline).
// The ready thumbnail is a button that opens the viewer (manifest workspace.md §25.2 item 1, §23.3 item 13),
// named by the image's alt (PLANO-MOBILE §0.14 V5); only the ready one opens it. On the narrow window the
// CSS draws it, and its waiting box, at 4:3 up to 320 wide (§23.10).
function ImageBody({ body, onOpen }: { body: Extract<MessageBody, { kind: 'image' }>; onOpen?: (thumb: HTMLElement) => void }) {
  const media = useMedia(body.media, 'thumbnail')
  const sized = body.width !== undefined && body.height !== undefined && body.width > 0 && body.height > 0
  const ratioStyle = sized ? ({ '--image-ratio': body.width! / body.height! } as CSSProperties) : undefined
  if (media.status === 'ready' && media.url) {
    const img = (
      <img
        className={sized ? 'message__image message__image--sized' : 'message__image'}
        src={media.url}
        alt={body.alt ?? t('timeline.imageAlt')}
        width={sized ? body.width : undefined}
        height={sized ? body.height : undefined}
        style={ratioStyle}
      />
    )
    if (!onOpen) return img
    return (
      <button
        type="button"
        className={sized ? 'message__thumb message__thumb--sized' : 'message__thumb'}
        style={ratioStyle}
        aria-label={body.alt ? t('viewer.open', { name: body.alt }) : t('viewer.openUnnamed')}
        onClick={(e) => onOpen(e.currentTarget)}
      >
        {img}
      </button>
    )
  }
  if (sized && media.status !== 'failed') {
    return (
      <span className="message__image message__image--sized message__image--pending" style={ratioStyle} role="img" aria-label={body.alt ?? t('timeline.image')} />
    )
  }
  return (
    <span className={media.status === 'failed' ? 'message__body message__image-failed' : 'message__body message__image-wait'}>
      {GLYPH.image} {body.alt ?? t('timeline.image')}
      {media.status === 'failed' && (
        <Button variant="danger" size="gestao" className="message__retry" onClick={media.retry}>
          {t('timeline.retry')}
        </Button>
      )}
    </span>
  )
}

// File body (PLANO-MOBILE §0.14 V2 b, V3 a; the card of workspace.md §58.1 items 5 and 6): nothing is fetched on
// render. The click or the tap starts the download; when it lands the product saves it under the file's original
// name and the link is ready, so a second click saves at once, without fetching again, while the row is mounted.
// At rest and ready the whole card is the link; downloading and failed there is none. When the download ends, the
// focus that was on the link (or the retry) comes back to the card, unless it went somewhere else meanwhile (TF5).
function FileBody({ body }: { body: Extract<MessageBody, { kind: 'file' }> }) {
  const media = useLazyMedia(body.media, (url) => saveFile(url, body.name))
  const metaId = useId()
  const linkRef = useRef<HTMLAnchorElement>(null)
  const retryRef = useRef<HTMLButtonElement>(null)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current || media.status === 'loading') return
    focused.current = false
    if (document.activeElement !== null && document.activeElement !== document.body) return
    if (media.status === 'failed') retryRef.current?.focus()
    else linkRef.current?.focus()
  }, [media.status])
  const start = (el: HTMLElement): void => {
    focused.current = document.activeElement === el
    media.start()
  }
  const name = shownName(body.name)
  const face = (meta: ReactNode): ReactNode => (
    <>
      <span className="file-card__tile">
        <FileIcon />
      </span>
      <span className="file-card__text">
        <span className="file-card__name" title={name}>
          {name}
        </span>
        {meta}
      </span>
    </>
  )
  if (media.status === 'idle' || (media.status === 'ready' && media.url)) {
    return (
      <a
        className="file-card"
        ref={linkRef}
        href={media.url ?? '#'}
        download={media.url ? body.name : undefined}
        aria-label={t('timeline.fileDownload', { name })}
        aria-describedby={metaId}
        onClick={(e) => {
          if (media.url) return
          e.preventDefault()
          start(e.currentTarget)
        }}
      >
        {face(
          <span className="file-card__meta" id={metaId}>
            <span className="file-card__line">{fileMeta(body.name, body.size)}</span>
          </span>,
        )}
        <span className="file-card__download">
          <Download />
        </span>
      </a>
    )
  }
  if (media.status === 'failed') {
    return (
      <div className="file-card">
        {face(
          <span className="file-card__meta file-card__meta--failed" role="alert">
            <span className="file-card__line">{t('timeline.downloadFailed')}</span>
          </span>,
        )}
        <button
          type="button"
          className="file-card__retry"
          ref={retryRef}
          aria-label={t('timeline.retry')}
          title={t('timeline.retry')}
          onClick={(e) => start(e.currentTarget)}
        >
          <Retry />
        </button>
      </div>
    )
  }
  return (
    <div className="file-card">
      {face(
        <span className="file-card__meta" role="status">
          <span className="message__spinner" aria-hidden="true" />
          <span className="file-card__line">{t('timeline.downloading')}</span>
        </span>,
      )}
    </div>
  )
}

export type ApprovalBody = Extract<MessageBody, { kind: 'approval' }>
type ApprovalOptionStyle = ApprovalBody['options'][number]['style']

// Manifest workspace.md §17.3: the option's style → the Button primitive's role.
const APPROVAL_VARIANT: Record<NonNullable<ApprovalOptionStyle>, ButtonVariant> = { primary: 'fill', danger: 'danger' }

// ADR-091 (Proposto); manifest workspace.md §17.1 and §18. The approval card, inside the agent's normal
// row: label · request · footer. Local to this surface (one consumer, MessageRow — the ThreadPanel
// renders through it too; below the ADR-036 dec. 3 bar). The footer follows the state the ACL
// aggregated — the answer line ("{name} às {hora}") comes from the answer's real author, never from text
// the agent wrote (P6). Pending: one click answers (§17.1 item 4); the viewer's own answer folds in as
// 'sending' (item 5) or 'failed' (item 6) while the card is open — the ACL decides, the card only shows.
// Accessibility: the clicked control goes away with the state, so the click moves focus to the card's
// group first (programmatic, no ring — the account-settings subtitle's precedent); from the click on, the
// footer is a polite live region, so the new state is announced without taking the focus. Only after
// the viewer's own click: a card resolving on load (or by someone else) is not announced.
// Also the card of "Aguardando você" (§23.4), where `origin` is the line on its top.
// ADR-121 dec. 9 (Proposto); manifest workspace.md §41.1 items 2, 4 and 8, §41.3 and its erratum §42. The
// line of who may answer a card that names them: "você" first when the viewer is on the list, then the
// others in the card's order, by the name the conversation shows (the path of the card's answer lines);
// at most three items, "você" counted. A name the screen does not resolve (resolveAuthor falls back to
// "Alguém": the account is not in the member map) is no item and counts in "mais {n}", which closes the
// same list. One Intl.ListFormat of the interface language joins every item. Nobody resolved and the
// viewer outside the list: the line without names.
export function answerersLine(answerers: readonly UserId[], selfId: UserId | undefined, usersById: Record<string, User>): string {
  const self = selfId !== undefined && answerers.includes(selfId)
  const items: string[] = self ? [t('approval.whoYou')] : []
  let more = 0
  let resolved = 0
  for (const id of answerers) {
    if (id === selfId) continue
    const author = resolveAuthor({ author: id }, usersById, t('timeline.someone'))
    if (!author.user || items.length >= 3) {
      more += 1
      continue
    }
    items.push(author.name)
    resolved += 1
  }
  if (!self && resolved === 0) return t('approval.whoNamed')
  if (more === 0 && items.length === 1) return self ? t('approval.whoSelf') : t('approval.whoOne', { name: items[0]! })
  if (more > 0) items.push(t('approval.whoMore', { n: more }))
  return t('approval.whoMany', { names: new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(items) })
}

// ADR-121 dec. 9: the options of a viewer the card does not name — the same order, style and wrap,
// aria-disabled (still focusable, the line of names as their description), and a click that answers
// nothing. Without onAnswer they stay plainly disabled, as on any card.
function ApprovalOptions({
  options,
  onAnswer,
  outsideOf,
}: {
  options: ApprovalBody['options']
  onAnswer?: (option: string) => void
  // The id of the line of names when the viewer is not on the card's list.
  outsideOf?: string
}) {
  const outside = outsideOf !== undefined && onAnswer !== undefined
  return (
    <div className="approval__options">
      {options.map((o) => (
        <Button
          key={o.id}
          size="gestao"
          variant={o.style ? APPROVAL_VARIANT[o.style] : 'secondary'}
          disabled={!onAnswer}
          aria-disabled={outside || undefined}
          aria-describedby={outside ? outsideOf : undefined}
          onClick={onAnswer && !outside ? () => onAnswer(o.id) : undefined}
        >
          {o.label}
        </Button>
      ))}
    </div>
  )
}

export function ApprovalCard({
  body,
  usersById,
  selfId,
  onAnswer,
  formReply,
  origin,
}: {
  body: ApprovalBody
  usersById: Record<string, User>
  selfId?: UserId
  onAnswer?: (option: string) => void
  // ADR-103 (Proposto): who answered a form the agent opened from this card (§26 item 8).
  formReply?: Message['formReply']
  origin?: ReactNode
}) {
  const labelId = useId()
  const groupRef = useRef<HTMLDivElement>(null)
  const [engaged, setEngaged] = useState(false)
  const state = body.state
  const view = cardView(body.blocks)
  const answer = (option: string): void => {
    if (!onAnswer) return
    // The live region first (its own commit), so the state that follows is announced; then the focus.
    if (!engaged) flushSync(() => setEngaged(true))
    groupRef.current?.focus()
    onAnswer(option)
  }
  const labelOf = (option: string): string => body.options.find((o) => o.id === option)?.label ?? ''
  // ADR-121 dec. 9: a card that names who may answer it. The comparison is between the barrel's opaque
  // ids, for display only — the answer verb refuses on its own.
  const whoId = useId()
  const answerers = body.answerers
  const outside = answerers !== undefined && (selfId === undefined || !answerers.includes(selfId))
  const singleOpen = state.kind === 'open' || state.kind === 'sending' || state.kind === 'failed'
  const who = answerers !== undefined ? answerersLine(answerers, selfId, usersById) : undefined
  const changed = body.changedAt !== undefined
    ? <span className="approval__changed">{t('approval.changed', { time: timeOf(body.changedAt) })}</span>
    : undefined
  let footer
  switch (state.kind) {
    case 'open':
      footer = <ApprovalOptions options={body.options} onAnswer={onAnswer ? answer : undefined} outsideOf={outside ? whoId : undefined} />
      break
    // §17.1 item 5, the idiom of §10 item 5: the chosen option's pill dimmed, "Enviando…" legible.
    case 'sending':
      footer = (
        <div className="approval__footer">
          <span className="approval__pill approval__pill--sending">{labelOf(state.option)}</span>
          <span className="approval__by">{t('timeline.sending')}</span>
        </div>
      )
      break
    // §17.1 item 6, the idiom of §10 item 6: muted pill, "Não enviado" in danger · muted separator ·
    // "Tentar de novo", the timeline row's retry recipe — it answers again with the same option.
    case 'failed':
      footer = (
        <div className="approval__footer">
          <span className="approval__pill approval__pill--failed">{labelOf(state.option)}</span>
          <span className="message__status--failed">{t('timeline.failed')}</span>
          {onAnswer && (
            <>
              <span aria-hidden="true">{GLYPH.dot}</span>
              <button type="button" className="message__retry-inline" onClick={() => answer(state.option)}>
                {t('timeline.retry')}
              </button>
            </>
          )}
        </div>
      )
      break
    case 'answered': {
      const name =
        selfId !== undefined && state.by === selfId
          ? t('timeline.you')
          : resolveAuthor({ author: state.by }, usersById, t('timeline.someone')).name
      const time = timeOf(state.at)
      const option = state.option !== undefined ? body.options.find((o) => o.id === state.option) : undefined
      footer = (
        <div className="approval__footer">
          {option ? (
            <>
              <span className="approval__pill">{option.label}</span>
              <span className="approval__by">{t('approval.answered', { name, time })}</span>
            </>
          ) : (
            <span className="approval__by">{t('approval.answeredNoOption', { name, time })}</span>
          )}
        </div>
      )
      break
    }
    case 'closed':
      footer = (
        <div className="approval__footer">
          <span className="approval__by">{t('approval.closed')}</span>
        </div>
      )
      break
    case 'multi':
      footer = (
        <MultiApprovalFooter
          state={state}
          options={body.options}
          usersById={usersById}
          selfId={selfId}
          onAnswer={onAnswer ? answer : undefined}
          who={who !== undefined ? { id: whoId, text: who, outside } : undefined}
          changed={changed}
        />
      )
      break
  }
  return (
    <div className="approval" role="group" ref={groupRef} tabIndex={-1}
      aria-label={view?.title !== undefined ? t('approval.titled', { title: view.title }) : undefined}
      aria-labelledby={view?.title === undefined ? labelId : undefined}>
      {origin}
      <span className="approval__label" id={labelId}>
        {t('approval.title')}
      </span>
      {view && body.blocks
        ? <CardBlocks view={view} blocks={body.blocks} approval />
        : body.request ? <RichText doc={body.request} /> : <span className="message__body"><LinkedText text={body.text} /></span>}
      <div className={view ? 'approval__slot approval__slot--blocks' : 'approval__slot'}
        aria-live={engaged ? 'polite' : undefined} aria-atomic={engaged ? true : undefined}>
        {footer}
        {singleOpen && who !== undefined && <span className="approval__who" id={whoId}>{who}</span>}
        {singleOpen && changed}
        {formReply && <span className="approval__form-reply">{formReplyLine(formReply, usersById, selfId)}</span>}
      </div>
    </div>
  )
}

type MultiState = Extract<ApprovalBody['state'], { kind: 'multi' }>

// A card that asks for several answers: the buttons only for a viewer who can still answer (the card not
// closed, not complete, no answer of the viewer counted, none in flight); one line per answer in the
// server's order, with "Você" for the viewer's own and no pill for an answer not readable yet; the viewer's
// own answer in flight or not sent as the last line, in the idiom of the single-answer card; the counter
// while the card still takes answers; "Pedido encerrado" when it was closed short of the answers it asks
// for. A complete card shows only its lines. The answer line names the answer's real author, never text
// the agent wrote.
function MultiApprovalFooter({
  state,
  options,
  usersById,
  selfId,
  onAnswer,
  who,
  changed,
}: {
  state: MultiState
  options: ApprovalBody['options']
  usersById: Record<string, User>
  selfId?: UserId
  onAnswer?: (option: string) => void
  // ADR-121 dec. 9: the line of names of a card that names who may answer it, and whether the viewer is
  // outside its list.
  who?: { id: string; text: string; outside: boolean }
  changed?: ReactNode
}) {
  const complete = state.answers.length >= state.needed
  const answeredBySelf = selfId !== undefined && state.answers.some((a) => a.by === selfId)
  const buttons = !state.closed && !complete && !answeredBySelf && state.own === undefined
  const own = state.own
  const ownLabel = own ? (options.find((o) => o.id === own.option)?.label ?? '') : ''
  const lines = state.answers.length > 0 || own !== undefined
  return (
    <div className="approval__multi">
      {buttons && <ApprovalOptions options={options} onAnswer={onAnswer} outsideOf={who?.outside ? who.id : undefined} />}
      {/* §41.1 item 7: options, the line of names, the answers, the counter — in the options' place for a
          named viewer who already answered; gone once the card is complete or closed. */}
      {who !== undefined && !state.closed && !complete && (
        <span className="approval__who" id={who.id}>
          {who.text}
        </span>
      )}
      {!state.closed && !complete && changed}
      {lines && (
        <div className="approval__answers">
          {state.answers.map((a) => {
            const name = selfId !== undefined && a.by === selfId ? t('timeline.you') : resolveAuthor({ author: a.by }, usersById, t('timeline.someone')).name
            const time = timeOf(a.at)
            const option = a.option !== undefined ? options.find((o) => o.id === a.option) : undefined
            return (
              <div className="approval__footer" key={a.by}>
                {option ? (
                  <>
                    <span className="approval__pill">{option.label}</span>
                    <span className="approval__by">{t('approval.answered', { name, time })}</span>
                  </>
                ) : (
                  <span className="approval__by">{t('approval.answeredNoOption', { name, time })}</span>
                )}
              </div>
            )
          })}
          {own?.status === 'sending' && (
            <div className="approval__footer">
              <span className="approval__pill approval__pill--sending">{ownLabel}</span>
              <span className="approval__by">{t('timeline.sending')}</span>
            </div>
          )}
          {own?.status === 'failed' && (
            <div className="approval__footer">
              <span className="approval__pill approval__pill--failed">{ownLabel}</span>
              <span className="message__status--failed">{t('timeline.failed')}</span>
              {onAnswer && (
                <>
                  <span aria-hidden="true">{GLYPH.dot}</span>
                  <button type="button" className="message__retry-inline" onClick={() => onAnswer(own.option)}>
                    {t('timeline.retry')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {!complete && (
        <span className="approval__count">
          {state.closed
            ? t('approval.closed')
            : state.answers.length === 0
              ? t('approval.needs', { n: state.needed })
              : t('approval.progress', { k: state.answers.length, n: state.needed })}
        </span>
      )}
    </div>
  )
}

// ADR-103 (Proposto), workspace.md §26 item 8 (fork I5): "{nome} respondeu às {hora}", "Você" for the
// viewer. The name comes from the answer's real author, never from text the agent wrote (P6).
function formReplyLine(reply: NonNullable<Message['formReply']>, usersById: Record<string, User>, selfId?: UserId): string {
  const name = selfId !== undefined && reply.by === selfId ? t('timeline.you') : resolveAuthor({ author: reply.by }, usersById, t('timeline.someone')).name
  return t('form.replied', { name, time: timeOf(reply.at) })
}

// 'unsupported' is the visible branded D3 placeholder (ADR-007 §3 — content-carrying
// degradation is never a silent drop). `usersById`/`selfId` only serve the approval card's answer line.
function MessageBodyView({
  body,
  authorName,
  usersById = {},
  groupMentions,
  selfId,
  onAnswer,
  command,
  formReply,
  onOpenImage,
}: {
  body: MessageBody
  authorName: string
  // Opens the viewer from an image's ready thumbnail (§25.2); absent, the thumbnail is not a button.
  onOpenImage?: (thumb: HTMLElement) => void
  usersById?: Record<string, User>
  groupMentions?: GroupMentionContext
  selfId?: UserId
  onAnswer?: (option: string) => void
  formReply?: Message['formReply']
  // ADR-093 (Proposto): the message's `/` command — its chip replaces the leading "/nome" (§21.1 item 8).
  command?: Message['command']
}) {
  const mention: MentionRenderer = (node, key) => <GroupMention key={key} node={node} context={groupMentions} />
  switch (body.kind) {
    case 'card': {
      const view = cardView(body.blocks)
      return view && body.blocks
        ? <StructuredCard view={view} blocks={body.blocks} authorName={authorName} mention={mention} />
        : <span className="message__body"><LinkedText text={body.text} /></span>
    }
    case 'text': {
      // ADR-012: prefer the structured RichDoc (rendered via JSX, never raw HTML injection); fall
      // back to the plain text when the message carried no formatting.
      // PLANO-AGENTES §0.3.24 item 5: with Message.command the leading "/nome" is drawn as the chip and the
      // arguments stay text. The ACL guarantees the shown text starts with "/nome"; a rich body whose first
      // run does not (never produced by the composer) renders as it is.
      const prefix = command ? `/${command.name}` : undefined
      const chip = prefix ? <span className="message__command">{prefix}</span> : null
      const rich = body.rich
      if (rich) {
        const rest = prefix ? richWithoutPrefix(rich, prefix) : undefined
        return <RichText doc={rest ?? rich} lead={rest ? chip : undefined}
          mention={mention} />
      }
      return prefix && body.text.startsWith(prefix) ? (
        <span className="message__body">
          {chip}
          <LinkedText text={body.text.slice(prefix.length)} />
        </span>
      ) : (
        <span className="message__body"><LinkedText text={body.text} /></span>
      )
    }
    case 'approval':
      return <ApprovalCard body={body} usersById={usersById} selfId={selfId} onAnswer={onAnswer} formReply={formReply} />
    case 'image':
      return <ImageBody body={body} onOpen={onOpenImage} />
    case 'file':
      if (body.voice && supportsVoicePlayback(body.mimetype)) {
        return <VoicePlayer key={body.media} mediaRef={body.media} durationMs={body.voice.durationMs} />
      }
      return <FileBody key={body.media} body={body} />
    case 'unsupported':
      return <span className="message__body message__body--unsupported">{t('timeline.unsupported')}</span>
    // ADR-015: neutral product placeholder — no technical term ("encrypted", "key", "decrypt"
    // never reach the DOM; the render-scan sweeps for them). Same visual treatment as a message
    // body; it never blocks the timeline (P4). Transient: an upgrade arrives as message.edited.
    // ADR-057 dec. 7: the copy graduates with `arrival`, neutral and transitory —
    // 'awaited' ("pode ainda chegar") reads as in-flight; 'stalled' ("não chega por este canal")
    // keeps the promise-free label. PR-5 lean (proposta p/ ratificação no corpo do PR): 'lost'
    // (veredito definitivo, custódia consultada) usa a MESMA copy de 'stalled' — a distinção é
    // de contrato, não de superfície, nesta fatia.
    case 'unavailable':
      return (
        <span className="message__body message__body--unavailable">
          {body.arrival === 'awaited' ? t('timeline.awaited') : t('timeline.unavailable')}
        </span>
      )
  }
}

// The RichDoc without the leading "/nome" of a command, when its first block is a paragraph whose first run
// is text starting with it; undefined otherwise.
function richWithoutPrefix(doc: RichDoc, prefix: string): RichDoc | undefined {
  const [first, ...blocks] = doc
  if (!first || first.t !== 'p') return undefined
  const [lead, ...inline] = first.children
  if (!lead || lead.t !== 'text' || !lead.text.startsWith(prefix)) return undefined
  const remaining = lead.text.slice(prefix.length)
  return [{ t: 'p', children: remaining ? [{ t: 'text', text: remaining }, ...inline] : inline }, ...blocks]
}

// What a message offers by the handlers its surface wires: the wide action bar and the action sheet read the
// same (manifest workspace.md §23.8 item 2, "com as condições do desktop"). Reply, thread and react need a real
// target, so never on a pending message; only main-timeline messages reply or open a thread. Delete (ADR-075):
// own, sent, and not a thread root with replies (without a tombstone they would be orphaned); any body kind
// but a card (ADR-091, manifest §17.1). A failed message never reached the server — redacting it would 404
// and the UI swallows it; a local discard verb is a trigger (§8.52). Copy: the copy rule (§25.1). Edit (ADR-051,
// ADR-093 dec. 13): own, settled, a text body and not a command message — the wide bar's pencil and the sheet's
// "Editar mensagem" (PLANO-MOBILE §0.15 E1) read it here.
export interface MessageActions {
  react: boolean
  reply: boolean
  thread: boolean
  copy?: string
  edit: boolean
  delete: boolean
}
export function actionsOf(
  m: Message,
  wired: { onReact?: unknown; onReply?: unknown; onOpenThread?: unknown; onEdit?: unknown; onDelete?: unknown },
): MessageActions {
  const settled = m.status !== 'pending'
  const root = m.threadParent === undefined
  return {
    react: !!wired.onReact && settled,
    reply: !!wired.onReply && root && settled,
    thread: !!wired.onOpenThread && root && settled,
    copy: copyTextOf(m),
    edit: !!wired.onEdit && m.mine === true && m.body.kind === 'text' && m.status !== 'pending' && m.command === undefined,
    delete:
      !!wired.onDelete &&
      m.body.kind !== 'approval' &&
      m.mine === true &&
      (m.status === undefined || m.status === 'sent') &&
      !(m.threadSummary && m.threadSummary.replyCount > 0),
  }
}
export const hasActions = (a: MessageActions): boolean =>
  a.react || a.reply || a.thread || a.copy !== undefined || a.edit || a.delete

// Where an action sheet was opened from: the row (held over the scrim) and the "Mais ações" button that gets
// the focus back when the sheet closes.
export interface ActionsOrigin {
  row: HTMLElement
  returnFocus: HTMLElement | null
}

// One rendered message. Author is resolved to a clean display name via the members map; if unknown
// we show a neutral label — NEVER the author's opaque id (P1). message.id lives only in the React
// key. Send status (ADR-010) renders as a dimmed 'pending' body or a muted 'failed' body with Retry.
// Shared by the main Timeline and the ThreadPanel so both render identically and pass the same P1
// render-scan. `onOpenThread` (only meaningful on a main-timeline message) surfaces the
// "Reply in thread" affordance; the UI passes a domain Message and never routes by protocol.
export function MessageRow({
  message: m,
  usersById,
  groupMentions,
  onRetry,
  onReact,
  onOpenThread,
  onEdit,
  onDelete,
  onReply,
  onOpenProfile,
  quoted,
  rowRef,
  isGroupStart = true,
  avatarLabel,
  mine,
  presence,
  threadUnread = false,
  highlighted = false,
  onHighlightEnd,
  selfId,
  onAnswer,
  onOpenActions,
  held = false,
  editingBelow = false,
}: {
  message: Message
  usersById: Record<string, User>
  groupMentions?: GroupMentionContext
  onRetry?: (message: Message) => void
  onReact?: (message: Message, emoji: string) => void
  onOpenThread?: (message: Message) => void
  // Edit one's OWN text message. The rich edit editor (ADR-051 PR-5b) produces the ComposeResult
  // ({text, rich?}) directly — no markdown parse downstream — which useChat hands to the ACL's
  // editMessage. Shown only when the message is mine (ADR-012 slice).
  onEdit?: (message: Message, body: ComposeResult) => void
  // Delete one's OWN message (ADR-075), after an inline two-step confirmation in the action bar.
  onDelete?: (message: Message) => void
  // Start a reply to this message (main timeline only — same scoping as the thread affordance).
  onReply?: (message: Message) => void
  // Perfil-de-outro (ADR-043, Slice 2 PR-2): abre o perfil do AUTOR. Recebe o UserId opaco (m.author)
  // — direto, sem cast — e o repassa ao Workspace, que mostra o UserProfileDialog. Optional-chained:
  // quando ausente (harness bare), o click é no-op. Só faz sentido no header (isGroupStart).
  onOpenProfile?: (user: UserId) => void
  // Quoted preview of this message's reply target, resolved by the parent (see QuotedPreview).
  quoted?: QuotedPreview
  // Lets the parent track the rendered row for scroll-to-target — by ref, never an id in the DOM
  // (the render-scan sweeps innerHTML, so a protocol-shaped id in an attribute would be a leak).
  rowRef?: (el: HTMLElement | null) => void
  // ── Optional group context (the main Timeline supplies these; the ThreadPanel does NOT, so it
  //    keeps the flat author-per-message layout — same component, default = current behaviour).
  // First message of a consecutive-same-author run → renders avatar + header; a continuation
  // renders body-only with a muted timestamp in the gutter.
  isGroupStart?: boolean
  // Two-char monogram for the gutter avatar, derived from the clean display name (P1). Its presence
  // is what switches MessageRow into the grouped gutter layout.
  avatarLabel?: string
  // This run is the viewer's own (the accent avatar). Opt-in: the harness bare omits it.
  mine?: boolean
  // Presença do autor no avatar de group-start (ADR-056 rollout, §8.4). Opt-in como `mine`: o
  // ThreadPanel e o harness bare a omitem → o Avatar fica byte-idêntico (ADR-036 addendum).
  presence?: Presence
  // This message's thread has a reply the viewer has not read (ADR-067), from getThreadUnread via the
  // parent. Drives the marker on the thread summary; false / absent → no marker.
  threadUnread?: boolean
  // The target of a search jump (manifest workspace.md §8 item 9): `data-highlight` on the row, which
  // the CSS pulses on color-highlight-wash for motion-duration-linger; the attribute drops when the
  // animation ends (onHighlightEnd). A flag, never an id, in the DOM (P1).
  highlighted?: boolean
  onHighlightEnd?: () => void
  // The viewer's own id, opaque, only to read an approval card's answer as "Você" (§17.1 item 7).
  selfId?: UserId
  // Answer an approval card with one of its options (ADR-091 dec. 14) — absent, its buttons stay disabled.
  onAnswer?: (message: Message, option: string) => void
  // The narrow window only (N7 b): the long press and "Mais ações" open the action sheet (§23.8).
  onOpenActions?: (message: Message, origin: ActionsOrigin) => void
  // This row is held over the sheet's scrim (§23.8 item 7): a flag in the DOM, never an id (P1).
  held?: boolean
  // This row is being edited in the bottom composer (§23.7 item 2): a flag in the DOM, never an id (P1).
  editingBelow?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const cancelDeleteRef = useRef<HTMLButtonElement>(null)
  // "Copiar texto" (§25.1): after a copy that worked, "Copiado" stands in for the button for COPIED_MS.
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copyOpenRef = useRef<HTMLButtonElement>(null)
  const refocusCopy = useRef(false)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  // The button comes back where the keyboard left it, so a keyboard copy does not drop the focus.
  useEffect(() => {
    if (!copied && refocusCopy.current) {
      refocusCopy.current = false
      copyOpenRef.current?.focus()
    }
  }, [copied])
  // Foto do autor (ADR-041 PR-2): resolve o avatar opaco do autor → URL só no group-start (uma
  // continuação passa undefined → useMedia é no-op). O Avatar cai pro monograma sem foto. P1: o
  // mr_*/mxc fica aqui+ACL, nunca no DOM (render-scan prova).
  const authorAvatar = useMedia(isGroupStart ? usersById[m.author]?.avatar : undefined, 'thumbnail').url
  // Only a settled, own, text message is editable (rich caption on media is out of scope, §8).
  // ADR-093 (Proposto), PLANO-AGENTES §0.3.24 item 7: a command message offers no edit (delete stays).
  // ADR-075 and ADR-091: see actionsOf. A card's line offers neither Edit nor Delete (§17.1).
  const actions = actionsOf(m, { onReact, onReply, onOpenThread, onEdit, onDelete })
  const canEdit = actions.edit
  useEffect(() => {
    if (editing && !canEdit) setEditing(false)
  }, [editing, canEdit])
  const canDelete = actions.delete
  // The action sheet (§23.8): a row with no action opens nothing.
  const rowRefLocal = useRef<HTMLElement | null>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const sheetable = onOpenActions !== undefined && hasActions(actions) && !editing
  const openActions = (): void => {
    if (rowRefLocal.current) onOpenActions?.(m, { row: rowRefLocal.current, returnFocus: moreRef.current })
  }
  const press = useLongPress(sheetable, openActions)
  // The confirmation opens on the safe choice: focus lands on "Cancelar", which also keeps the bar
  // shown (focus-within) and lets Esc reach the confirmation's key handler.
  useEffect(() => {
    if (confirmingDelete) cancelDeleteRef.current?.focus()
  }, [confirmingDelete])

  // The editor seeds itself from the message's HTML (initialHTML below), so startEdit only flips the
  // mode — no draft string to prime.
  const startEdit = (): void => setEditing(true)

  // PLANO-AGENTES §0.3.11: the member map, else the portrait at the event (an author who left).
  const resolved = resolveAuthor(m, usersById, t('timeline.someone'))
  const author = resolved.name
  // One's own header reads "Você" (§11 item 7); the profile button's name stays the display name.
  const authorLabel = m.mine === true ? t('timeline.you') : author
  // ADR-086: an agent's avatar is the mark (glyph + colour + blue indicator), never the monogram.
  const authorAgent = resolved.agentColor
  // The image viewer (§25.2): author and time from the message, the name from the image's alt (V5).
  const openImage = useContext(OpenImageContext)
  const body = m.body
  const onOpenImage =
    openImage && body.kind === 'image'
      ? (thumb: HTMLElement) =>
          openImage({ media: body.media, name: body.alt, author: authorLabel, time: timeOf(m.sentAt), returnFocus: thumb })
      : undefined
  // Only the row's own highlight animation ends it — not a spinner or a reaction inside the row.
  const endHighlight = (e: AnimationEvent<HTMLElement>): void => {
    if (e.target === e.currentTarget && HIGHLIGHT_ANIMATIONS.has(e.animationName)) onHighlightEnd?.()
  }
  // The gutter layout is active only when the parent supplied an avatar label (the Timeline does;
  // the ThreadPanel does not — it falls through to the flat layout below).
  const grouped = avatarLabel !== undefined

  const className = [
    'message',
    grouped ? 'message--grouped' : null,
    grouped && !isGroupStart ? 'message--cont' : null,
    mine ? 'message--mine' : null,
    m.mentionsMe ? 'message--mentions-me' : null,
    m.status ? `message--${m.status}` : null,
  ]
    .filter(Boolean)
    .join(' ')

  // Shared body/affordance fragments — identical in both layouts; only their wrapping differs.
  const quotedBlock = quoted ? (
    quoted.loaded ? (
      <button type="button" className="message__quote" onClick={quoted.onJump} aria-label={t('timeline.repliedMessage')}>
        {quoted.authorAgent !== undefined && <AgentAvatar color={quoted.authorAgent} size="gestao" />}
        <span className="message__quote-author">{quoted.author}</span>
        <span className="message__quote-text">{quoted.excerpt}</span>
      </button>
    ) : (
      // Degraded preview: the target is outside the loaded window. Neutral label, NOT clickable
      // (jump-with-backfill is deferred — PLANO-FASE-1-REPLY §0.5/§8).
      <span className="message__quote message__quote--unavailable">{t('timeline.earlierMessage')}</span>
    )
  ) : null

  // Edit surface (ADR-051 PR-5b): the WYSIWYG island in edit mode replaces the old single-line
  // <input>. It seeds from the message's rich (richDocToHTML) or, for a plain message, its escaped
  // text (escapeToParagraph) — so a FORMATTED message re-opens WITH its formatting and saves the rich
  // (no flatten). Save hands the ComposeResult to onEdit; Cancel/Esc drops the edit. onSend is unused
  // in edit mode (a required prop) — a no-op. No `users` → no mention picker (parity: editMessage
  // carries no mentions). Rendered only for a text body (canEdit already guarantees it).
  const bodyBlock =
    editing && m.body.kind === 'text' ? (
      <span className="message__edit">
        <RichComposer
          onSend={() => {}}
          initialHTML={m.body.rich ? richDocToHTML(m.body.rich) : escapeToParagraph(m.body.text)}
          onSave={(body) => {
            setEditing(false)
            onEdit?.(m, body)
          }}
          onCancel={() => setEditing(false)}
        />
      </span>
    ) : (
      <MessageBodyView
        body={m.body}
        authorName={author}
        groupMentions={groupMentions}
        usersById={usersById}
        selfId={selfId}
        onAnswer={onAnswer ? (option) => onAnswer(m, option) : undefined}
        command={m.command}
        formReply={m.formReply}
        onOpenImage={onOpenImage}
      />
    )

  // Always this wrapper, in every state: the send states dim the body alone (§10 items 5–6), and a
  // wrapper that came and went with the status would remount the body when the message settles.
  const contentBlock = (
    <div className="message__content">
      {quotedBlock}
      {bodyBlock}
    </div>
  )

  // A card's close is an edit of its author; the card shows the close, never "(editada)" (§17.1).
  const editedBlock = m.editedAt !== undefined && m.body.kind !== 'approval' ? <span className="message__edited">{t('timeline.edited')}</span> : null
  const editOpenBlock =
    canEdit && !editing ? (
      <button type="button" className="message__edit-open" onClick={startEdit} title={t('timeline.editMessage')} aria-label={t('timeline.editMessage')}>
        <Edit />
      </button>
    ) : null

  const deleteOpenBlock =
    canDelete && !editing && !confirmingDelete ? (
      <button
        type="button"
        className="message__delete-open"
        onClick={() => setConfirmingDelete(true)}
        title={t('timeline.deleteMessage')}
        aria-label={t('timeline.deleteMessage')}
      >
        <Trash />
      </button>
    ) : null

  // Calm send/fail states (C6, manifest workspace.md §10 items 5–6): no spinner, no alert background.
  // "Failed" and its Retry stay visible under the body, always — never only on hover.
  const statusBlock = (
    <>
      {m.status === 'pending' && <span className="message__status message__status--send">{t('timeline.sending')}</span>}
      {m.status === 'failed' && (
        <span className="message__status message__status--send">
          <span className="message__status--failed">{t('timeline.failed')}</span>
          {onRetry && (
            <>
              <span aria-hidden="true">{GLYPH.dot}</span>
              <button type="button" className="message__retry-inline" onClick={() => onRetry(m)}>
                {t('timeline.retry')}
              </button>
            </>
          )}
        </span>
      )}
    </>
  )

  // Under the body when the message mentions the viewer (manifest workspace.md §11 item 1).
  const mentionBlock = m.mentionsMe ? (
    <span className="message__mention">
      <span className="message__mention-dot" aria-hidden="true" />
      {t('timeline.mentionsYou')}
    </span>
  ) : null

  // ADR-093 (Proposto), workspace.md §21.1 item 8: "comando para {agente}" under the body of a command
  // message, where "menção a você" sits — in a continuation and in the thread too.
  // ADR-103 (Proposto), §26 item 8: who answered a form the agent opened from the command, under that line.
  const commandBlock = m.command ? (
    <>
      <span className="message__command-line">
        {t('timeline.commandFor', { agent: usersById[m.command.agent]?.displayName ?? t('timeline.someone') })}
      </span>
      {m.formReply && <span className="message__form-reply">{formReplyLine(m.formReply, usersById, selfId)}</span>}
    </>
  ) : null

  // Only with a reaction: a message without one reserves no line (§11 items 2 and 8, #277).
  const reactionsBlock = onReact ? <Reactions reactions={m.reactions} onToggle={(emoji) => onReact(m, emoji)} /> : null

  // Never on a pending message: a reaction needs a real target, like reply and thread below.
  const reactOpenBlock =
    onReact && actions.react ? (
      <QuickReact className="message__react-open" onPick={(emoji) => onReact(m, emoji)} />
    ) : null

  // Reply affordance: main timeline only and never on a pending message — the target needs a REAL
  // event id (PLANO-FASE-1-REPLY §6); the ACL still fails loud if called. Mirrors the thread affordance.
  const replyOpenBlock =
    onReply && actions.reply ? (
      <button type="button" className="message__reply-open" onClick={() => onReply(m)} title={t('timeline.reply')} aria-label={t('timeline.reply')}>
        <Reply />
      </button>
    ) : null
  // Only main-timeline messages open a thread (a thread reply has a threadParent).
  const threadOpenBlock =
    onOpenThread && actions.thread ? (
      <button type="button" className="message__thread-open" onClick={() => onOpenThread(m)} title={t('timeline.replyInThread')} aria-label={t('timeline.replyInThread')}>
        <Thread />
      </button>
    ) : null

  // "Copiar texto" (manifest workspace.md §25.1 items 1, 2 and 5): after "Responder na thread", before
  // "Editar"; only where the copy rule gives the message a text. A copy that worked swaps the button for
  // the check and "Copiado" (role="status"); a refused one changes nothing on screen (N8 a) and leaves
  // nothing raw on the console.
  const copyText = actions.copy
  const copy = (): void => {
    if (copyText === undefined) return
    const button = copyOpenRef.current
    const done = (): void => {
      refocusCopy.current = button !== null && document.activeElement === button
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS)
    }
    try {
      navigator.clipboard?.writeText(copyText).then(done, () => {})
    } catch {
      // A clipboard that throws before the promise is a refusal too (N8 a).
    }
  }
  const copyBlock =
    copyText === undefined ? null : copied ? (
      <span className="message__copied" role="status">
        <Check />
        {t('timeline.copied')}
      </span>
    ) : (
      <button type="button" className="message__copy-open" ref={copyOpenRef} onClick={copy} title={t('timeline.copyText')} aria-label={t('timeline.copyText')}>
        <Copy />
      </button>
    )

  // Thread summary (ADR-066): under a main-timeline root that has replies — "N replies", when the
  // latest one was sent, and the unread marker: a dot without a number named "Unread replies"
  // (ADR-067 — a boolean, the same in encrypted and cleartext rooms). Opens the thread through the
  // SAME path as "Reply in thread". Only where a thread can be opened (the ThreadPanel's root
  // rendering passes no onOpenThread → no summary there).
  const summary = m.threadSummary
  const threadSummaryBlock =
    onOpenThread && summary && m.threadParent === undefined ? (
      <button type="button" className="message__thread-summary" onClick={() => onOpenThread(m)}>
        <span>
          {t('timeline.replies', { n: summary.replyCount })}{' '}
          <span className="message__thread-last">
            {GLYPH.dot} {lastReplyOf(summary.latestReplyAt)}
          </span>
        </span>
        {threadUnread && <span className="unread-dot" role="img" aria-label={t('timeline.unreadReplies')} />}
      </button>
    ) : null

  // Action bar (OG-6, manifest workspace.md §11 item 4): the per-message affordances in one card
  // revealed on hover and focus — React · Reply · Thread · Copy, then Edit · Delete on one's own. Below the
  // width breakpoint the bar does not exist (T6, §29 item 3): touch, the keyboard and the pointer reach the
  // same actions through the sheet (the long press and "Mais ações" below; M3b).
  // While a delete is being confirmed (ADR-075 dec. 4) the bar holds only the question and its two
  // answers, in the edit mode's inline idiom; it stays shown without hover. Esc cancels.
  const actionsBlock =
    confirmingDelete && canDelete ? (
      <span
        className="message__actions message__actions--confirming"
        onKeyDown={(e) => {
          if (e.key === 'Escape') setConfirmingDelete(false)
        }}
      >
        <span className="message__delete-question">{t('timeline.deleteQuestion')}</span>
        <button
          type="button"
          className="message__delete-confirm"
          onClick={() => {
            setConfirmingDelete(false)
            onDelete?.(m)
          }}
        >
          {t('timeline.delete')}
        </button>
        <button
          type="button"
          className="message__delete-cancel"
          ref={cancelDeleteRef}
          onClick={() => setConfirmingDelete(false)}
        >
          {t('timeline.cancel')}
        </button>
      </span>
    ) : reactOpenBlock || editOpenBlock || deleteOpenBlock || replyOpenBlock || threadOpenBlock || copyBlock ? (
      // While "Copiado" shows, the bar stays shown without hover: the button it replaced may have held the focus.
      <span className={copied ? 'message__actions message__actions--copied' : 'message__actions'}>
        {reactOpenBlock}
        {replyOpenBlock}
        {threadOpenBlock}
        {copyBlock}
        {editOpenBlock}
        {deleteOpenBlock}
      </span>
    ) : null

  // "Mais ações" (§23.8 item 8, §29 item 3): on the narrow window, shown under keyboard or screen-reader focus
  // and, with a fine pointer, on hover (styles.narrow.css); it opens the same sheet.
  const moreBlock = sheetable ? (
    <button type="button" className="message__more" ref={moreRef} onClick={openActions} title={t('timeline.moreActions')} aria-label={t('timeline.moreActions')}>
      <More size={20} />
    </button>
  ) : null
  const setRow = (el: HTMLElement | null): void => {
    rowRefLocal.current = el
    rowRef?.(el)
  }

  // Flat layout (ThreadPanel and any caller that supplies no group context) — unchanged.
  if (!grouped) {
    return (
      <article
        ref={setRow}
        className={className}
        aria-busy={m.status === 'pending' ? 'true' : undefined}
        data-highlight={highlighted ? 'true' : undefined}
        data-held={held ? 'true' : undefined}
        data-editing={editingBelow ? 'true' : undefined}
        onAnimationEnd={highlighted ? endHighlight : undefined}
        {...press}
      >
        {authorAgent !== undefined && <AgentAvatar color={authorAgent} size="gestao" />}
        <span className="message__author">{authorLabel}</span>
        {contentBlock}
        {editedBlock}
        {statusBlock}
        {commandBlock}
        {mentionBlock}
        {reactionsBlock}
        {threadSummaryBlock}
        {actionsBlock}
        {moreBlock}
      </article>
    )
  }

  // Grouped layout: an avatar/timestamp gutter beside a content column. The first row of a run
  // carries the avatar + author header; continuations carry only a muted timestamp in the gutter.
  return (
    <article
        ref={setRow}
        className={className}
        aria-busy={m.status === 'pending' ? 'true' : undefined}
        data-highlight={highlighted ? 'true' : undefined}
        data-held={held ? 'true' : undefined}
        data-editing={editingBelow ? 'true' : undefined}
        onAnimationEnd={highlighted ? endHighlight : undefined}
        {...press}
      >
      <span className="message__avatar">
        {isGroupStart ? (
          // Afordância de perfil-de-outro (ADR-043): o avatar do autor abre o perfil. O Avatar é
          // decorativo (aria-hidden); o aria-label do botão carrega o NOME limpo, nunca o id (P1).
          <button
            type="button"
            className="message__author-open message__author-open--avatar"
            onClick={() => onOpenProfile?.(m.author)}
            aria-label={t('timeline.viewProfile', { name: author })}
          >
            {authorAgent !== undefined ? (
              <AgentAvatar color={authorAgent} />
            ) : (
              <Avatar label={avatarLabel} src={authorAvatar} size="cotidiano" variant={mine ? 'accent' : 'greige'} presence={presence} />
            )}
          </button>
        ) : m.status === 'pending' ? (
          <span className="message__time-rail" aria-hidden="true">{GLYPH.dot}</span>
        ) : m.status === 'failed' ? (
          <span className="message__time-rail message__time-rail--failed" aria-hidden="true">{GLYPH.failed}</span>
        ) : (
          <span className="message__time-rail">{timeOf(m.sentAt)}</span>
        )}
      </span>
      <div className="message__main">
        {isGroupStart && (
          <span className="message__meta">
            {/* O nome do autor também abre o perfil (ADR-043). aria-label com o nome limpo (P1). */}
            <button
              type="button"
              className="message__author-open"
              onClick={() => onOpenProfile?.(m.author)}
              aria-label={t('timeline.viewProfile', { name: author })}
            >
              <span className="message__author">{authorLabel}</span>
            </button>
            <span className="message__timestamp">{timeOf(m.sentAt)}</span>
          </span>
        )}
        {contentBlock}
        {editedBlock}
        {statusBlock}
        {commandBlock}
        {mentionBlock}
        {reactionsBlock}
        {threadSummaryBlock}
        {actionsBlock}
        {moreBlock}
      </div>
    </article>
  )
}

// How long "Copiado" stands in for the copy button (§25.1 item 2, "cerca de 1,5 s"): a component constant.
export const COPIED_MS = 1500

// The keyframes that end a row's highlight (styles.css): the pulse, or under reduced motion the fade
// that follows the solid hold.
const HIGHLIGHT_ANIMATIONS = new Set(['highlight-linger', 'highlight-out'])

// How close to the bottom still counts as "at the bottom" — absorbs sub-pixel scroll positions
// (zoom, fractional row heights), so a reader at the end is not mistaken for one reading history.
const BOTTOM_SLACK_PX = 8

// Main timeline.
// The sentence of an agent exit (workspace.md §39 item 3): the person's name only when the ACL confirmed it
// and the organization names them; "you" only for the operator's own exit (P10); a removal never has a name.
function exitKeyOf(exit: AgentExitLine): { key: Key; named: boolean } {
  if (exit.code === 'removal') return { key: 'timeline.agentExit.removal', named: false }
  if (exit.code === 'operator') {
    if (exit.byYou) return { key: 'timeline.agentExit.operatorByYou', named: false }
    return exit.personName ? { key: 'timeline.agentExit.operator', named: true } : { key: 'timeline.agentExit.operatorNoName', named: false }
  }
  return exit.personName ? { key: 'timeline.agentExit.transfer', named: true } : { key: 'timeline.agentExit.transferNoName', named: false }
}

// The line an agent exit draws (ADR-120 dec. 9; workspace.md §39 items 1 and 2): not a message — no actions,
// no reaction, no thread. The two names in medium weight, without "@" (not a mention); the agent removed from
// the organization is drawn in the default colour (M2).
export function AgentExitRow({ exit }: { exit: AgentExitLine }) {
  const { key, named } = exitKeyOf(exit)
  const mark = '\u0000'
  const parts = t(key, { agent: mark, person: mark }).split(mark)
  const nodes: ReactNode[] = [parts[0]]
  nodes.push(<span className="agent-exit__name" key="agent">{exit.agentAt.name}</span>, parts[1])
  if (named) nodes.push(<span className="agent-exit__name" key="person">{exit.personName}</span>, parts[2])
  return (
    <div className="agent-exit" data-agent-exit="">
      <p className="agent-exit__text">
        <AgentAvatar color={exit.agentAt.color ?? 'areia'} size="gestao" />
        <span>{nodes}</span>
      </p>
    </div>
  )
}

const NO_EXITS: AgentExitLine[] = []

// The exits that fall inside the loaded stretch: with older history still to load, an exit before the first
// message waits for its page.
function exitsInStretch(exits: AgentExitLine[], messages: Message[], more: boolean): AgentExitLine[] {
  if (!more) return exits
  const first = messages[0]
  if (!first) return []
  return exits.filter((e) => e.at >= first.sentAt)
}

export function Timeline({
  messages,
  exits = NO_EXITS,
  usersById,
  groupMentions,
  onRetry,
  onReact,
  onOpenThread,
  onEdit,
  onDelete,
  onReply,
  onOpenProfile,
  presenceOf,
  threadUnreadOf,
  onLoadOlder,
  jumping = false,
  highlight,
  onHighlightEnd,
  selfId,
  onAnswer,
  onOpenActions,
  held,
  editingBelow,
}: {
  messages: Message[]
  // ADR-120 (Proposto) dec. 9: the conversation's agent exits, each placed by its time between the messages.
  exits?: AgentExitLine[]
  usersById: Record<string, User>
  groupMentions?: GroupMentionContext
  onRetry?: (message: Message) => void
  onReact?: (message: Message, emoji: string) => void
  onOpenThread?: (message: Message) => void
  onEdit?: (message: Message, body: ComposeResult) => void
  onDelete?: (message: Message) => void
  onReply?: (message: Message) => void
  // Perfil-de-outro (ADR-043): repassado a cada MessageRow pra abrir o perfil do autor (mesmo
  // caminho de onReply/onOpenThread). Só o header (isGroupStart) o usa.
  onOpenProfile?: (user: UserId) => void
  // Presença de linha (ADR-056 rollout, §8.4): leitura síncrona mapa-primeiro composta pelo
  // Workspace (presenceByUser[id] ?? onGetPresence(id) — caminho (b)). Opcional: o harness bare a
  // omite e o avatar de group-start fica sem a prop (DOM byte-idêntico, ADR-036 addendum).
  presenceOf?: (user: UserId) => Presence
  // Whether a root's thread has an unread reply (ADR-067), composed by the Workspace from useChat's
  // per-root map. Optional: absent → no marker.
  threadUnreadOf?: (root: Message) => boolean
  // The viewer's own id, opaque — an approval card's answer by the viewer reads "Você" (§17.1 item 7).
  selfId?: UserId
  // Answer an approval card (ADR-091 dec. 14), repassed to each MessageRow.
  onAnswer?: (message: Message, option: string) => void
  onLoadOlder?: () => void
  // A search jump in flight (manifest workspace.md §8 item 10): the sticky pill on top, and the rows
  // inert while it lasts — the timeline does not dim (§6.1).
  jumping?: boolean
  // The row a jump reached (§8 item 9): scrolled to the centre and highlighted.
  highlight?: { id: MessageId; seq: number }
  onHighlightEnd?: () => void
  // The action sheet (§23.8), on the narrow window only, and the row it holds over its scrim.
  onOpenActions?: (message: Message, origin: ActionsOrigin) => void
  held?: MessageId
  // The message in the bottom composer's edit (narrow), marked on its row.
  editingBelow?: MessageId
}) {
  // Rendered rows by message id, for the quoted preview's scroll-to-target. Kept in memory only —
  // ids never reach a DOM attribute (the render-scan sweeps innerHTML).
  const rowsById = useRef(new Map<string, HTMLElement>())

  // Bottom anchoring (§8.27 B). The timeline opens at its latest message and stays there while the
  // reader is at the bottom: new messages, and rows that grow after render (an image without
  // dimensions loading), re-anchor it. A reader who scrolled up to read history is never pulled
  // down — `atBottom` flips off on their scroll and only their own scroll back turns it on. The
  // Workspace remounts the Timeline per channel, so each conversation opens anchored.
  const scrollerRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  // Last scrollTop seen, so a scroll event can tell the reader moving UP from content growing below.
  // Growth alone never lets go of the bottom: the scroll event of our own anchoring can be dispatched
  // after the next row already grew (an image decoding), and reading only "distance to bottom" there
  // would mistake that growth for the reader leaving (the reload race measured in §8.27).
  const lastTop = useRef(0)
  const onScroll = (): void => {
    const el = scrollerRef.current
    if (!el) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX) atBottom.current = true
    else if (el.scrollTop < lastTop.current) atBottom.current = false
    lastTop.current = el.scrollTop
  }
  const anchor = (): void => {
    const el = scrollerRef.current
    if (!el || !atBottom.current || held !== undefined) return
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  const toggleResizes = useRef(new WeakMap<Element, number>())
  const releaseCardAnchor = (line: HTMLButtonElement) => {
    const group = line.closest('.message__group')
    const before = group?.getBoundingClientRect().height
    atBottom.current = false
    return () => {
      const el = scrollerRef.current
      if (!el) return
      if (group) {
        const height = group.getBoundingClientRect().height
        if (height !== before) toggleResizes.current.set(group, height)
      }
      lastTop.current = el.scrollTop
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 1
    }
  }
  // Before paint, so a new message never flashes above the fold.
  useLayoutEffect(() => anchorRef.current(), [messages, exits])
  // Growth after render (image load, late decrypt, a reaction row) and viewport changes (composer
  // growing): observe the scroller and every row group. observe() is idempotent per element, so the
  // re-run on each messages change only adds the new groups.
  const observer = useRef<ResizeObserver | null>(null)
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      // The toggle's resize may arrive after its layout effect has restored the bottom anchor.
      // Consume those entries and still handle any independent resize in the same delivery.
      const ownResizes = entries.filter(({ target }) => {
        const height = toggleResizes.current.get(target)
        toggleResizes.current.delete(target)
        return height !== undefined && height === target.getBoundingClientRect().height
      })
      if (!entries.length || ownResizes.length !== entries.length) anchorRef.current()
    })
    observer.current = ro
    return () => {
      ro.disconnect()
      observer.current = null
    }
  }, [])
  useEffect(() => {
    const el = scrollerRef.current
    const ro = observer.current
    if (!el || !ro) return
    ro.observe(el)
    for (const child of Array.from(el.children)) ro.observe(child)
  }, [messages, exits])

  // While a row is held over the sheet the Workspace scrolls it into place and the anchoring waits (§23.8
  // item 7, R3). On release the reader's place at the bottom comes back as it was before the hold.
  useLayoutEffect(() => {
    if (held === undefined) return
    const wasAtBottom = atBottom.current
    return () => {
      atBottom.current = wasAtBottom
      anchorRef.current()
    }
  }, [held])

  // A jump reached a row: centre it and let go of the bottom, so neither the anchoring nor a row that
  // grows afterwards pulls the reader away from it.
  useEffect(() => {
    if (!highlight) return
    const row = rowsById.current.get(highlight.id)
    if (!row) return
    atBottom.current = false
    row.scrollIntoView?.({ block: 'center' })
    lastTop.current = scrollerRef.current?.scrollTop ?? 0
  }, [highlight])

  // Resolve a reply's quoted preview against the ALREADY-LOADED timeline (PLANO-FASE-1-REPLY §0.5 —
  // lookup by id, no new read verb). Outside the window → degraded preview; loaded → clickable,
  // scrolls to the target row.
  const quotedFor = (m: Message): QuotedPreview | undefined => {
    if (m.replyTo === undefined) return undefined
    const target = messages.find((t) => t.id === m.replyTo)
    if (!target) return { loaded: false }
    const quotedAuthor = resolveAuthor(target, usersById, t('timeline.someone'))
    return {
      loaded: true,
      author: quotedAuthor.name,
      authorAgent: quotedAuthor.agentColor,
      excerpt: excerptOf(target.body),
      onJump: () => rowsById.current.get(target.id)?.scrollIntoView({ block: 'center' }),
    }
  }

  // Collapse consecutive messages from the same author into a group (author-change only — no time
  // break, owner decision 1). A day break is not a time window: the first message of a new local day
  // opens a group under its divider (manifest workspace.md §10 item 3). Each group renders as one
  // block: avatar + header on the first row, body-only continuations after it.
  // An agent exit enters by its time (PLANO-ADMIN §8.13 M1) and breaks the group it falls in.
  const shownExits = exitsInStretch(exits, messages, onLoadOlder !== undefined)
  const groups: Array<Message[] | AgentExitLine> = []
  let nextExit = 0
  const placeExitsBefore = (at: number): void => {
    while (nextExit < shownExits.length && shownExits[nextExit]!.at < at) groups.push(shownExits[nextExit++]!)
  }
  for (const m of messages) {
    placeExitsBefore(m.sentAt)
    const last = groups[groups.length - 1]
    if (Array.isArray(last) && last[0]!.author === m.author && dayOf(last[0]!) === dayOf(m)) last.push(m)
    else groups.push([m])
  }
  placeExitsBefore(Infinity)
  // The divider's key is its day, so loading older messages does not remount it. A clock skew between
  // senders can bring a day back, hence the occurrence count (a React key must stay unique).
  const dayCounts = new Map<string, number>()
  let previousDay: string | undefined

  const timeline = (
    <div className="timeline" role="log" aria-label={t('timeline.messages')} ref={scrollerRef} onScroll={onScroll}>
      {jumping && (
        <div className="timeline__jump" role="status">
          <Sweep />
          <span className="timeline__jump-text">{t('timeline.opening')}</span>
        </div>
      )}
      {onLoadOlder && (
        <button type="button" className="timeline__older" onClick={onLoadOlder} inert={jumping || undefined}>
          {t('timeline.loadOlder')}
        </button>
      )}
      {messages.length === 0 && <p className="timeline__empty">{t('timeline.empty')}</p>}
      {groups.flatMap((group) => {
        const at = Array.isArray(group) ? group[0]!.sentAt : group.at
        const day = dayKeyOf(at)
        const opensDay = day !== previousDay
        previousDay = day
        const dayCount = opensDay ? (dayCounts.get(day) ?? 0) + 1 : 0
        if (opensDay) dayCounts.set(day, dayCount)
        const dayLabel = dayLabelOf(at)
        const divider = (
          <div className="timeline__day" key={`${day}/${dayCount}`} role="separator" aria-label={dayLabel} inert={jumping || undefined}>
            <span className="timeline__day-rule" aria-hidden="true" />
            <span className="timeline__day-label" aria-hidden="true">{dayLabel}</span>
            <span className="timeline__day-rule" aria-hidden="true" />
          </div>
        )
        if (!Array.isArray(group)) {
          const line = <AgentExitRow key={group.id} exit={group} />
          return opensDay ? [divider, line] : [line]
        }
        const first = group[0]!
        // Author + avatar label come from the clean display name — never an id (P1).
        const avatarLabel = initialsOf(resolveAuthor(first, usersById, t('timeline.someone')).name)
        const groupBlock = (
          <div className="message__group" key={first.id} inert={jumping || undefined}>
            {group.map((m, idx) => (
              <MessageRow
                key={m.id}
                message={m}
                usersById={usersById}
                groupMentions={groupMentions}
                onRetry={onRetry}
                onReact={onReact}
                onOpenThread={onOpenThread}
                onEdit={onEdit}
                onDelete={onDelete}
                onReply={onReply}
                onOpenProfile={onOpenProfile}
                quoted={quotedFor(m)}
                isGroupStart={idx === 0}
                avatarLabel={avatarLabel}
                mine={m.mine === true}
                presence={presenceOf?.(m.author)}
                threadUnread={m.threadSummary ? threadUnreadOf?.(m) : undefined}
                highlighted={highlight?.id === m.id}
                onHighlightEnd={onHighlightEnd}
                selfId={selfId}
                onAnswer={onAnswer}
                onOpenActions={onOpenActions}
                held={held === m.id}
                editingBelow={editingBelow === m.id}
                rowRef={(el) => {
                  if (el) rowsById.current.set(m.id, el)
                  else rowsById.current.delete(m.id)
                }}
              />
            ))}
          </div>
        )
        return opensDay ? [divider, groupBlock] : [groupBlock]
      })}
    </div>
  )
  return <CardToggleContext.Provider value={releaseCardAnchor}>{timeline}</CardToggleContext.Provider>
}

const voiceSupportByMime = new Map<string, boolean>()

function supportsVoicePlayback(mimetype: string): boolean {
  const cached = voiceSupportByMime.get(mimetype)
  if (cached !== undefined) return cached
  const supported = document.createElement('audio').canPlayType(mimetype) !== ''
  voiceSupportByMime.set(mimetype, supported)
  return supported
}
