import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentPolicy, Person, UserId } from '@tayet/client'
import { Button } from '../primitives'
import { getLocale, t } from '../i18n'
import { AgentAvatar, agentColorOf } from './AgentAvatar'
import { menuOf, RowActions, type AccessState, type OrgAgents, type RowAction } from './AdminPeople'

// "Agentes" da Admin (organization-admin.md §8.3 items 5 and 6; ADR-120 Proposto, G5 revisto, G6; PLANO-ADMIN
// §8.16). Presentational: the agents are the list's (#all), the operator and the conversations come from the
// shell's read of the organization service, and the policy from the ACL. B7: without that read, the agents show
// without "em {n} conversas" and without the orphan mark. N7: an operator whose name does not resolve leaves the
// cell empty. The switch is local markup (DS8, below the tier's bar of ADR-036). P1: names only; ids are keys.

export function AdminAgents({
  people,
  access,
  agents,
  policy,
  onSetPolicy,
  onAddAgent,
  onAction,
}: {
  people: Person[]
  access: AccessState
  agents: OrgAgents
  policy: AgentPolicy
  onSetPolicy?: (policy: AgentPolicy) => Promise<void>
  onAddAgent?: () => void
  onAction: (person: Person, action: RowAction, opener: HTMLButtonElement | null) => void
}) {
  const [openId, setOpenId] = useState<UserId | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => titleRef.current?.focus(), [])

  const rows = useMemo(
    () =>
      people
        .filter((p) => p.user.kind === 'agent')
        .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, getLocale())),
    [people],
  )
  const self = people.find((p) => p.self)?.user.id
  const nameOf = (id: UserId): string | undefined => people.find((p) => p.user.id === id)?.user.displayName.trim() || undefined

  // B5: the switch moves on the 200 (the ACL reports the value written); while the request runs it is busy and a
  // click does nothing; a failure leaves it where it was, with the error under the card, and the next click repeats.
  const on = policy === 'members'
  const toggle = async (): Promise<void> => {
    if (busy || !onSetPolicy) return
    setBusy(true)
    setFailed(false)
    try {
      await onSetPolicy(on ? 'admins' : 'members')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="admin-people" aria-labelledby="admin-agents-title">
      <div className="admin-people__head">
        <div className="admin-people__head-text">
          <h2 id="admin-agents-title" ref={titleRef} tabIndex={-1} className="admin-people__title">
            {t('admin.agents')}
          </h2>
          <p className="admin-people__subtitle">{t('admin.agentsSubtitle')}</p>
        </div>
        {onAddAgent && (
          <Button variant="fill" className="admin-people__head-action" onClick={onAddAgent}>
            {t('agent.add')}
          </Button>
        )}
      </div>

      <div>
        <div className="admin-agents__setting">
          <div className="admin-agents__setting-copy">
            <span id="admin-agents-policy" className="admin-agents__setting-label">
              {t('admin.policyLabel')}
            </span>
            <span id="admin-agents-policy-text" className="admin-agents__setting-body">
              {t(on ? 'admin.policyOn' : 'admin.policyOff')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="admin-agents__switch"
            aria-checked={on}
            aria-busy={busy || undefined}
            aria-labelledby="admin-agents-policy"
            aria-describedby="admin-agents-policy-text"
            onClick={() => void toggle()}
          />
        </div>
        {failed && (
          <p className="compose-dialog__error admin-agents__error" role="alert">
            {t('admin.policyFailed')}
          </p>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="admin-agents__empty">
          <p className="admin-agents__empty-title">{t('admin.agentsEmpty')}</p>
          <p className="admin-agents__empty-body">{t(on ? 'admin.agentsEmptyOn' : 'admin.agentsEmptyOff')}</p>
        </div>
      ) : (
        <div role="table" aria-label={t('admin.agents')} className="admin-people__table">
          <div role="row" className="admin-people__grid admin-agents__grid admin-people__header">
            <span role="columnheader">{t('admin.colAgent')}</span>
            <span role="columnheader">{t('admin.colOperator')}</span>
            <span role="columnheader">{t('admin.colConversations')}</span>
            <span role="columnheader">
              <span className="admin-people__hidden">{t('admin.colActions')}</span>
            </span>
          </div>
          <div role="rowgroup">
            {rows.map((person) => {
              const { user } = person
              const read = agents?.get(user.id)
              const color = agentColorOf(user)
              const operator = read?.operator
              const operatorName = read ? (operator !== undefined ? nameOf(operator) : undefined) : user.operatorName
              const label = t('admin.actionsFor', { name: user.displayName })
              return (
                <div key={user.id} role="row" className="admin-people__grid admin-agents__grid admin-people__row">
                  <div role="cell" className="admin-people__who">
                    {color !== undefined && <AgentAvatar color={color} />}
                    <span className="admin-people__name">{user.displayName}</span>
                  </div>
                  <div role="cell" className="admin-agents__cell">
                    {read?.orphan ? (
                      <span className="admin-people__flag">{t('admin.orphan')}</span>
                    ) : (
                      operatorName !== undefined &&
                      (operator !== undefined && operator === self ? t('admin.self', { name: operatorName }) : operatorName)
                    )}
                  </div>
                  <div role="cell" className="admin-agents__cell">
                    {read && t('admin.inConversations', { n: read.conversations })}
                  </div>
                  <RowActions
                    label={label}
                    items={menuOf({ person, kind: 'agent', admin: false, withoutAccess: false }, access, agents)}
                    open={openId === user.id}
                    onOpen={() => setOpenId(user.id)}
                    onDismiss={() => setOpenId(undefined)}
                    onPick={(action, opener) => onAction(person, action, opener)}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
