import { t } from '../i18n'
import { BottomSheet, Button, Dialog } from '../primitives'
import { ConfirmBody, ConfirmFooter, ConfirmTitle } from './ManageShell'

export function SectionDeleteConfirm({ name, count, narrow, returnFocus, onClose, onConfirm }: {
  name: string
  count: number
  narrow: boolean
  returnFocus: HTMLElement
  onClose: () => void
  onConfirm: () => void
}) {
  const title = t('list.deleteSectionTitle', { name })
  const body = count === 0 ? t('list.deleteSectionEmpty') : t('list.deleteSectionBody', { n: count })
  const action = t('list.deleteSection')
  const heading = <ConfirmTitle tone="danger">{title}</ConfirmTitle>
  if (narrow) {
    return (
      <BottomSheet role="alertdialog" ariaLabel={title} onClose={onClose} returnFocus={returnFocus}>
        <div className="section-delete">
          <h3 className="section-delete__title">{heading}</h3>
          <ConfirmBody body={body} failed={false} />
          <div className="section-delete__actions">
            <Button variant="secondary" onClick={onClose}>{t('channel.cancel')}</Button>
            <Button variant="danger-fill" onClick={onConfirm}>{action}</Button>
          </div>
        </div>
      </BottomSheet>
    )
  }
  return (
    <Dialog
      size="gestao"
      role="alertdialog"
      ariaLabel={title}
      title={heading}
      returnFocus={returnFocus}
      onClose={onClose}
      footer={<ConfirmFooter tone="danger" action={action} pending={false} onCancel={onClose} onConfirm={onConfirm} />}
    >
      <ConfirmBody body={body} failed={false} />
    </Dialog>
  )
}
