import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AgentColor,
  AgentPatch,
  AgentPolicy,
  AgentsOnRemoval,
  AgentTransferCounts,
  Channel,
  MentionGroup,
  MentionGroupDraft,
  MentionGroupId,
  NewAgent,
  NewPerson,
  OrgAccess,
  OrgAgent,
  OrgProfile,
  OrgProfileDraft,
  Person,
  PersonInvite,
  UserId,
} from '@tayet/client'
import { LastAdminError, NotMemberError, OperatesAgentsError, OrgAccessDeniedError } from '@tayet/client'
import { Button, Dialog } from '../primitives'
import { InvitePersonDialog } from './InvitePersonDialog'
import { AgentDialog, type AgentDialogMode } from './AgentDialog'
import { AdminPeople, type AccessState, type OrgAgents, type PeoplePill, type RowAction } from './AdminPeople'
import { AgentAvatar, agentColorOf } from './AgentAvatar'
import { OperatorPicker, type TransferCounts } from './OperatorPicker'
import { AdminOverview } from './AdminOverview'
import { AdminAgents } from './AdminAgents'
import { AdminGroups } from './AdminGroups'
import { AdminOrganization } from './AdminOrganization'
import { BrandTile } from './BrandTile'
import type { Theme } from '../theme'
import { t, APP_NAME, GLYPH } from '../i18n'

// A Admin da organização (organization-admin.md §2.1; PLANO-ADMIN §0.2 A1, §0.3 D2–D3; fatia 1c): casca em
// tela cheia no lugar do workspace, só na tela larga, só para admin. A navegação traz só o que existe: "Visão
// geral", "Pessoas" (D2; §2.1 item 3, fatia 1) e "Agentes" (G6; §8.3 item 5, PLANO-ADMIN §8.16). A casca sempre abre na Visão geral, que consome a mesma
// leitura do papel (V3, V4; PLANO-ADMIN §8.8). Ao abrir, a casca relê o papel (R6, C2): um 403 nessa
// leitura ou em qualquer verbo de organização fecha a superfície — quem fecha é o Workspace, ao ver o
// orgAdmin do useChat cair. Os diálogos de convite, de agente e de remover pessoa são os do Account Access,
// movidos de AccountSettings sem redesenho.

// The page in the column, and the pill "Pessoas" opens on (V2). "Agentes" (G6, §8.3 item 5) comes after Pessoas, and
// "Informações básicas" last (N-ordem, PLANO-ADMIN §8.27).
type Page = { page: 'overview' } | { page: 'people'; pill: PeoplePill } | { page: 'agents' } | { page: 'groups' } | { page: 'organization' }

// N4 (PLANO-ADMIN §8.27, N4 revisto, N4 desenho, S1): the small "Tayet" at the foot of the navigation, one file per
// appearance, only the one of the applied theme.
const SIGNATURE: Record<Theme, string> = { light: '/brand/tayet-mark-light.svg', dark: '/brand/tayet-mark-dark.svg' }

type Confirm = { kind: 'promote' | 'demote' | 'demoteSelf'; person: Person }

const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name

// The confirm lists up to three agents, then "e mais {n}" (organization-admin.md §8.3 item 1).
const SHOWN_AGENTS = 3

// ADR-120 (Proposto): the transfer dialog from an agent's ⋯ (G3', G2).
type Transfer = { agent: Person; orphan: boolean }

const accessOf = (a: OrgAccess): AccessState => ({
  status: 'ready',
  admins: new Set(a.admins),
  withoutAccess: new Set(a.withoutAccess),
  adminCount: a.admins.length,
})

export function OrgAdmin({
  people,
  inviteChannels,
  displayName,
  onBack,
  onGetOrgAccess,
  onSetOrgAdmin,
  onInvitePerson,
  onRemovePerson,
  onGetOrgAgents,
  onPreviewAgentTransfer,
  onTransferAgent,
  onCreateAgent,
  onUpdateAgent,
  onReissueAgent,
  onRemoveAgent,
  agentPolicy = 'admins',
  onSetAgentPolicy,
  orgProfile,
  theme = 'light',
  onSaveOrgProfile,
  mentionGroups,
  onCreateMentionGroup,
  onUpdateMentionGroup,
  onSetMentionGroupActive,
}: {
  people: Person[]
  inviteChannels: Channel[]
  // The admin's own name: the operator of an agent they create.
  displayName?: string
  onBack: () => void
  onGetOrgAccess: () => Promise<OrgAccess>
  onSetOrgAdmin: (user: UserId, admin: boolean) => Promise<void>
  onInvitePerson: (person: NewPerson) => Promise<PersonInvite>
  onRemovePerson: (user: UserId, agents?: AgentsOnRemoval) => Promise<void>
  // ADR-120 (Proposto): the agents' read and the transfer. Absent → no transfer, no orphan mark, no agent choice.
  onGetOrgAgents?: () => Promise<OrgAgent[]>
  onPreviewAgentTransfer?: (agent: UserId, to: UserId) => Promise<AgentTransferCounts>
  onTransferAgent?: (agent: UserId, to: UserId) => Promise<AgentTransferCounts>
  // ADR-086 (Proposto): agent management. Absent → no agent actions.
  onCreateAgent?: (name: string, color: AgentColor, operator?: UserId) => Promise<NewAgent>
  onUpdateAgent?: (user: UserId, patch: AgentPatch) => Promise<void>
  onReissueAgent?: (user: UserId) => Promise<{ token: string }>
  onRemoveAgent?: (user: UserId) => Promise<void>
  // ADR-120 (Proposto) dec. 2 (B5): the policy as the ACL reports it, and its write.
  agentPolicy?: AgentPolicy
  onSetAgentPolicy?: (policy: AgentPolicy) => Promise<void>
  // ADR-118 (Proposto) dec. 7 (N1, T1): the organization's mark on top of the navigation, and its edit (F2). Absent
  // save → no "Informações básicas".
  orgProfile?: OrgProfile
  theme?: Theme
  onSaveOrgProfile?: (profile: OrgProfileDraft) => Promise<void>
  mentionGroups?: MentionGroup[]
  onCreateMentionGroup?: (draft: MentionGroupDraft) => Promise<void>
  onUpdateMentionGroup?: (id: MentionGroupId, draft: MentionGroupDraft) => Promise<void>
  onSetMentionGroupActive?: (id: MentionGroupId, active: boolean) => Promise<void>
}) {
  const groupsOn = mentionGroups && onCreateMentionGroup && onUpdateMentionGroup && onSetMentionGroupActive
  const [access, setAccess] = useState<AccessState>({ status: 'loading' })
  // V3: it always opens on the Visão geral (the shell mounts again on every opening).
  const [page, setPage] = useState<Page>({ page: 'overview' })
  const [view, setView] = useState<'people' | 'invite' | 'agent' | 'removePerson'>('people')
  const dialogOpener = useRef<HTMLButtonElement | null | undefined>(undefined)
  // ADR-086: what the AgentDialog opens on (create, or edit/remove of an agent of the list).
  const [agentMode, setAgentMode] = useState<AgentDialogMode>({ kind: 'create' })
  const [removing, setRemoving] = useState<Person | undefined>(undefined)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeFailed, setRemoveFailed] = useState(false)
  const [confirm, setConfirm] = useState<Confirm | undefined>(undefined)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [confirmFailed, setConfirmFailed] = useState(false)
  // A 409 (last admin, not a member) is not worth repeating: the action stops counting.
  const [confirmSettled, setConfirmSettled] = useState(false)

  const [orgAgents, setOrgAgents] = useState<OrgAgents>(undefined)
  // The agents' choice of the remove confirm (G1') and the transfer dialog (G3'), one picker each.
  // "Transferir para outra pessoa" picked (false: "Remover junto", the default).
  const [transferChosen, setTransferChosen] = useState(false)
  const [transfer, setTransfer] = useState<Transfer | undefined>(undefined)
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferFailed, setTransferFailed] = useState(false)
  const [pick, setPick] = useState<Person | undefined>(undefined)
  const [counts, setCounts] = useState<TransferCounts>({ status: 'idle' })
  const previewRun = useRef(0)

  // ADR-120 (Proposto): read on opening Pessoas or Agentes, after each action on agents and on every
  // people.changed. A failure drops the read: the orphan mark and "Transferir" are left out, never guessed.
  const readAgents = useCallback(async (): Promise<void> => {
    if (!onGetOrgAgents) return
    try {
      setOrgAgents(new Map((await onGetOrgAgents()).map((a) => [a.agent, a])))
    } catch {
      setOrgAgents(undefined)
    }
  }, [onGetOrgAgents])
  const onListPage = page.page === 'people' || page.page === 'agents'
  useEffect(() => {
    if (onListPage) void readAgents()
  }, [onListPage, page.page, people, readAgents])

  // The agents a person operates, as the list shows them (name, colour).
  const agentsOf = (person: Person): Person[] =>
    orgAgents === undefined
      ? []
      : people.filter((p) => p.user.kind === 'agent' && orgAgents.get(p.user.id)?.operator === person.user.id)

  // P4: the numbers are the sum of each agent's preview, asked in parallel; one failure hides them all. Picking
  // the person again repeats the read. A late answer of an earlier pick is dropped.
  const choose = (agents: UserId[], to: Person): void => {
    setPick(to)
    if (!onPreviewAgentTransfer) return
    const run = ++previewRun.current
    setCounts({ status: 'loading' })
    Promise.all(agents.map((a) => onPreviewAgentTransfer(a, to.user.id))).then(
      (all) => {
        if (run !== previewRun.current) return
        setCounts({ status: 'ready', stays: all.reduce((n, c) => n + c.stays, 0), leaves: all.reduce((n, c) => n + c.leaves, 0) })
      },
      () => {
        if (run === previewRun.current) setCounts({ status: 'failed' })
      },
    )
  }
  const resetPick = (): void => {
    previewRun.current += 1
    setPick(undefined)
    setCounts({ status: 'idle' })
  }
  // The known set (DS3): people of the organization, not pending, without the one leaving and the current operator.
  const candidatesWithout = (...out: Array<UserId | undefined>): Person[] =>
    people.filter((p) => p.user.kind === 'member' && !p.pending && !out.includes(p.user.id))

  // R6 (C2): the role read on opening. The refusal (OrgAccessDeniedError) closes the surface upstream; any other
  // failure leaves the list without the role, and the admin items out of the menus.
  const readAccess = useCallback(async (): Promise<boolean> => {
    try {
      setAccess(accessOf(await onGetOrgAccess()))
      return true
    } catch (e) {
      if (!(e instanceof OrgAccessDeniedError)) setAccess((was) => (was.status === 'ready' ? was : { status: 'failed' }))
      return false
    }
  }, [onGetOrgAccess])
  useEffect(() => {
    void readAccess()
  }, [readAccess])

  const addAgent = onCreateAgent
    ? (): void => {
        dialogOpener.current = undefined
        setAgentMode({ kind: 'create' })
        setView('agent')
      }
    : undefined

  const onAction = (person: Person, action: RowAction, opener: HTMLButtonElement | null): void => {
    dialogOpener.current = opener
    switch (action) {
      case 'makeAdmin':
      case 'dropAdmin':
        setConfirm({ kind: action === 'makeAdmin' ? 'promote' : person.self ? 'demoteSelf' : 'demote', person })
        setConfirmFailed(false)
        setConfirmSettled(false)
        return
      case 'editAgent':
        setAgentMode({ kind: 'edit', agent: person })
        setView('agent')
        return
      case 'transferAgent':
        resetPick()
        setTransfer({ agent: person, orphan: orgAgents?.get(person.user.id)?.orphan === true })
        setTransferFailed(false)
        return
      case 'removeAgent':
        // ADR-086: an agent leaves by the AgentDialog's remove (revokes the credential first).
        setAgentMode({ kind: 'remove', agent: person })
        setView('agent')
        return
      case 'remove':
      case 'cancelInvite':
        setRemoving(person)
        setRemoveFailed(false)
        setTransferChosen(false)
        resetPick()
        setView('removePerson')
        return
    }
  }

  // C5/C6, with the amendment to C5: after the 200 on someone else the role is read again, and the confirm closes
  // when that read is back; a failure of the verb or of the read keeps it open with the error and the action
  // still counts (the verb is idempotent). A 409 shows the error, reads the role again and stops the action.
  // A 403 is the R6 path, and so is the 200 on oneself, with no read: the surface closes.
  const runConfirm = async (): Promise<void> => {
    if (!confirm) return
    const { kind, person } = confirm
    setConfirmBusy(true)
    setConfirmFailed(false)
    try {
      await onSetOrgAdmin(person.user.id, kind === 'promote')
    } catch (e) {
      if (e instanceof OrgAccessDeniedError) return
      setConfirmFailed(true)
      if (e instanceof LastAdminError || e instanceof NotMemberError) {
        setConfirmSettled(true)
        await readAccess()
      }
      setConfirmBusy(false)
      return
    }
    if (kind === 'demoteSelf') return
    const read = await readAccess()
    setConfirmBusy(false)
    if (read) setConfirm(undefined)
    else setConfirmFailed(true)
  }

  const closeConfirm = (): void => {
    if (!confirmBusy) setConfirm(undefined)
  }

  let dialog: ReactNode = null
  if (confirm) {
    const name = confirm.person.user.displayName
    const copy =
      confirm.kind === 'promote'
        ? { title: t('admin.promoteTitle', { name }), body: t('admin.promoteBody', { first: firstName(name) }), action: t('admin.makeAdmin') }
        : confirm.kind === 'demote'
          ? { title: t('admin.demoteTitle', { name }), body: t('admin.demoteBody', { first: firstName(name) }), action: t('admin.dropAdmin') }
          : { title: t('admin.demoteSelfTitle'), body: t('admin.demoteSelfBody'), action: t('admin.dropAdmin') }
    const danger = confirm.kind === 'demoteSelf'
    dialog = (
      <Dialog
        returnFocus={dialogOpener.current}
        role="alertdialog"
        size="gestao"
        ariaLabel={copy.title}
        title={
          <span className="account-settings__confirm-title">
            <span
              className={danger ? 'account-settings__confirm-dot' : 'account-settings__confirm-dot agent-dialog__dot--primary'}
              aria-hidden="true"
            />
            {copy.title}
          </span>
        }
        onClose={closeConfirm}
        footer={
          <>
            <Button variant="secondary" autoFocus disabled={confirmBusy} onClick={closeConfirm}>
              {t('account.cancel')}
            </Button>
            <Button
              variant={danger ? 'danger-fill' : 'fill'}
              disabled={confirmBusy || confirmSettled}
              onClick={() => void runConfirm()}
            >
              {copy.action}
            </Button>
          </>
        }
      >
        <div className="account-settings__confirm-body people__confirm-body">
          <p>{copy.body}</p>
          {confirmFailed && (
            <p className="compose-dialog__error" role="alert">
              {t('newConversation.failed')}
            </p>
          )}
        </div>
      </Dialog>
    )
  } else if (transfer && onTransferAgent) {
    // G3', G2 (§8.3 item 2): the card of the agent and the picker. P6: a failure keeps it open with the error,
    // and the action can be repeated; on success it closes and the list follows (people.changed, the re-read).
    const { agent, orphan } = transfer
    const name = agent.user.displayName
    const color = agentColorOf(agent.user)
    const operator = orgAgents?.get(agent.user.id)?.operator
    const blocked = !pick || counts.status !== 'ready'
    const close = (): void => {
      if (!transferBusy) setTransfer(undefined)
    }
    const run = async (): Promise<void> => {
      if (!pick || blocked) return
      setTransferBusy(true)
      setTransferFailed(false)
      try {
        await onTransferAgent(agent.user.id, pick.user.id)
        setTransfer(undefined)
        void readAgents()
      } catch (e) {
        if (!(e instanceof OrgAccessDeniedError)) setTransferFailed(true)
      } finally {
        setTransferBusy(false)
      }
    }
    dialog = (
      <Dialog
        returnFocus={dialogOpener.current}
        role="alertdialog"
        size="gestao"
        ariaLabel={t('admin.transferTitle', { name })}
        title={
          <span className="account-settings__confirm-title">
            <span className="account-settings__confirm-dot agent-dialog__dot--primary" aria-hidden="true" />
            {t('admin.transferTitle', { name })}
          </span>
        }
        onClose={close}
        footer={
          <>
            <Button variant="secondary" autoFocus disabled={transferBusy} onClick={close}>
              {t('account.cancel')}
            </Button>
            <Button
              variant="fill"
              className="org-admin__commit"
              disabled={transferBusy}
              aria-disabled={blocked || undefined}
              onClick={() => void run()}
            >
              {t('admin.transfer')}
            </Button>
          </>
        }
      >
        <div className="account-settings__confirm-body people__confirm-body">
          <p>{t(orphan ? 'admin.transferOrphanBody' : 'admin.transferBody')}</p>
          <div className="org-admin__agents org-admin__agents--card">
            {color !== undefined && <AgentAvatar color={color} size="gestao" />}
            <span className="org-admin__agent-text">
              <span>{name}</span>
              {/* R2: "Sem operador" only for the orphan; an operator whose name does not resolve leaves the agent's name alone. */}
              {orphan ? (
                <span className="operator-picker__meta">{t('admin.orphan')}</span>
              ) : (
                agent.user.operatorName !== undefined && (
                  <span className="operator-picker__meta">{t('agent.operatedBy', { name: agent.user.operatorName })}</span>
                )
              )}
            </span>
          </div>
          <OperatorPicker
            candidates={candidatesWithout(operator)}
            single
            chosen={pick}
            counts={counts}
            onChoose={(to) => choose([agent.user.id], to)}
          />
          {transferFailed && (
            <p className="compose-dialog__error" role="alert">
              {t('newConversation.failed')}
            </p>
          )}
        </div>
      </Dialog>
    )
  } else if (view === 'agent' && onCreateAgent && onUpdateAgent && onReissueAgent && onRemoveAgent) {
    dialog = (
      <AgentDialog
        returnFocus={dialogOpener.current}
        mode={agentMode}
        operatorName={displayName}
        operators={agentMode.kind === 'create' ? candidatesWithout() : undefined}
        onCreate={onCreateAgent}
        onUpdate={onUpdateAgent}
        onReissue={onReissueAgent}
        onRemove={onRemoveAgent}
        onClose={() => setView('people')}
      />
    )
  } else if (view === 'invite') {
    dialog = <InvitePersonDialog channels={inviteChannels} onInvite={onInvitePerson} onClose={() => setView('people')} />
  } else if (view === 'removePerson' && removing) {
    // ── 'removePerson' ── confirm `alertdialog` (manifesto account-access.md §9.1, §9.2 g), na forma do
    // confirm de reset. Await-and-close: a lista se corrige no people.changed; falha fica aqui.
    const name = removing.user.displayName
    const title = removing.pending
      ? t('people.cancelInviteTitle', { name })
      : t('people.removeTitle', { name })
    const backToPeople = () => {
      if (!removeBusy) setView('people')
    }
    // G1' (§8.3 item 1): with agents, the question, the list, the radios and, for a transfer, the picker. P5: the
    // refusal because the person operates agents keeps it open with the error and reads the agents again.
    const agents = removing.pending ? [] : agentsOf(removing)
    const single = agents.length === 1
    const transferring = agents.length > 0 && transferChosen
    const blocked = transferring && (!pick || counts.status !== 'ready')
    const confirmRemoval = async () => {
      if (blocked) return
      setRemoveBusy(true)
      setRemoveFailed(false)
      const choice: AgentsOnRemoval | undefined =
        agents.length === 0 ? undefined : transferring && pick ? { kind: 'transfer', to: pick.user.id } : { kind: 'remove' }
      try {
        await (choice ? onRemovePerson(removing.user.id, choice) : onRemovePerson(removing.user.id))
        setView('people')
        void readAgents()
      } catch (e) {
        if (e instanceof OrgAccessDeniedError) return
        setRemoveFailed(true)
        if (e instanceof OperatesAgentsError) await readAgents()
      } finally {
        setRemoveBusy(false)
      }
    }
    const first = firstName(name)
    const agentsBlock = agents.length > 0 && (
      <div className="org-admin__agents-block">
        <p id="org-admin-agents-question" className="org-admin__question">
          {single ? t('admin.agentsQuestionOne', { first }) : t('admin.agentsQuestionMany', { n: agents.length, first })}
        </p>
        <ul className="org-admin__agents" aria-label={t('admin.agentsOf', { name })}>
          {agents.slice(0, SHOWN_AGENTS).map((a) => {
            const color = agentColorOf(a.user)
            return (
              <li key={a.user.id} className="org-admin__agent">
                {color !== undefined && <AgentAvatar color={color} size="gestao" />}
                <span>{a.user.displayName}</span>
              </li>
            )
          })}
          {agents.length > SHOWN_AGENTS && <li className="org-admin__more">{t('admin.andMore', { n: agents.length - SHOWN_AGENTS })}</li>}
        </ul>
        <div role="radiogroup" aria-labelledby="org-admin-agents-question" className="org-admin__radios">
          {[false, true].map((value) => (
            <label key={String(value)} className="org-admin__radio">
              <input
                type="radio"
                name="org-admin-agents"
                checked={transferChosen === value}
                onChange={() => {
                  setTransferChosen(value)
                  if (!value) resetPick()
                }}
              />
              <span className="org-admin__radio-text">
                <span>{t(value ? 'admin.transferAlong' : 'admin.removeAlong')}</span>
                <span className="operator-picker__meta">
                  {t(
                    value
                      ? single ? 'admin.transferAlongHintOne' : 'admin.transferAlongHintMany'
                      : single ? 'admin.removeAlongHintOne' : 'admin.removeAlongHintMany',
                  )}
                </span>
              </span>
            </label>
          ))}
        </div>
        {transferring && (
          <OperatorPicker
            candidates={candidatesWithout(removing.user.id)}
            single={single}
            chosen={pick}
            counts={counts}
            indent
            onChoose={(to) =>
              choose(
                agents.map((a) => a.user.id),
                to,
              )
            }
          />
        )}
      </div>
    )
    dialog = (
      <Dialog
        returnFocus={dialogOpener.current}
        role="alertdialog"
        size="gestao"
        ariaLabel={title}
        title={
          <span className="account-settings__confirm-title">
            <span className="account-settings__confirm-dot" aria-hidden="true" />
            {title}
          </span>
        }
        onClose={backToPeople}
        footer={
          <>
            <Button variant="secondary" autoFocus disabled={removeBusy} onClick={backToPeople}>
              {t('account.cancel')}
            </Button>
            <Button
              variant="danger-fill"
              className="org-admin__commit"
              disabled={removeBusy}
              aria-disabled={blocked || undefined}
              onClick={() => void confirmRemoval()}
            >
              {removing.pending ? t('people.cancelInvite') : transferring ? t('admin.removeAndTransfer') : t('people.remove')}
            </Button>
          </>
        }
      >
        <div className="account-settings__confirm-body people__confirm-body">
          <p>
            {removing.pending ? t('people.cancelInviteBody', { name }) : t('people.removeBody', { name })}
          </p>
          {agentsBlock}
          {removeFailed && (
            <p className="compose-dialog__error" role="alert">
              {t('newConversation.failed')}
            </p>
          )}
        </div>
      </Dialog>
    )
  }

  return (
    <div className="org-admin">
      <header className="org-admin__top">
        <button type="button" className="org-admin__back" onClick={onBack}>
          <span className="org-admin__back-arrow" aria-hidden="true">
            {GLYPH.arrowBack}
          </span>
          {t('admin.back')}
        </button>
      </header>
      <div className="org-admin__body">
        <nav className="org-admin__nav" aria-label={t('admin.nav')}>
          {/* T1: the organization's mark, the sidebar's block (workspace.md §38 item 2), read only. */}
          <div className="org-admin__brand">
            <BrandTile profile={orgProfile} />
            <span className="org-admin__brand-name">{orgProfile?.name ?? APP_NAME}</span>
          </div>
          <h1 className="org-admin__nav-title">{t('admin.title')}</h1>
          <button
            type="button"
            className="org-admin__nav-item"
            aria-current={page.page === 'overview' ? 'page' : undefined}
            onClick={() => {
              if (page.page !== 'overview') setPage({ page: 'overview' })
            }}
          >
            {t('admin.overview')}
          </button>
          <button
            type="button"
            className="org-admin__nav-item"
            aria-current={page.page === 'people' ? 'page' : undefined}
            onClick={() => {
              if (page.page !== 'people') setPage({ page: 'people', pill: 'all' })
            }}
          >
            {t('people.title')}
          </button>
          <button
            type="button"
            className="org-admin__nav-item"
            aria-current={page.page === 'agents' ? 'page' : undefined}
            onClick={() => {
              if (page.page !== 'agents') setPage({ page: 'agents' })
            }}
          >
            {t('admin.agents')}
          </button>
          {groupsOn && (
            <button
              type="button"
              className="org-admin__nav-item"
              aria-current={page.page === 'groups' ? 'page' : undefined}
              onClick={() => {
                if (page.page !== 'groups') setPage({ page: 'groups' })
              }}
            >
              {t('admin.groups')}
            </button>
          )}
          {onSaveOrgProfile && (
            <button
              type="button"
              className="org-admin__nav-item"
              aria-current={page.page === 'organization' ? 'page' : undefined}
              onClick={() => {
                if (page.page !== 'organization') setPage({ page: 'organization' })
              }}
            >
              {t('admin.basicInfo')}
            </button>
          )}
          <div className="org-admin__signature">
            <img className="org-admin__signature-mark" src={SIGNATURE[theme]} alt={APP_NAME} />
          </div>
        </nav>
        <main className="org-admin__main">
          <div className="org-admin__column">
            {page.page === 'organization' ? (
              onSaveOrgProfile && <AdminOrganization profile={orgProfile ?? { name: null, logoUrl: null }} onSave={onSaveOrgProfile} />
            ) : page.page === 'overview' ? (
              <AdminOverview people={people} access={access} onOpenPeople={(pill) => setPage({ page: 'people', pill })} />
            ) : page.page === 'groups' ? (
              groupsOn && (
                <AdminGroups
                  groups={mentionGroups}
                  people={people}
                  onCreate={onCreateMentionGroup}
                  onUpdate={onUpdateMentionGroup}
                  onSetActive={onSetMentionGroupActive}
                />
              )
            ) : page.page === 'agents' ? (
              <AdminAgents
                people={people}
                access={access}
                agents={orgAgents}
                policy={agentPolicy}
                onSetPolicy={onSetAgentPolicy}
                onAddAgent={addAgent}
                onAction={onAction}
              />
            ) : (
              <AdminPeople
                people={people}
                access={access}
                agents={orgAgents}
                initialPill={page.pill}
                onInvite={() => setView('invite')}
                onAddAgent={addAgent}
                onAction={onAction}
              />
            )}
          </div>
        </main>
      </div>
      {dialog}
    </div>
  )
}
