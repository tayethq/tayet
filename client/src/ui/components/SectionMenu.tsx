import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Chevron, Edit, Trash } from '../icons'
import { t } from '../i18n'
import { BottomSheet } from '../primitives'
import { gapOf, navigateMenu, placeMenu } from './ConversationMenu'

export const sectionOptionsLabel = (name: string): string => t('list.sectionOptions', { name })

type Props = {
  name: string
  anchor: HTMLElement
  returnFocus: HTMLElement
  narrow: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onRename: () => void
  onMove: (direction: 'up' | 'down') => void
  onDelete: () => void
  onClose: (refocus: boolean) => void
}

export function SectionMenu({ name, anchor, returnFocus, narrow, canMoveUp, canMoveDown, onRename, onMove, onDelete, onClose }: Props) {
  const items = [
    { label: t('list.renameSection'), Icon: Edit, pick: onRename },
    { label: t('list.moveSectionUp'), Icon: Chevron, pick: () => onMove('up'), disabled: !canMoveUp, up: true },
    { label: t('list.moveSectionDown'), Icon: Chevron, pick: () => onMove('down'), disabled: !canMoveDown },
    { label: t('list.deleteSection'), Icon: Trash, pick: onDelete, danger: true },
  ].map(({ label, Icon, pick, disabled, up, danger }) => {
    const className = narrow
      ? ['message-sheet__row', danger && 'message-sheet__row--danger', up && 'section-sheet__move-up'].filter(Boolean).join(' ')
      : `conversation-menu__item${danger ? ' conversation-menu__item--danger' : ''}`
    return (
      <Fragment key={label}>
        {!narrow && danger && <div className="conversation-move__separator" role="separator" />}
        <button
          className={className}
          type="button"
          role={narrow ? undefined : 'menuitem'}
          tabIndex={narrow ? undefined : -1}
          aria-disabled={disabled || undefined}
          onClick={() => { if (!disabled) pick() }}
        >
          {narrow && <Icon size={20} />}
          {label}
        </button>
      </Fragment>
    )
  })

  const label = sectionOptionsLabel(name)
  if (narrow) {
    return <BottomSheet ariaLabel={label} onClose={() => onClose(true)} returnFocus={returnFocus}>{items}</BottomSheet>
  }
  return <WideSectionMenu label={label} anchor={anchor} onClose={onClose}>{items}</WideSectionMenu>
}

function WideSectionMenu({ label, anchor, onClose, children }: {
  label: string
  anchor: HTMLElement
  onClose: Props['onClose']
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useLayoutEffect(() => {
    const menu = ref.current
    const root = menu?.parentElement
    if (!menu || !root) return
    const { left, top } = placeMenu(anchor.getBoundingClientRect(), menu.getBoundingClientRect(), root.getBoundingClientRect(), gapOf(root))
    setPlace({ left, top })
  }, [anchor])
  useLayoutEffect(() => {
    if (place) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [place])

  useEffect(() => {
    const outside = (e: PointerEvent): void => {
      const target = e.target as Node
      if (!ref.current?.contains(target) && !anchor.contains(target)) close.current(false)
    }
    const away = (): void => close.current(false)
    const list = anchor.closest('.channel-list')
    document.addEventListener('pointerdown', outside)
    list?.addEventListener('scroll', away)
    window.addEventListener('resize', away)
    return () => {
      document.removeEventListener('pointerdown', outside)
      list?.removeEventListener('scroll', away)
      window.removeEventListener('resize', away)
    }
  }, [anchor])

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className="conversation-menu"
      style={place ?? { visibility: 'hidden' }}
      onKeyDown={(e) => {
        if (e.key === 'Tab') onClose(false)
        else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose(true)
        } else navigateMenu(e)
      }}
    >
      {children}
    </div>
  )
}
