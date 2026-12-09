import { useEffect, useMemo, useRef, useState } from 'react'
import type { MentionGroup, MentionGroupDraft, MentionGroupId, Person } from '@tayet/client'
import { OrgAccessDeniedError } from '@tayet/client'
import { Button, Dialog } from '../primitives'
import { getLocale, t } from '../i18n'
import { Users } from '../icons'
import { RowActions, type MenuItem } from './AdminPeople'
import { AdminGroupDialog, type AdminGroupDialogMode } from './AdminGroupDialog'

type GroupAction = 'edit' | 'deactivate' | 'reactivate'
type Overlay = AdminGroupDialogMode | { kind: 'deactivate'; group: MentionGroup }

export function AdminGroups({
  groups,
  people,
  onCreate,
  onUpdate,
  onSetActive,
}: {
  groups: MentionGroup[]
  people: Person[]
  onCreate: (draft: MentionGroupDraft) => Promise<void>
  onUpdate: (id: MentionGroupId, draft: MentionGroupDraft) => Promise<void>
  onSetActive: (id: MentionGroupId, active: boolean) => Promise<void>
}) {
  const [openId, setOpenId] = useState<MentionGroupId>()
  const [overlay, setOverlay] = useState<Overlay>()
  const [reactivateFailed, setReactivateFailed] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const createRef = useRef<HTMLButtonElement>(null)
  const rowRefs = useRef(new Map<MentionGroupId, HTMLDivElement>())
  const returnFocus = useRef<MentionGroupId | null | undefined>(undefined)

  useEffect(() => titleRef.current?.focus(), [])
  useEffect(() => {
    const opener = returnFocus.current
    if (overlay || opener === undefined) return
    returnFocus.current = undefined
    const target = opener === null ? createRef.current : rowRefs.current.get(opener)?.querySelector<HTMLButtonElement>('.admin-people__more')
    const fallback = target ?? titleRef.current
    fallback?.focus()
  }, [overlay])

  const locale = getLocale()
  const rows = useMemo(
    () =>
      [...groups].sort(
        (a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, locale) ||
          (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0),
      ),
    [groups, locale],
  )
  const activeMenu: MenuItem<GroupAction>[] = [
    { action: 'edit', label: t('admin.groupEdit') },
    'separator',
    { action: 'deactivate', label: t('admin.groupDeactivate'), danger: true },
  ]
  const inactiveMenu: MenuItem<GroupAction>[] = [{ action: 'reactivate', label: t('admin.groupReactivate') }]

  const close = () => setOverlay(undefined)
  const reactivate = async (id: MentionGroupId): Promise<void> => {
    try {
      await onSetActive(id, true)
      setReactivateFailed(false)
    } catch (error) {
      if (!(error instanceof OrgAccessDeniedError)) setReactivateFailed(true)
    }
  }

  const pickAction = (group: MentionGroup, action: GroupAction) => {
    if (action === 'reactivate') {
      void reactivate(group.id)
    } else {
      returnFocus.current = group.id
      setOverlay({ kind: action, group })
    }
  }

  return (
    <section className="admin-people" aria-labelledby="admin-groups-title">
      <div className="admin-people__head">
        <div className="admin-people__head-text">
          <h2 id="admin-groups-title" ref={titleRef} tabIndex={-1} className="admin-people__title">
            {t('admin.groups')}
          </h2>
          <p className="admin-people__subtitle">{t('admin.groupsSubtitle')}</p>
        </div>
        <Button ref={createRef} variant="fill" className="admin-people__head-action" onClick={() => {
          returnFocus.current = null
          setOverlay({ kind: 'create' })
        }}>
          {t('admin.groupCreate')}
        </Button>
      </div>

      {rows.length === 0 ? (
        <div className="admin-agents__empty">
          <p className="admin-agents__empty-title">{t('admin.groupsEmpty')}</p>
          <p className="admin-agents__empty-body">{t('admin.groupsEmptyBody')}</p>
        </div>
      ) : (
        <div role="table" aria-label={t('admin.groups')} className="admin-people__table">
          <div role="row" className="admin-people__grid admin-groups__grid admin-people__header">
            <span role="columnheader">{t('admin.colGroup')}</span>
            <span role="columnheader">{t('admin.colDescription')}</span>
            <span role="columnheader">{t('admin.colMembers')}</span>
            <span role="columnheader"><span className="admin-people__hidden">{t('admin.colActions')}</span></span>
          </div>
          <div role="rowgroup">
            {rows.map((group) => (
              <div
                key={group.id}
                ref={(row) => {
                  if (row) rowRefs.current.set(group.id, row)
                  else rowRefs.current.delete(group.id)
                }}
                role="row"
                className="admin-people__grid admin-groups__grid admin-people__row"
              >
                <div role="cell" className="admin-people__who">
                  <span className="admin-groups__tile" aria-hidden="true"><Users size={15} /></span>
                  <span className="admin-people__who-text">
                    <span className={group.active ? 'admin-people__name' : 'admin-people__name admin-groups__name--off'}>
                      {group.name}
                    </span>
                    <span className="admin-groups__handle">@{group.handle}</span>
                  </span>
                </div>
                <div role="cell" className="admin-groups__desc">{group.description ?? t('admin.groupNoDescription')}</div>
                <div role="cell" className="admin-groups__members">
                  {group.active ? t('admin.groupMembers', { n: group.members.length }) : (
                    <span className="admin-groups__off">{t('admin.groupInactive')}</span>
                  )}
                </div>
                <RowActions
                  label={t('admin.groupActionsFor', { handle: group.handle })}
                  items={group.active ? activeMenu : inactiveMenu}
                  open={openId === group.id}
                  onOpen={() => setOpenId(group.id)}
                  onDismiss={() => setOpenId(undefined)}
                  onPick={(action) => pickAction(group, action)}
                />
              </div>
            ))}
          </div>
        </div>
      )}
      {reactivateFailed && <p className="compose-dialog__error admin-agents__error" role="alert">{t('admin.groupActionFailed')}</p>}
      {overlay?.kind === 'deactivate' ? (
        <DeactivateGroup group={overlay.group} onDeactivate={() => onSetActive(overlay.group.id, false)} onClose={close} />
      ) : overlay && (
        <AdminGroupDialog
          mode={overlay}
          groups={groups}
          people={people}
          onSave={overlay.kind === 'create' ? onCreate : (draft) => onUpdate(overlay.group.id, draft)}
          onClose={close}
        />
      )}
    </section>
  )
}

function DeactivateGroup({ group, onDeactivate, onClose }: {
  group: MentionGroup
  onDeactivate: () => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const title = t('admin.groupDeactivateTitle', { handle: group.handle })
  const deactivate = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      await onDeactivate()
      onClose()
    } catch (error) {
      if (!(error instanceof OrgAccessDeniedError)) setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      role="alertdialog"
      size="gestao"
      ariaLabel={title}
      title={
        <span className="account-settings__confirm-title">
          <span className="account-settings__confirm-dot" aria-hidden="true" />
          {title}
        </span>
      }
      onClose={() => { if (!busy) onClose() }}
      footer={
        <>
          <Button variant="secondary" autoFocus disabled={busy} onClick={onClose}>{t('account.cancel')}</Button>
          <Button variant="danger-fill" disabled={busy} onClick={() => void deactivate()}>{t('admin.groupDeactivate')}</Button>
        </>
      }
    >
      <div className="account-settings__confirm-body people__confirm-body">
        <p>{t('admin.groupDeactivateBody', { handle: group.handle })}</p>
        {failed && <p className="compose-dialog__error" role="alert">{t('admin.groupActionFailed')}</p>}
      </div>
    </Dialog>
  )
}
