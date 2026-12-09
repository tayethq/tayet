import { useId, useRef, useState } from 'react'
import type { InputHTMLAttributes } from 'react'
import type { MentionGroup, MentionGroupDraft, Person, UserId } from '@tayet/client'
import { MentionGroupDraftError, MentionGroupHandleTakenError, OrgAccessDeniedError } from '@tayet/client'
import { Avatar, Button, Dialog, Field } from '../primitives'
import { getLocale, t } from '../i18n'
import { OperatorPicker } from './OperatorPicker'

export type AdminGroupDialogMode = { kind: 'create' } | { kind: 'edit'; group: MentionGroup }

export function handleFromName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '')
}

export function filterHandle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30)
}

function GroupField({ label, error, hint, handle, ...input }: {
  label: string
  error?: string
  hint?: string
  handle?: boolean
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId()
  return (
    <Field htmlFor={id} label={label} error={error} hint={hint}>
      {({ describedBy, invalid }) => (
        <div className="admin-groups__input">
          {handle && <span className="admin-groups__at" aria-hidden="true">@</span>}
          <input id={id} className="admin-groups__control" aria-describedby={describedBy} aria-invalid={invalid} {...input} />
        </div>
      )}
    </Field>
  )
}

export function AdminGroupDialog({ mode, groups, people, onSave, onClose }: {
  mode: AdminGroupDialogMode
  groups: MentionGroup[]
  people: Person[]
  onSave: (draft: MentionGroupDraft) => Promise<void>
  onClose: () => void
}) {
  const group = mode.kind === 'edit' ? mode.group : undefined
  const eligible = people.filter((person) => person.user.kind === 'member' && !person.pending)
  const [name, setName] = useState(group?.name ?? '')
  const [handle, setHandle] = useState(group?.handle ?? '')
  const [handleTouched, setHandleTouched] = useState(group !== undefined)
  const [description, setDescription] = useState(group?.description ?? '')
  const [chosen, setChosen] = useState<UserId[]>(() =>
    eligible
      .filter((person) => group?.members.includes(person.user.id))
      .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, getLocale()))
      .map((person) => person.user.id),
  )
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [serverTaken, setServerTaken] = useState<string>()
  const [serverField, setServerField] = useState<{ field: 'name' | 'description'; value: string }>()
  const memberField = useRef<HTMLDivElement>(null)
  const removeRefs = useRef(new Map<UserId, HTMLButtonElement>())

  const known = new Map(eligible.map((person) => [person.user.id, person]))
  const shown = chosen.flatMap((id) => {
    const person = known.get(id)
    return person ? [person] : []
  })
  const trimmedName = name.trim()
  const nameTooLong = [...trimmedName].length > 40
  const invalidHandle = !/^[a-z0-9-]{2,30}$/.test(handle)
  const trimmedDescription = description.trim()
  const descriptionTooLong = [...trimmedDescription].length > 120
  const handleTaken = handle === serverTaken || groups.some((other) => other.handle === handle && other.id !== group?.id)
  const blocked = !trimmedName || nameTooLong || invalidHandle || descriptionTooLong || shown.length === 0 || handleTaken
  const nameError = nameTooLong || (serverField?.field === 'name' && serverField.value === name)
  const descriptionError = descriptionTooLong || (serverField?.field === 'description' && serverField.value === description)

  const changeHandle = (next: string) => {
    if (next !== handle) setServerTaken(undefined)
    setHandle(next)
  }

  const remove = (id: UserId, index: number) => {
    const neighbor = shown[index + 1] ?? shown[index - 1]
    const target = neighbor ? removeRefs.current.get(neighbor.user.id) : memberField.current?.querySelector('input')
    target?.focus()
    setChosen((current) => current.filter((member) => member !== id))
  }

  const save = async () => {
    if (blocked || saving) return
    setSaving(true)
    setSaveFailed(false)
    setServerField(undefined)
    try {
      await onSave({ name, handle, description: trimmedDescription === '' ? null : description, members: shown.map((p) => p.user.id) })
      onClose()
    } catch (error) {
      if (error instanceof MentionGroupHandleTakenError) setServerTaken(handle)
      else if (error instanceof MentionGroupDraftError && (error.field === 'name' || error.field === 'description')) {
        setServerField({ field: error.field, value: error.field === 'name' ? name : description })
      } else if (!(error instanceof OrgAccessDeniedError)) {
        setSaveFailed(true)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      size="gestao"
      className="admin-groups__dialog"
      focus="field"
      busy={saving}
      title={group ? t('admin.groupEditTitle', { handle: group.handle }) : t('admin.groupCreate')}
      onClose={() => { if (!saving) onClose() }}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>{t('account.cancel')}</Button>
          <Button
            variant="fill"
            className="org-admin__commit"
            aria-disabled={blocked || undefined}
            aria-busy={saving || undefined}
            disabled={saving}
            onClick={() => void save()}
          >
            {t(saving ? 'admin.saving' : group ? 'admin.save' : 'admin.groupCreate')}
          </Button>
        </>
      }
    >
      <div className="admin-groups__body">
        <GroupField
          autoFocus
          label={t('admin.groupName')}
          value={name}
          error={nameError ? t('admin.groupNameTooLong') : undefined}
          onChange={(event) => {
            const next = event.target.value
            setName(next)
            if (serverField?.field === 'name') setServerField(undefined)
            if (!handleTouched) changeHandle(handleFromName(next))
          }}
        />
        <GroupField
          handle
          label={t('admin.groupHandle')}
          value={handle}
          hint={t('admin.groupHandleHint')}
          error={handleTaken ? t('admin.groupHandleTaken') : undefined}
          onChange={(event) => {
            setHandleTouched(true)
            changeHandle(filterHandle(event.target.value))
          }}
        />
        <GroupField
          label={t('admin.groupDescription')}
          value={description}
          placeholder={t('admin.groupDescriptionPlaceholder')}
          error={descriptionError ? t('admin.groupDescriptionTooLong') : undefined}
          onChange={(event) => {
            setDescription(event.target.value)
            if (serverField?.field === 'description') setServerField(undefined)
          }}
        />
        <div className="admin-groups__member-field" ref={memberField}>
          <OperatorPicker
            label={t('admin.groupMembersLabel')}
            placeholder={t('admin.groupPeoplePlaceholder')}
            overlay
            single
            chosen={undefined}
            counts={{ status: 'idle' }}
            candidates={eligible.filter((person) => !chosen.includes(person.user.id))}
            onChoose={(person) => setChosen((current) => [...current, person.user.id])}
          />
          {shown.length > 0 && (
            <ul className="admin-groups__chosen" aria-label={t('admin.groupChosen', { n: shown.length })}>
              {shown.map(({ user }, index) => (
                <li key={user.id}>
                  <Avatar size="gestao" label={user.displayName.slice(0, 1)} />
                  <span className="admin-groups__chosen-name">{user.displayName}</span>
                  <button
                    type="button"
                    ref={(button) => {
                      if (button) removeRefs.current.set(user.id, button)
                      else removeRefs.current.delete(user.id)
                    }}
                    className="admin-groups__remove"
                    aria-label={t('admin.groupRemoveMemberLabel', { name: user.displayName })}
                    onClick={() => remove(user.id, index)}
                  >
                    {t('admin.groupRemoveMember')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {saveFailed && <p className="admin-groups__error admin-groups__error--save" role="alert">{t('admin.groupSaveFailed')}</p>}
      </div>
    </Dialog>
  )
}
