import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MentionGroup, MentionGroupId, Person, RichInline, User } from '@tayet/client'
import { initialsOf } from '../author'
import { t, getLocale } from '../i18n'
import { Users } from '../icons'
import { useMedia } from '../MediaContext'
import { Avatar } from '../primitives'

export type GroupMentionContext = {
  groups?: MentionGroup[]
  people?: Person[]
  onOpen?: (id: MentionGroupId, button: HTMLButtonElement) => void
  sheetSource?: HTMLElement
}

function Member({ user }: { user: User }) {
  const { url } = useMedia(user.avatar, 'thumbnail')
  return <li><Avatar size="gestao" label={initialsOf(user.displayName)} src={url} />{user.displayName}</li>
}

export function GroupDetail({ group, people = [] }: { group: MentionGroup; people?: Person[] }) {
  const ids = new Set(group.members)
  const members = people.filter(({ user }) => ids.has(user.id))
    .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, getLocale()))
  return (
    <div className="group-detail">
      <div className="group-detail__header">
        <span className="group-detail__tile" aria-hidden="true"><Users size={15} /></span>
        <div>
          <div className="group-detail__name">{group.name}</div>
          <div className="group-detail__meta">@{group.handle}</div>
        </div>
      </div>
      {group.description !== null && <p className="group-detail__description">{group.description}</p>}
      <div className="group-detail__divider" />
      <div className="group-detail__meta">{t('timeline.groupMembers', { n: group.members.length })}</div>
      {members.length > 0 && <ul>{members.slice(0, 5).map(({ user }) => <Member key={user.id} user={user} />)}</ul>}
      {members.length > 5 && <div className="group-detail__meta">{t('timeline.groupMore', { n: members.length - 5 })}</div>}
    </div>
  )
}

export function GroupMention({ node, context }: {
  node: Extract<RichInline, { group: MentionGroupId }>
  context?: GroupMentionContext
}) {
  const group = context?.groups?.find((g) => g.id === node.group && g.active)
  const onOpen = context?.onOpen
  const [open, setOpen] = useState(false)
  const visible = open && !!group && !onOpen
  const pill = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const button = pill.current
    const popover = panel.current
    if (!visible || !button || !popover) return
    // Measure against the viewport, including for a pill inside a clipped thread root.
    popover.style.maxHeight = ''
    const anchor = button.getBoundingClientRect()
    const { width, height } = popover.getBoundingClientRect()
    const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--space-8')) || 0
    const below = Math.max(0, window.innerHeight - anchor.bottom - gap)
    const above = Math.max(0, anchor.top - gap)
    const up = height > below && (height <= above || above > below)
    const room = up ? above : below
    popover.style.left = `${Math.max(0, Math.min(anchor.left, window.innerWidth - width))}px`
    popover.style.top = up ? '' : `${anchor.bottom + gap}px`
    popover.style.bottom = up ? `${window.innerHeight - anchor.top + gap}px` : ''
    if (height > room) popover.style.maxHeight = `${room}px`
    if (document.activeElement !== popover) popover.focus({ preventScroll: true })
  }, [visible, group, context?.people])

  useEffect(() => {
    if (open && !visible) setOpen(false)
    if (!visible) return
    const close = () => setOpen(false)
    const away = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!pill.current?.contains(target) && !panel.current?.contains(target)) close()
    }
    const scroll = (event: Event) => {
      const target = event.target
      if (target === window || (target instanceof Node && target.contains(pill.current))) close()
    }
    document.addEventListener('mousedown', away)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', away)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', close)
    }
  }, [open, visible])

  if (!group) return <span className="group-mention group-mention--off">@{node.handle}</span>
  return (
    <span className="group-mention__anchor" onBlur={(e) => {
      if (visible && !e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget)) setOpen(false)
    }}>
      <button type="button" ref={pill} className="group-mention" aria-haspopup="dialog"
        aria-expanded={onOpen ? !!context.sheetSource && context.sheetSource === pill.current : visible}
        onMouseDown={(e) => {
          // A pointer press can blur the panel before click without focusing the pill.
          if (visible && e.button === 0) e.preventDefault()
        }}
        onClick={(e) => {
          if (onOpen) onOpen(group.id, e.currentTarget)
          else {
            if (visible) e.currentTarget.focus({ preventScroll: true })
            setOpen(!visible)
          }
        }}
      >@{node.handle}</button>
      {visible && createPortal(
        <div ref={panel} className="group-mention__popover" role="dialog" tabIndex={-1}
          aria-label={t('timeline.groupLabel', { handle: group.handle })}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            setOpen(false)
            pill.current?.focus({ preventScroll: true })
          }}
        >
          <GroupDetail group={group} people={context?.people} />
        </div>,
        document.body,
      )}
    </span>
  )
}
