import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { Channel, ChannelId, Presence, SectionId, Sections, UserId } from '@tayet/client'
import { BellOff, Chevron, Close, More, Plus } from '../icons'
import { useLongPress } from '../long-press'
import { useRowDrag } from '../row-drag'
import { optionsLabel } from './ConversationMenu'
import { sectionOptionsLabel } from './SectionMenu'
import { loadArchivedCollapsed, saveArchivedCollapsed } from '../archived-pref'
import { Avatar, Button } from '../primitives'
import { useMedia } from '../MediaContext'
import { ChannelLabel } from './ChannelLabel'
import { AgentAvatar } from './AgentAvatar'
import { GroupBlock, groupCount } from './GroupBlock'
import { t } from '../i18n'

// Channel list. Renders the clean #name (channels) or peer displayName (DMs) + unread mark. NEVER
// renders channel.id (the opaque, protocol-shaped ADR-008 residual) — it lives only in the React key
// and click payload.
//
// Sectioned by kind (Track U/U3, F3): non-dm channels under "Canais", dm under "Mensagens diretas".
// Both sections are ALWAYS present (an empty one shows a quiet empty-state, not omission) so the
// per-section "+" is a stable, always-reachable compose entry. The exception is the third section,
// "Arquivados" (ADR-076 dec. 7, manifest workspace.md §9): present only with ≥1 archived channel,
// no "+", collapsible. The "+" seeds the compose intent
// (channel vs dm). The names are already clean from the translate layer (a channel is '#'+name, a DM
// is the peer's displayName).
//
// PR-β (manifest workspace.md §2/§7): a DM row carries the peer's avatar (photo when set, monogram
// as the fallback — ADR-036 dec. 5) with the presence dot; a CHANNEL row keeps the '#' idiom, no
// avatar (ratified). A PRIVATE channel row swaps the '#' for the lock (ChannelLabel, §8.35). The
// unread mark is a DISTINCT pattern from the presence dot (§3) — untouched.
//
// ADR-094 dec. 1 (manifest workspace.md §22.1 items 1 to 3, 5): a group conversation lives with the DMs,
// in the section's order, on the DM row's geometry with the numbered block in place of the avatar.
type Section = Sections['collapsed'][number]
type RowDrag = Pick<NonNullable<ReturnType<typeof useRowDrag>>, 'onPointerDown' | 'onClickCapture' | 'onDragStart'> & {
  id?: ChannelId
  buttons: Map<ChannelId, HTMLButtonElement>
}
const isDirect = (channel: Channel) => channel.kind === 'dm' || channel.kind === 'group'
const defaultSections = () => [
  { key: 'channels' as const, label: t('list.channels'), compose: { intent: 'channel' as const, label: t('list.newChannel') } },
  { key: 'direct' as const, label: t('list.dms'), compose: { intent: 'dm' as const, label: t('list.newDm') } },
]

// The row's options, wired by the Workspace. `onOpen` gets the row's ⋯ and its select button; `openId` is
// the row whose menu or sheet is open, `held` whether that is the sheet (the row sits above its scrim); `note` is
// the one failure note of the list, under its row.
export interface RowOptions {
  onOpen: (channel: Channel, more: HTMLElement, row: HTMLElement) => void
  openId?: ChannelId
  held?: boolean
  note?: { id: ChannelId; kind: 'mute' | 'unmute' | 'section' }
  focus?: { id: ChannelId; ref: RefObject<HTMLButtonElement | null> }
}

export type MoveFocus = { id: ChannelId; to?: SectionId | null; force?: boolean }
export type SectionFocus = { id: SectionId | 'channels'; onlyIfLost?: boolean }
export interface SectionOptions {
  onOpen: (section: SectionId, more: HTMLElement, label: HTMLElement) => void
  openId?: SectionId
  held?: boolean
}

type RenameCancel = 'keyboard' | 'blur' | 'focus-moved'
type CreateSection = { onSubmit: (name: string) => void; onCancel: () => void }
type RenameSection = { id: SectionId; onSubmit: (name: string) => void; onCancel: (reason: RenameCancel) => void }

const rowNoteKey = {
  mute: 'list.muteFailed',
  unmute: 'list.unmuteFailed',
  section: 'list.sectionSaveFailed',
} as const

function SectionNameField({ personal, section, onSubmit, onCancel }: {
  personal: Sections['sections']
  section?: Sections['sections'][number]
  onSubmit: (name: string) => void
  onCancel: (reason: RenameCancel) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const [error, setError] = useState<'list.sectionNameTaken' | 'list.sectionNameTooLong'>()
  const renaming = section !== undefined
  useLayoutEffect(() => {
    input.current?.focus()
    if (renaming) input.current?.select()
  }, [renaming])
  const label = t('list.sectionName')

  return (
    <div className={renaming ? 'channel-list__create channel-list__rename' : 'channel-list__create'}>
      <input
        ref={input}
        className="channel-list__create-input"
        aria-label={label}
        defaultValue={section?.name}
        placeholder={renaming ? undefined : label}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={() => setError(undefined)}
        onBlur={(e) => {
          const target = e.relatedTarget
          onCancel(target?.isConnected && target !== document.body ? 'focus-moved' : 'blur')
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onCancel('keyboard')
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            const name = e.currentTarget.value.trim()
            if (!name) return
            if (name === section?.name) onCancel('keyboard')
            else if ([...name].length > 40) setError('list.sectionNameTooLong')
            else if (personal.some(({ id, name: other }) => id !== section?.id && other.toLowerCase() === name.toLowerCase())) {
              setError('list.sectionNameTaken')
            } else onSubmit(name)
          }
        }}
      />
      {error && <p className="channel-list__create-error" role="alert" id={errorId}>{t(error)}</p>}
    </div>
  )
}

export function ChannelList({
  channels,
  selectedId,
  onSelect,
  onCompose,
  presenceOf,
  notificationsPrompt,
  results,
  awaiting,
  archived,
  onRestore,
  options: rowOptions,
  sections,
  onToggleSection,
  onDragStart,
  onDropConversation,
  sectionNote,
  create,
  focusAfterMove,
  sectionOptions,
  rename,
  focusSection,
}: {
  channels: Channel[]
  selectedId?: ChannelId
  onSelect: (id: ChannelId) => void
  onCompose?: (intent: 'channel' | 'dm') => void
  // Presença de linha (ADR-056 rollout, §8.4): o leitor do mapa único do useChat, threadado pelo
  // Workspace. Opcional — ausente (harness bare), o Avatar da DM fica sem a prop (DOM sem wrapper).
  presenceOf?: (u: UserId) => Presence
  // ADR-073 dec. 6: the notifications prompt, threaded by the Workspace from App. Absent (harness bare,
  // permission already decided, or dismissed) → no notice.
  notificationsPrompt?: { onEnable: () => void; onDismiss: () => void }
  // Search results (manifest workspace.md §8 item 4): while there is a query they replace the sections,
  // in the same scroll; the notice above stays.
  results?: ReactNode
  // "Aguardando você" on the narrow list (workspace.md §23.2 items 2 and 5): under the notice, above the sections.
  awaiting?: ReactNode
  // ADR-076: archived channels (§9 — a third section after the DMs, replaced by results like the
  // others) and the Restore verb. Absent/empty → no section.
  archived?: Channel[]
  onRestore?: (id: ChannelId) => Promise<void>
  // Absent (harness bare): no ⋯, no long press.
  options?: RowOptions
  sections?: Sections
  onToggleSection?: (section: Section, collapsed: boolean) => void
  onDragStart?: () => void
  onDropConversation?: (id: ChannelId, to: SectionId | null) => void
  sectionNote?: Section
  create?: CreateSection
  focusAfterMove?: MoveFocus & { onDone: () => void }
  sectionOptions?: SectionOptions
  rename?: RenameSection
  focusSection?: SectionFocus & { onDone: () => void }
}) {
  const portrait = onToggleSection ? sections : undefined
  const ordered = [...channels.filter((channel) => !isDirect(channel)), ...channels.filter(isDirect)]
  const personal = portrait?.sections ?? []
  const ids = new Set(personal.map(({ id }) => id))
  const grouped = new Map<Section, Channel[]>()
  for (const channel of ordered) {
    if (portrait && channel.archived) continue
    const placed = portrait?.placement[channel.id]
    const key = placed && ids.has(placed) ? placed : isDirect(channel) ? 'direct' : 'channels'
    const list = grouped.get(key)
    if (list) list.push(channel)
    else grouped.set(key, [channel])
  }
  const listSections = [
    ...personal.map(({ id, name }) => ({ key: id, label: name, compose: undefined })),
    ...defaultSections(),
  ]

  // Register only the button for this placement. A collapsed section's label may already be mounted.
  const focusTarget = useRef<HTMLButtonElement>(null)
  const focusId = focusAfterMove?.id
  const requestedPlacement = focusId === undefined ? undefined : portrait?.placement[focusId]
  const placement = requestedPlacement && ids.has(requestedPlacement) ? requestedPlacement : null
  const movedSection = focusAfterMove && (focusAfterMove.to === undefined || focusAfterMove.to === placement)
    ? [...grouped].find(([, items]) => items.some(({ id }) => id === focusId))?.[0]
    : undefined
  const focusLabel = movedSection && portrait?.collapsed.includes(movedSection) ? movedSection : undefined
  const options = rowOptions && movedSection && !focusLabel && focusId !== undefined
    ? { ...rowOptions, focus: { id: focusId, ref: focusTarget } }
    : rowOptions

  const nav = useRef<HTMLElement>(null)
  const regions = useRef(new Map<Element, Section>()).current
  const buttons = useRef(new Map<ChannelId, HTMLButtonElement>()).current
  const latest = useRef({ grouped, ids })
  useLayoutEffect(() => { latest.current = { grouped, ids } })
  const canDrop = (id: ChannelId, key: Section): boolean => {
    for (const [from, items] of latest.current.grouped) {
      const channel = items.find((c) => c.id === id)
      if (channel) {
        if (key === from) return false
        if (key === 'channels') return !isDirect(channel)
        if (key === 'direct') return isDirect(channel)
        return latest.current.ids.has(key)
      }
    }
    return false
  }
  const drag = useRowDrag(!!(onDragStart && onDropConversation && options && portrait && results == null), {
    hitTest: (x, y) => {
      const section = document.elementFromPoint(x, y)?.closest('section.channel-list__section')
      return section ? regions.get(section) ?? null : null
    },
    canDrop,
    scroller: () => nav.current,
    onStart: () => onDragStart?.(),
    onDrop: (id, key) => {
      if (canDrop(id, key)) onDropConversation?.(id, key === 'channels' || key === 'direct' ? null : key)
    },
  })
  useLayoutEffect(() => {
    if (!drag?.state) return
    const { id } = drag.state
    const origin = drag.origin.current
    if (!origin?.isConnected || buttons.get(id) !== origin || !ordered.some((c) => c.id === id && !c.archived)) drag.cancel()
  })
  const dragged = drag?.state && channels.find((c) => c.id === drag.state?.id)
  const rowDrag: RowDrag | undefined = drag && { ...drag, id: drag.state?.id, buttons }

  const sectionTarget = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!focusAfterMove) return
    const active = document.activeElement
    // When a rollback removes the focused row, restore it without stealing any newer focus.
    if (focusAfterMove.force || focusAfterMove.to !== undefined || active === document.body || !active?.isConnected) focusTarget.current?.focus()
    focusAfterMove.onDone()
  })
  useLayoutEffect(() => {
    if (!focusSection) return
    const active = document.activeElement
    if (!focusSection.onlyIfLost || active === document.body || !active?.isConnected) sectionTarget.current?.focus()
    focusSection.onDone()
  })

  return (
    <nav ref={nav} className="channel-list" aria-label={t('list.nav')} data-dragging={drag?.state ? '' : undefined}>
      {notificationsPrompt && (
        // workspace.md §14 item 3 / §6.7 (forks 4, 6, 7 do §8.18): coluna (texto + botão) com o ✕ ao lado.
        <div className="channel-list__notice" role="status">
          <div className="channel-list__notice-body">
            <p className="channel-list__notice-text">{t('list.notifyPrompt')}</p>
            <Button size="gestao" onClick={notificationsPrompt.onEnable}>
              {t('list.enableNotifications')}
            </Button>
          </div>
          <button
            type="button"
            className="channel-list__notice-dismiss"
            aria-label={t('list.dismiss')}
            title={t('list.dismiss')}
            onClick={notificationsPrompt.onDismiss}
          >
            <Close />
          </button>
        </div>
      )}
      {awaiting}
      {results ?? (
        <>
          {listSections.map(({ key, label, compose }) => {
            const items = grouped.get(key) ?? []
            const collapsed = portrait?.collapsed.includes(key) ?? false
            return (
              <Fragment key={key}>
                {key === 'channels' && create && <SectionNameField personal={personal} {...create} />}
                <section
                  className="channel-list__section"
                  aria-label={label}
                  ref={drag && ((element) => {
                    if (!element) return
                    regions.set(element, key)
                    return () => { regions.delete(element) }
                  })}
                  data-drop-target={drag?.state?.target === key ? '' : undefined}
                >
                  {rename && rename.id === key ? (
                    <SectionNameField personal={personal} section={personal.find(({ id }) => id === key)} {...rename} />
                  ) : (
                    <SectionHeader
                      section={key}
                      label={label}
                      items={items}
                      collapsed={collapsed}
                      options={sectionOptions}
                      focusRef={key === focusSection?.id ? sectionTarget : key === focusLabel ? focusTarget : undefined}
                      onToggle={portrait ? () => onToggleSection?.(key, !collapsed) : undefined}
                      compose={compose}
                      onCompose={onCompose}
                    />
                  )}
                  {portrait && sectionNote === key && <p className="channel-list__section-note" role="status">{t('list.sectionSaveFailed')}</p>}
                  {collapsed ? null : items.length === 0 ? (
                    <p className={compose ? 'channel-list__empty' : 'channel-list__empty channel-list__empty--personal'}>{t('list.empty')}</p>
                  ) : (
                    <ul>
                      {items.map((c) =>
                        c.kind === 'group' ? (
                          <GroupRow key={c.id} channel={c} selected={c.id === selectedId} onSelect={onSelect} options={options} drag={rowDrag} />
                        ) : c.kind === 'dm' ? (
                          <DmRow
                            key={c.id}
                            channel={c}
                            selected={c.id === selectedId}
                            onSelect={onSelect}
                            presenceOf={presenceOf}
                            options={options}
                            drag={rowDrag}
                          />
                        ) : (
                          <Row key={c.id} channel={c} kind="" selected={c.id === selectedId} onSelect={onSelect} options={options} drag={rowDrag}>
                            <RowName channel={c}>
                              <ChannelLabel channel={c} lockSize={13} />
                            </RowName>
                            <UnreadBadge channel={c} />
                          </Row>
                        ),
                      )}
                    </ul>
                  )}
                </section>
              </Fragment>
            )
          })}
          {archived && archived.length > 0 && <ArchivedSection channels={archived} onRestore={onRestore} />}
          {drag?.state && dragged && <DragGhost channel={dragged} width={drag.state.width} ghostRef={drag.ghostRef} />}
        </>
      )}
    </nav>
  )
}

function SectionHeader({ section, label, items, collapsed, options, focusRef, onToggle, compose, onCompose }: {
  section: Section
  label: string
  items: Channel[]
  collapsed: boolean
  options?: SectionOptions
  focusRef?: RefObject<HTMLButtonElement | null>
  onToggle?: () => void
  compose?: ReturnType<typeof defaultSections>[number]['compose']
  onCompose?: (intent: 'channel' | 'dm') => void
}) {
  const more = useRef<HTMLButtonElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const personal = section === 'channels' || section === 'direct' ? undefined : section
  const enabled = !!(personal && options && onToggle)
  const isOpen = enabled && options?.openId === personal
  const open = (): void => {
    if (personal && more.current && toggle.current) options?.onOpen(personal, more.current, toggle.current)
  }
  const press = useLongPress(enabled, open, { anyWidth: true })
  return (
    <div
      className={onToggle ? 'channel-list__section-header channel-list__section-header--toggle' : 'channel-list__section-header'}
      data-open={isOpen || undefined}
      data-held={(isOpen && options?.held) || undefined}
    >
      <h2 className="channel-list__section-title">
        {onToggle ? (
          <button
            type="button"
            className="channel-list__section-toggle"
            aria-expanded={!collapsed}
            ref={focusRef ? (button) => {
              toggle.current = button
              focusRef.current = button
            } : toggle}
            onClick={onToggle}
            {...press}
          >
            <span className="channel-list__section-label">{label}</span>
            <span className="channel-list__section-chevron"><Chevron size={12} /></span>
          </button>
        ) : label}
      </h2>
      {collapsed && <SectionAggregate items={items} />}
      {enabled && (
        <button
          ref={more}
          type="button"
          className="channel-list__section-more"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-label={sectionOptionsLabel(label)}
          onClick={open}
        >
          <More size={14} />
        </button>
      )}
      {compose && onCompose && (
        <button type="button" className="channel-list__section-add" aria-label={compose.label} onClick={() => onCompose(compose.intent)}>
          <Plus />
        </button>
      )}
    </div>
  )
}

function SectionAggregate({ items }: { items: Channel[] }) {
  const mentions = items.reduce((sum, channel) => sum + channel.unread.mentions, 0)
  if (mentions > 0) {
    return <span className="badge badge--mention" role="img" aria-label={t('list.mentions', { n: mentions })}>{mentions}</span>
  }
  return items.some((channel) => !channel.muted && channel.unread.count > 0) ? (
    <span className="channel__unread-dot" role="img" aria-label={t('list.unreadSome')} />
  ) : null
}

// ADR-076 / manifest workspace.md §9: the Archived section. The label is a toggle (collapsed by
// default, remembered per origin); rows are NOT buttons (no selection, no badge, no avatar/dot) and
// carry one action, Restore: "Restaurando…" while the verb pends, back to "Restaurar" with an inline
// notice on rejection. Completion is the stream's: channel.added moves the channel out of `channels`
// (the row and its state leave with it; the last one takes the section). P1: the button names the
// channel by its clean name, never the id.
type RestoreState = 'busy' | 'failed'

function ArchivedSection({
  channels,
  onRestore,
}: {
  channels: Channel[]
  onRestore?: (id: ChannelId) => Promise<void>
}) {
  const [open, setOpen] = useState(() => !loadArchivedCollapsed())
  const [restore, setRestore] = useState<Record<string, RestoreState>>({})

  // A row that left the list takes its state with it (a later re-archive starts at rest).
  useEffect(() => {
    setRestore((prev) => {
      const keep = Object.fromEntries(
        Object.entries(prev).filter(([id]) => channels.some((c) => (c.id as unknown as string) === id)),
      )
      return Object.keys(keep).length === Object.keys(prev).length ? prev : keep
    })
  }, [channels])

  const toggle = () => {
    const next = !open
    setOpen(next)
    saveArchivedCollapsed(!next)
  }

  const run = (id: ChannelId) => {
    if (!onRestore) return
    const key = id as unknown as string
    setRestore((prev) => ({ ...prev, [key]: 'busy' }))
    onRestore(id).catch(() => setRestore((prev) => ({ ...prev, [key]: 'failed' })))
  }

  return (
    <section className="channel-list__section channel-list__section--archived" aria-label={t('list.archived')}>
      <button type="button" className="channel-list__archived-toggle" aria-expanded={open} onClick={toggle}>
        <h2 className="channel-list__section-title">{t('list.archivedCount', { n: channels.length })}</h2>
        <span className="channel-list__archived-chevron">
          <Chevron />
        </span>
      </button>
      {open && (
        <ul>
          {channels.map((c) => {
            const state = restore[c.id as unknown as string]
            return (
              <li key={c.id} className="channel-list__archived-row">
                <span className="channel-list__archived-body">
                  <span className="channel__name channel__name--archived">
                    <ChannelLabel channel={c} />
                  </span>
                  {state === 'failed' && (
                    <span className="channel-list__restore-error" role="status">
                      {t('list.restoreFailed')}
                    </span>
                  )}
                </span>
                {onRestore && (
                  <Button
                    variant="ghost"
                    size="gestao"
                    className="channel-list__restore"
                    aria-label={t('list.restoreNamed', { name: c.name })}
                    disabled={state === 'busy'}
                    onClick={() => run(c.id)}
                  >
                    {state === 'busy' ? t('list.restoring') : t('list.restore')}
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// One DM row (per-row hook — the MemberRow precedent): resolves the peer's opaque photo via
// useMedia; the Avatar primitive owns the photo>monogram fallback and the presence wrapper/dot.
// Edge (DM without peer, e.g. a malformed m.direct): no dot, monogram from the name — the row
// never breaks. P1: peer feeds ONLY the presenceOf lookup, never an attribute or text.
function DmRow({
  channel,
  selected,
  onSelect,
  presenceOf,
  options,
  drag,
}: {
  channel: Channel
  selected: boolean
  onSelect: (id: ChannelId) => void
  presenceOf?: (u: UserId) => Presence
  options?: RowOptions
  drag?: RowDrag
}) {
  return (
    <Row channel={channel} kind="channel--dm" selected={selected} onSelect={onSelect} options={options} drag={drag}>
        <DmAvatar channel={channel} presenceOf={presenceOf} />
        <RowName channel={channel}>
          <ChannelLabel channel={channel} />
        </RowName>
        <UnreadBadge channel={channel} />
    </Row>
  )
}

function DmAvatar({ channel, presenceOf }: { channel: Channel; presenceOf?: (u: UserId) => Presence }) {
  const avatar = useMedia(channel.peerAvatar, 'thumbnail').url
  // ADR-086: an agent's DM carries the agent avatar, without a photo or presence.
  if (channel.peerAgent) return <AgentAvatar color={channel.peerAgent.color} />
  return <Avatar label={channel.name[0] ?? '?'} src={avatar} size="cotidiano" presence={channel.peer ? presenceOf?.(channel.peer) : undefined} />
}

function DragGhost({ channel, width, ghostRef }: { channel: Channel; width: number; ghostRef: (node: HTMLDivElement | null) => void }) {
  const kind = channel.kind === 'dm' ? ' channel--dm' : channel.kind === 'group' ? ' channel--group' : ''
  return (
    <div ref={ghostRef} className={`channel channel-drag-ghost${kind}`} aria-hidden="true" style={{ width }}>
      {channel.kind === 'dm' && <DmAvatar channel={channel} />}
      {channel.kind === 'group' && <GroupBlock count={groupCount(channel.participants)} agent={(channel.participantAgents ?? 0) > 0} size="list" />}
      <span className="channel__name"><ChannelLabel channel={channel} lockSize={13} /></span>
    </div>
  )
}

// One group conversation row (ADR-094; workspace.md §22.1 items 2, 3 and 5): the DM row's geometry, the
// numbered block in place of the avatar (with the agent's dot when an agent takes part), no presence,
// the name on one line with the ellipsis. With nobody else, "Só você", quiet. P1: participants feed
// only the count, never an attribute or text.
function GroupRow({
  channel,
  selected,
  onSelect,
  options,
  drag,
}: {
  channel: Channel
  selected: boolean
  onSelect: (id: ChannelId) => void
  options?: RowOptions
  drag?: RowDrag
}) {
  const alone = (channel.participants?.length ?? 0) === 0
  return (
    <Row channel={channel} kind="channel--group" selected={selected} onSelect={onSelect} options={options} drag={drag}>
        <GroupBlock count={groupCount(channel.participants)} agent={(channel.participantAgents ?? 0) > 0} size="list" />
        <RowName channel={channel} className={alone ? 'channel__name channel__name--alone' : 'channel__name'}>
          <ChannelLabel channel={channel} />
        </RowName>
        <UnreadBadge channel={channel} />
    </Row>
  )
}

// One conversation row of any kind: the select button, and with the options wired, the ⋯ beside it (a sibling,
// never inside it: the button's accessible name stays the conversation's), the long press on the button, and the
// failure note under it. A long press opens the options at any width; its click is claimed, so the row is not
// selected. A muted row carries `data-muted` (its name stays regular and quiet).
function Row({
  channel,
  kind,
  selected,
  onSelect,
  options,
  drag,
  children,
}: {
  channel: Channel
  kind: string
  selected: boolean
  onSelect: (id: ChannelId) => void
  options?: RowOptions
  drag?: RowDrag
  children: ReactNode
}) {
  const more = useRef<HTMLButtonElement>(null)
  const row = useRef<HTMLButtonElement>(null)
  const open = (): void => {
    if (options && more.current && row.current) options.onOpen(channel, more.current, row.current)
  }
  const press = useLongPress(options !== undefined, open, { anyWidth: true })
  const isOpen = options?.openId === channel.id
  const note = options?.note?.id === channel.id ? options.note : undefined
  const focusRef = options?.focus?.id === channel.id ? options.focus.ref : undefined
  return (
    <li className="channel-row" data-open={isOpen || undefined} data-held={(isOpen && options?.held) || undefined}
      data-dragging={drag?.id === channel.id ? '' : undefined}
    >
      <button
        ref={focusRef || drag ? (button) => {
          row.current = button
          if (focusRef) focusRef.current = button
          if (!button || !drag) return
          drag.buttons.set(channel.id, button)
          return () => {
            row.current = null
            if (focusRef) focusRef.current = null
            drag.buttons.delete(channel.id)
          }
        } : row}
        type="button"
        className={['channel', kind, selected && 'channel--selected'].filter(Boolean).join(' ')}
        data-muted={channel.muted || undefined}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(channel.id)}
        {...press}
        {...(drag && {
          onPointerDown: (e) => { press?.onPointerDown(e); drag.onPointerDown(e, channel.id) },
          onClickCapture: (e) => { press?.onClickCapture(e); drag.onClickCapture(e) },
          onDragStart: drag.onDragStart,
        })}
      >
        {children}
      </button>
      {options && (
        <button
          ref={more}
          type="button"
          className="channel-row__more"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-label={optionsLabel(channel)}
          onClick={open}
        >
          <More size={14} />
        </button>
      )}
      {note && (
        <p className="channel-row__note" role="status">
          {t(rowNoteKey[note.kind])}
        </p>
      )}
    </li>
  )
}

// The row's name; a muted conversation adds the crossed bell right after it, so the accessible name reads the
// name, then "muted", then the unread mark.
function RowName({ channel, className = 'channel__name', children }: { channel: Channel; className?: string; children: ReactNode }) {
  if (!channel.muted) return <span className={className}>{children}</span>
  return (
    <span className="channel__title">
      <span className={className}>{children}</span>
      <span className="channel__muted" role="img" aria-label={t('list.muted')}>
        <BellOff size={13} />
      </span>
    </span>
  )
}

// workspace.md §13 item 5: the dot and the pill are exclusive; the pill's number is the mentions. A muted row has
// no dot, and its pill shows whenever there is a mention, even with no count (a muted conversation counts only
// what still notifies).
function UnreadBadge({ channel }: { channel: Channel }) {
  const { count, mentions } = channel.unread
  if (channel.muted ? mentions === 0 : count === 0) return null
  if (mentions === 0) {
    return <span className="channel__unread-dot" aria-label={t('list.unread', { n: count })} />
  }
  return (
    <span className="badge badge--mention" aria-label={t('list.mentions', { n: mentions })}>
      {mentions}
    </span>
  )
}
