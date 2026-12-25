import type { ReactNode } from 'react'
import type { Size } from './types'
import { TRAP_TABBABLE, trapFocusKeyDown } from '../focus-trap'
import { t, GLYPH } from '../i18n'
import { useDialogFocus } from './use-dialog-focus'

// Dialog (ADR-036) supplies the scrim, card and slots. The caller may choose an
// initial control. The card takes focus otherwise, recovers lost focus and returns
// it to the opener on close. The shared trap wraps Tab within the card. Escape
// follows Back when present, and the close button always calls onClose.
// The scrim is positioned within the chrome that mounts the dialog.

export function Dialog({
  ariaLabel,
  title,
  onBack,
  backLabel,
  onClose,
  closeLabel,
  closeDisabled,
  returnFocus,
  footer,
  size = 'cotidiano',
  className,
  role = 'dialog',
  busy,
  children,
}: {
  ariaLabel?: string
  // A node title (e.g. ChannelLabel) names the dialog through `ariaLabel`.
  title: ReactNode
  // Drill-in affordance (ADR-038).
  onBack?: () => void
  backLabel?: string
  onClose: () => void
  closeLabel?: string
  // Disables the close button. Escape follows the supplied handler.
  closeDisabled?: boolean
  returnFocus?: HTMLElement | null
  footer?: ReactNode
  size?: Size
  // Optional surface modifier appended to the root class (e.g. the manage-modal sizing, ADR-038).
  // Default undefined → zero change for existing consumers.
  className?: string
  // A confirmation that interrupts a destructive action is announced as an alert.
  role?: 'dialog' | 'alertdialog'
  busy?: boolean
  children: ReactNode
}) {
  const surfaceRef = useDialogFocus(returnFocus)
  return (
    <div className="ui-dialog__scrim" role="presentation" onMouseDown={(e) => {
      if (e.target === e.currentTarget) e.preventDefault()
    }}>
      <div
        ref={surfaceRef}
        className={`ui-dialog${className ? ' ' + className : ''}`}
        data-size={size}
        role={role}
        aria-modal="true"
        aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={(e) => {
          const card = e.currentTarget
          if (e.key === 'Tab' && document.activeElement === card) {
            const controls = [...card.querySelectorAll<HTMLElement>(TRAP_TABBABLE)].filter((el) => !el.closest('[inert]'))
            if (!controls.length || e.shiftKey) {
              e.preventDefault()
              controls[controls.length - 1]?.focus()
            }
            return
          }
          trapFocusKeyDown(e, card, onBack ?? onClose)
        }}
      >
        <header className="ui-dialog__header">
          {onBack && (
            <span className="ui-dialog__hit">
              <button
                type="button"
                className="ui-dialog__back"
                onClick={onBack}
                aria-label={backLabel ?? t('dialog.back')}
              >
                {GLYPH.back}
              </button>
            </span>
          )}
          <h3 className="ui-dialog__title">{title}</h3>
          {closeLabel && (
            <span className="ui-dialog__hit">
              <button
                type="button"
                className="ui-dialog__close"
                onClick={onClose}
                aria-label={closeLabel}
                disabled={closeDisabled}
              >
                {GLYPH.close}
              </button>
            </span>
          )}
        </header>
        {children}
        {footer && <div className="ui-dialog__footer">{footer}</div>}
      </div>
    </div>
  )
}
