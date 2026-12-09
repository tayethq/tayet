import { Megaphone } from '../icons'
import { t } from '../i18n'

export function PostingClosed({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={compact ? 'posting-closed posting-closed--compact' : 'posting-closed'}
      role="note"
      aria-label={t('composer.postingClosedLabel')}
    >
      <Megaphone size={16} />
      <span>{t('composer.postingClosed')}</span>
    </div>
  )
}
