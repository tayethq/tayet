import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import type { Channel, SectionId, Sections } from '@tayet/client'
import { BottomSheet } from '../primitives'
import { Bell, BellOff, Check, Chevron, FolderMove, Plus } from '../icons'
import { bareName } from './ChannelLabel'
import { t } from '../i18n'

// The conversation row's options: the menu on a wide window and the sheet on a narrow one.

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

// Where the menu goes, relative to the positioned root: its left edge on the anchor's left edge, `gap` below the
// anchor; above it, `gap` over it, when the menu's height does not fit between that top and the root's bottom.
export function placeMenu(
  anchor: Box,
  menu: { width: number; height: number },
  root: Box,
  gap: number,
): { left: number; top: number; up: boolean } {
  const left = anchor.left - root.left
  const below = anchor.top + anchor.height + gap - root.top
  if (below + menu.height <= root.height) return { left, top: below, up: false }
  return { left, top: anchor.top - gap - menu.height - root.top, up: true }
}

export function placeSubmenu(item: Box, menu: Box, root: Box, size: Pick<Box, 'width' | 'height'>, gap: number) {
  const right = menu.left + menu.width - gap - root.left
  return {
    left: right + size.width <= root.width ? right : menu.left + gap - size.width - root.left,
    top: Math.max(0, Math.min(item.top - gap - root.top, root.height - size.height)),
  }
}

const boxOf = (el: Element): Box => el.getBoundingClientRect()
export const gapOf = (root: Element): number => parseFloat(getComputedStyle(root).getPropertyValue('--space-4')) || 0

export const optionsLabel = (channel: Channel): string => t('list.options', { name: bareName(channel) })

const muteLabel = (channel: Channel): string => t(channel.muted ? 'list.unmute' : 'list.mute')

export interface MoveOptions {
  sections: Sections['sections']
  current: SectionId | null
  onMove: (to: SectionId | null) => void
  onCreate: () => void
}

type OptionsProps = {
  channel: Channel
  pending: boolean
  onPick: () => void
  move?: MoveOptions
}

const focusChecked = (menu: HTMLElement | null): void => {
  menu?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
}

export function navigateMenu(e: KeyboardEvent<HTMLDivElement>): void {
  const key = e.key
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
  e.preventDefault()
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]'))
  const at = items.indexOf(document.activeElement as HTMLElement)
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : at + (key === 'ArrowDown' ? 1 : -1)
  items[(next + items.length) % items.length]?.focus()
}

// Both menus sit outside the conversation list, which scrolls.
export function ConversationMenu({
  channel,
  anchor,
  pending,
  onPick,
  onClose,
  move,
}: OptionsProps & { anchor: HTMLElement; onClose: (refocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const submenu = useRef<HTMLDivElement>(null)
  const moveItem = useRef<HTMLButtonElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const [sub, setSub] = useState<'hover' | 'focus' | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useLayoutEffect(() => {
    const menu = ref.current
    // The menu is a direct child of the positioned root.
    const root = menu?.parentElement
    if (!menu || !root) return
    const { left, top } = placeMenu(boxOf(anchor), boxOf(menu), boxOf(root), gapOf(root))
    setPlace({ left, top })
  }, [anchor])

  const placed = place !== null
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [placed])

  useEffect(() => {
    const outside = (e: PointerEvent): void => {
      const target = e.target as Node
      if (ref.current?.contains(target) || submenu.current?.contains(target) || anchor.contains(target)) return
      close.current(false)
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

  const closeSubmenu = (e: KeyboardEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    setSub(null)
    moveItem.current?.focus()
  }
  const openSubmenu = (): void => {
    if (sub === 'focus') focusChecked(submenu.current)
    else setSub('focus')
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Tab') onClose(false)
    else if (sub && (e.key === 'Escape' || e.key === 'ArrowLeft')) closeSubmenu(e)
    else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose(true)
    } else if (e.target === moveItem.current && ['ArrowRight', 'Enter', ' '].includes(e.key)) {
      e.preventDefault()
      openSubmenu()
    } else navigateMenu(e)
  }

  return (
    <>
      <div
        ref={ref}
        role="menu"
        aria-label={optionsLabel(channel)}
        className="conversation-menu"
        style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}
        onKeyDown={onKeyDown}
      >
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="conversation-menu__item"
          aria-disabled={pending || undefined}
          onPointerEnter={(e) => {
            if (e.pointerType !== 'mouse') return
            if (submenu.current?.contains(document.activeElement)) e.currentTarget.focus()
            setSub(null)
          }}
          onClick={() => { if (!pending) onPick() }}
        >
          {muteLabel(channel)}
        </button>
        {move && (
          <button
            ref={moveItem}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="conversation-menu__item"
            aria-haspopup="menu"
            aria-expanded={sub !== null}
            onPointerEnter={(e) => { if (e.pointerType === 'mouse') setSub((open) => open ?? 'hover') }}
            onClick={openSubmenu}
          >
            {t('list.moveTo')}
            <span className="conversation-move__chevron"><Chevron size={14} /></span>
          </button>
        )}
      </div>
      {move && sub && (
        <MoveSubmenu
          move={move}
          menu={ref}
          item={moveItem}
          submenu={submenu}
          focus={sub === 'focus'}
          onKeep={() => onClose(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'Escape') closeSubmenu(e)
            else if (e.key === 'Tab') onClose(false)
            else navigateMenu(e)
          }}
        />
      )}
    </>
  )
}

function MoveSubmenu({ move, menu, item, submenu, focus, onKeep, onKeyDown }: {
  move: MoveOptions
  menu: RefObject<HTMLDivElement | null>
  item: RefObject<HTMLButtonElement | null>
  submenu: RefObject<HTMLDivElement | null>
  focus: boolean
  onKeep: () => void
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void
}) {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const root = menu.current?.parentElement
    if (!root || !menu.current || !item.current || !submenu.current) return
    setPlace(placeSubmenu(boxOf(item.current), boxOf(menu.current), boxOf(root), boxOf(submenu.current), gapOf(root)))
  }, [item, menu, submenu, move.sections])

  const placed = place !== null
  useLayoutEffect(() => {
    if (placed && focus) focusChecked(submenu.current)
  }, [placed, focus, submenu])

  return (
    <div
      ref={submenu}
      role="menu"
      aria-label={t('list.moveToMenu')}
      className="conversation-menu conversation-menu--move"
      style={place ?? { visibility: 'hidden' }}
      onKeyDown={onKeyDown}
    >
      <Destinations move={move} onKeep={onKeep} />
    </div>
  )
}

function Destinations({ move, onKeep, sheet = false }: { move: MoveOptions; onKeep: () => void; sheet?: boolean }) {
  const rowClass = sheet ? 'message-sheet__row' : 'conversation-menu__item'
  const radio = (id: SectionId | null, name: string) => (
    <button
      key={id}
      type="button"
      role="menuitemradio"
      aria-checked={id === move.current}
      tabIndex={sheet ? undefined : -1}
      className={rowClass}
      onClick={() => id === move.current ? onKeep() : move.onMove(id)}
    >
      <span className="conversation-move__name">{name}</span>
      {id === move.current && <span className="conversation-move__check"><Check size={sheet ? 18 : 14} /></span>}
    </button>
  )

  return (
    <>
      {move.sections.length > 0 && (
        <>
          <div className="conversation-move__sections">
            {move.sections.map(({ id, name }) => radio(id, name))}
          </div>
          <div role="separator" className="conversation-move__separator" />
        </>
      )}
      {radio(null, t('list.defaultSection'))}
      <button type="button" role="menuitem" tabIndex={sheet ? undefined : -1} className={rowClass} onClick={move.onCreate}>
        {sheet && <Plus size={20} />}
        {t('list.newSection')}
      </button>
    </>
  )
}

export function ConversationSheet({
  channel,
  pending,
  onPick,
  onClose,
  returnFocus,
  move,
}: OptionsProps & { onClose: () => void; returnFocus: HTMLElement | null }) {
  const [screen, setScreen] = useState<'options' | 'move' | 'back'>('options')
  const menu = useRef<HTMLDivElement>(null)
  const moveItem = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (screen === 'move') focusChecked(menu.current)
    else if (screen === 'back') moveItem.current?.focus()
  }, [screen])

  return (
    <BottomSheet ariaLabel={optionsLabel(channel)} onClose={onClose} returnFocus={returnFocus}>
      {move && screen === 'move' ? (
        <>
          <div className="conversation-sheet__header">
            <button type="button" className="conversation-sheet__back" aria-label={t('list.back')} onClick={() => setScreen('back')}>
              <Chevron size={20} />
            </button>
            <span>{t('list.moveTo')}</span>
          </div>
          <div ref={menu} role="menu" aria-label={t('list.moveToMenu')} className="conversation-sheet__moves" onKeyDown={navigateMenu}>
            <Destinations move={move} onKeep={onClose} sheet />
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            className="message-sheet__row"
            aria-disabled={pending || undefined}
            onClick={() => { if (!pending) onPick() }}
          >
            {channel.muted ? <Bell size={20} /> : <BellOff size={20} />}
            {muteLabel(channel)}
          </button>
          {move && (
            <button ref={moveItem} type="button" className="message-sheet__row" aria-haspopup="menu" onClick={() => setScreen('move')}>
              <FolderMove size={20} />
              {t('list.moveTo')}
              <span className="conversation-move__chevron"><Chevron size={16} /></span>
            </button>
          )}
        </>
      )}
    </BottomSheet>
  )
}
