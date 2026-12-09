import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Person } from '@tayet/client'
import { Avatar } from '../primitives'
import { getLocale, t } from '../i18n'

// The operator picker of the remove confirm and of the transfer dialog (organization-admin.md §8.3 item 3; DS3,
// G8, G9): a combobox over a known set (people of the organization, never a directory), then the two lines with
// the numbers of the transfer. Only numbers, never a conversation's name. P1: name and email; the id is a key.
// The Admin's create (account-access.md §18.4 item 4, N4) reuses it with its own label and the chosen person's
// name as it shows ("Você ({nome})"), and never asks for the numbers (counts stay idle).

export type TransferCounts = { status: 'idle' | 'loading' | 'failed' } | { status: 'ready'; stays: number; leaves: number }

export function OperatorPicker({
  candidates,
  single,
  chosen,
  counts,
  indent = false,
  label,
  chosenName,
  placeholder,
  overlay = false,
  onChoose,
}: {
  candidates: Person[]
  // One agent or several: the copy of the two lines.
  single: boolean
  chosen: Person | undefined
  counts: TransferCounts
  indent?: boolean
  label?: string
  // How the chosen person shows in the closed field; the person's name when absent.
  chosenName?: string
  placeholder?: string
  overlay?: boolean
  onChoose: (person: Person) => void
}) {
  const inputId = useId()
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  // R1: the active option stays in view inside the list's own scroll, never scrolling the dialog.
  useEffect(() => {
    const list = listRef.current
    const option = list?.children[active] as HTMLElement | undefined
    if (!list || !option) return
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight
  }, [active, open])
  const term = text.trim().toLowerCase()
  const shown = [...candidates]
    .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, getLocale()))
    .filter((p) => !term || `${p.user.displayName} ${p.email ?? ''}`.toLowerCase().includes(term))

  const pick = (person: Person): void => {
    setOpen(false)
    setText('')
    onChoose(person)
  }
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) setOpen(true)
      else if (shown.length > 0) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length)
    } else if (e.key === 'Enter' && open) {
      e.preventDefault()
      const person = shown[active]
      if (person) pick(person)
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
  }
  const name = chosen?.user.displayName ?? ''
  return (
    <div className={`operator-picker${indent ? ' operator-picker--indent' : ''}${overlay ? ' operator-picker--overlay' : ''}`}>
      <label htmlFor={inputId} className="operator-picker__label">
        {label ?? t('admin.transferTo')}
      </label>
      <div className={open ? 'operator-picker__field operator-picker__field--open' : 'operator-picker__field'}>
        {chosen && !open && <Avatar label={name.slice(0, 1)} size="gestao" />}
        <input
          id={inputId}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
          className="operator-picker__input"
          placeholder={placeholder ?? t('admin.transferPlaceholder')}
          autoComplete="off"
          value={open ? text : (chosenName ?? name)}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {open && (
        <ul ref={listRef} id={listId} role="listbox" aria-label={t('admin.transferPeople')} className="operator-picker__options">
          {shown.map((p, i) => (
            <li
              key={p.user.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className="operator-picker__option"
              // Before the input's blur closes the list.
              onMouseDown={(e) => {
                e.preventDefault()
                pick(p)
              }}
            >
              <Avatar label={p.user.displayName.slice(0, 1)} size="gestao" />
              <span className="operator-picker__option-text">
                <span>{p.user.displayName}</span>
                {p.email && <span className="operator-picker__meta">{p.email}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {chosen && counts.status === 'ready' && (
        <>
          <p className="operator-picker__counts">
            {t(single ? 'admin.transferCountsOne' : 'admin.transferCountsMany', { n: counts.stays, name, m: counts.leaves })}
          </p>
          <p className="operator-picker__meta">{t(single ? 'admin.transferNoteOne' : 'admin.transferNoteMany', { name })}</p>
        </>
      )}
      {chosen && counts.status === 'failed' && (
        <p className="compose-dialog__error" role="alert">
          {t('newConversation.failed')}
        </p>
      )}
    </div>
  )
}
