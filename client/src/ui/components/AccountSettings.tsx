import { useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import type { ReactNode, Ref } from 'react'
import type { AgentColor, AgentPolicy, DeviceId, MyProfile, NewAgent, Person, Presence, Timestamp, User, UserId } from '@tayet/client'
import { Avatar, Button, Dialog, Segmented, Sweep } from '../primitives'
import { DataExportDialog } from './DataExportDialog'
import type { DataExportVerb } from '../useDataExport'
import { ProfileEditor } from './ProfileEditor'
import { AccountScreen, AccountSurface } from './AccountScreen'
import { InstallSheet } from './InstallSheet'
import { OpenOnPhoneDialog } from './OpenOnPhoneDialog'
import { ResetSheet } from './ResetSheet'
import { AgentAvatar, agentColorOf } from './AgentAvatar'
import { AgentDialog } from './AgentDialog'
import { OwnAgentScreen, type OwnAgentSheet } from './OwnAgentScreen'
import type { OwnAgentLine, OwnAgentsRow } from '../useOwnAgents'
import { useCanInstall } from '../install'
import { useCoarsePointer } from '../narrow'
import { useStackBack, useStackDialog } from '../stack'
import type { ResetStatus } from './ResetAccessBanner'
import { relativeTimeOf } from './Timeline'
import { type Theme } from '../theme'
import type { LanguageChoice, LanguageState } from '../useLanguage'
import type { DeviceNotificationsRow, DeviceNotificationsStatus } from '../useDeviceNotifications'
import { Chevron } from '../icons'
import { t, GLYPH, getLocale } from '../i18n'

// Superfície de conta (ADR-019 §3.4) + lista PROATIVA de acessos conhecidos (ADR-018) + ação de
// logout deste navegador (ADR-031 D7 / ADR-034), agora montada como Dialog aberto pela engrenagem do
// footer da sidebar (ADR-038: tudo é Dialog exceto a thread). Vocabulário de produto apenas —
// "acesso", nunca dispositivo/sessão/crypto/"seguro"-como-estado (P1 / ADR-015; o render-scan em
// test/ui/account-render-scan é fail-closed). Puramente apresentacional: props de domínio limpas
// entram, app vivo e render-scan a dirigem identicamente. O id opaco é SÓ key de React, nunca
// renderizado (provado pelo render-scan).
//
// A lista de acessos e o reset vivem numa sub-tela drill-in alcançada pela entry-row; view-swap no
// mesmo Dialog — addendum F4 ao ADR-038. O reset voluntário é uma caixa descritiva que abre uma
// view `confirm` (espelha o idioma do ChannelManagementPanel: Dialog sem ×, Esc cancela, footer
// Cancel + danger-fill) carregando o caveat de histórico F3 — só o danger chama onReset (A4).
export interface KnownAccess {
  id: DeviceId
  // Do display name MAS do acesso (Device.friendlyName); ausente/em branco → copy genérica.
  friendlyName?: string
  // É ESTE navegador? Booleano derivado na ACL (Device.current, espelha `mine`) — o device_id cru
  // nunca cruza. Marca o acesso atual com o badge "Este navegador" + accent-wash. §8.A3 / P1.
  current: boolean
  // Device.lastSeen: alimenta o meta "Ativo {quando}"; ausente → a linha fica só com o nome.
  lastSeen?: Timestamp
}

// Monograma da linha de acesso: iniciais das duas primeiras palavras; uma palavra → 2 letras.
function accessMonogram(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? []
  const letters =
    words.length > 1
      ? words.slice(0, 2).map((w) => Array.from(w)[0])
      : Array.from(words[0] ?? '').slice(0, 2)
  return letters.join('').toUpperCase()
}

// Meta sob o nome: atual = "Este navegador · agora"; demais = "Ativo {quando}"; sem lastSeen, nada.
function accessMeta(access: KnownAccess): string | undefined {
  if (access.current) return `${t('account.thisBrowser')} ${GLYPH.dot} ${t('account.now')}`
  if (access.lastSeen === undefined) return undefined
  return t('account.activeSince', { when: relativeTimeOf(access.lastSeen) })
}

const RESET_STATUS_COPY = {
  pending: 'account.resetPending',
  done: 'account.resetDone',
  notDone: 'account.resetNotDone',
} as const

const themeOptions = (): ReadonlyArray<{ value: Theme; label: string }> => [
  { value: 'light', label: t('account.themeLight') },
  { value: 'dark', label: t('account.themeDark') },
]

const languageOptions = (): ReadonlyArray<{ value: LanguageChoice; label: string }> => [
  { value: 'auto', label: t('account.languageAuto') },
  { value: 'pt-BR', label: t('account.languagePt') },
  { value: 'en', label: t('account.languageEn') },
]

// Under the language row: the failure, else where the choice holds. On Automatic it names the
// language the page is in, which is the one Automatic gave this device.
function languageSubtitle(language: LanguageState): string {
  if (language.status === 'failed') return t('account.languageFailed')
  if (language.choice !== 'auto') return t('account.languageEverywhere')
  const applied = getLocale() === 'en' ? t('account.languageEn') : t('account.languagePt')
  return t('account.languageDevice', { language: applied })
}

type View =
  | 'main'
  | 'access'
  | 'confirm'
  | 'profile'
  | 'export'
  | 'phone'
  | 'install'
  | 'agents'
  | 'credential'
  | 'create'
  | 'edit'
  | 'agent'
  | 'agentSheet'

// What is under each view: one step back (PLANO-MOBILE M7 H1). On the narrow window "Sua conta" and each step
// above it are one entry of the stack each.
const UNDER: Record<Exclude<View, 'main'>, View> = {
  access: 'main',
  confirm: 'access',
  profile: 'main',
  export: 'main',
  phone: 'main',
  install: 'main',
  agents: 'main',
  credential: 'agents',
  create: 'agents',
  edit: 'agents',
  agent: 'agents',
  agentSheet: 'agent',
}

// How deep a view sits above "Sua conta", and the view under it at a given depth.
const depthOf = (view: View): number => (view === 'main' ? 0 : 1 + depthOf(UNDER[view]))
const ancestorOf = (view: View, depth: number): View => {
  let at = view
  while (at !== 'main' && depthOf(at) > depth) at = UNDER[at]
  return at
}

// The views with no narrow screen: one already open when the window narrows stays a dialog until it closes (H2).
const DIALOG_ONLY: readonly View[] = ['export', 'phone', 'credential', 'create', 'edit']

// The verbs the credential step never offers.
const notOffered = (): Promise<never> => Promise.reject(new Error('not offered here'))

// One agent of "Seus agentes" (account-access.md §18.3 items 3 and 4, §18.5 item 2; PLANO-ADMIN §8.13 L2, P9). The
// agent without a credential carries the mark and, where the wide window's tools are (`touch` false), "Gerar
// credencial" (busy on the row while it runs; a failure leaves the row with the error under it, and the button
// repeats); on the narrow window with a coarse pointer it points at the computer, with no action. The row of an agent
// with a credential is a button with the chevron: it opens the operator's edit (X4, §8.19), or, on the narrow window
// with a coarse pointer, the `agente` screen (Z1, §8.21). `narrow` only picks the chevron drawn.
function OwnAgentRow({
  line,
  narrow,
  touch,
  busy,
  failed,
  onGenerate,
  onEdit,
  onOpen,
}: {
  line: OwnAgentLine
  narrow: boolean
  touch: boolean
  busy: boolean
  failed: boolean
  onGenerate: () => void
  onEdit: () => void
  onOpen: () => void
}) {
  const { user, conversations, needsCredential } = line
  if (!needsCredential) {
    return (
      <div role="listitem" className="account-list__item">
        <button type="button" className="account-list__row" onClick={touch ? onOpen : onEdit}>
          <AgentAvatar color={agentColorOf(user) ?? 'areia'} />
          <span className="account-settings__access-entry-text">
            <span className="account-settings__access-entry-label">{user.displayName}</span>
            {conversations !== undefined && (
              <span className="account-settings__access-entry-summary">
                {t('account.agentConversations', { n: conversations })}
              </span>
            )}
          </span>
          <span className="account-settings__access-entry-chevron" aria-hidden="true">
            {narrow ? <Chevron /> : GLYPH.chevron}
          </span>
        </button>
      </div>
    )
  }
  return (
    <div role="listitem" className="account-list__item">
      <div className="account-list__row account-list__row--static">
        <AgentAvatar color={agentColorOf(user) ?? 'areia'} />
        <span className="account-settings__access-entry-text">
          <span className="account-settings__access-entry-label">{user.displayName}</span>
          <span className="account-agents__need">
            <span className="account-agents__flag">{t('account.agentNeedsCredential')}</span>
            {touch && <span className="account-settings__access-entry-summary">{t('account.agentGenerateOnComputer')}</span>}
          </span>
        </span>
        {!touch && (
          <Button variant="secondary" aria-busy={busy || undefined} onClick={busy ? undefined : onGenerate}>
            {t('account.agentGenerate')}
          </Button>
        )}
      </div>
      {failed && (
        <p className="account-agents__error compose-dialog__error" role="alert">
          {t('agent.failed')}
        </p>
      )}
    </div>
  )
}

// The language row sits in the appearance block, with no divider between the two. The control is the
// system's own select, laid transparent over the closed field (value and chevron), so the list that
// opens is the system's.
function LanguageRow({ language }: { language: LanguageState }) {
  const saving = language.status === 'saving'
  return (
    <section className="account-settings__language" data-status={language.status}>
      <div className="account-settings__language-text">
        <h4 className="account-settings__language-title">{t('account.language')}</h4>
        <p className="account-settings__language-subtitle">{languageSubtitle(language)}</p>
      </div>
      <span className="account-settings__language-control">
        <span className="account-settings__language-value" aria-hidden="true">
          {languageOptions().find((o) => o.value === language.shown)?.label}
        </span>
        <Chevron />
        <select
          className="account-settings__language-select"
          aria-label={t('account.language')}
          value={language.shown}
          disabled={saving}
          onChange={(e) => language.onChange(e.target.value as LanguageChoice)}
        >
          {languageOptions().map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </span>
    </section>
  )
}

const NOTIFICATIONS_STATE = {
  off: 'account.notificationsOff',
  enabling: 'account.notificationsEnabling',
  on: 'account.notificationsOn',
  failed: 'account.notificationsFailed',
  blocked: 'account.notificationsBlocked',
} as const satisfies Record<Exclude<DeviceNotificationsStatus, 'hidden'>, string>

// "Notificações neste aparelho" (account-access.md §18.2, superseding §16.1 items 1 to 3): a row of "Preferências", in
// both widths, with the state under the title (a live status), the switch on the right and the help under the row. The
// click takes the same paths the "Ativar" and "Desativar" buttons took (S8). Turning on: on, busy and faded, the click
// inert (it keeps its focus: not disabled). Blocked: off, aria-disabled and faded; a focus that was on the switch goes
// to the state line, as it did when the button left. The switch is local markup (two uses, below the bar of ADR-036).
function NotificationsRow({ row }: { row: DeviceNotificationsRow }) {
  const { status } = row
  const id = useId()
  const switchRef = useRef<HTMLButtonElement>(null)
  const stateRef = useRef<HTMLParagraphElement>(null)
  const focusToState = useRef(false)
  // Read while the switch still has its previous state: was it the focused element?
  if (status === 'blocked' && !focusToState.current && switchRef.current && document.activeElement === switchRef.current) {
    focusToState.current = true
  }
  useLayoutEffect(() => {
    if (status !== 'blocked' || !focusToState.current) return
    focusToState.current = false
    stateRef.current?.focus()
  }, [status])
  if (status === 'hidden') return null
  const on = status === 'on' || status === 'enabling'
  const enabling = status === 'enabling'
  const blocked = status === 'blocked'
  return (
    <section className="account-settings__notifications" data-status={status}>
      <div className="account-settings__notifications-row">
        <div className="account-settings__notifications-text">
          <h4 id={`${id}-title`} className="account-settings__notifications-title">
            {t('account.notificationsTitle')}
          </h4>
          <p
            id={`${id}-state`}
            ref={stateRef}
            tabIndex={-1}
            className="account-settings__notifications-state"
            role="status"
          >
            {t(NOTIFICATIONS_STATE[status])}
          </p>
        </div>
        <button
          ref={switchRef}
          type="button"
          role="switch"
          className="account-switch"
          aria-checked={on}
          aria-busy={enabling || undefined}
          aria-disabled={blocked || undefined}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-state`}
          onClick={enabling || blocked ? undefined : on ? row.onDisable : row.onEnable}
        />
      </div>
      <p className="account-settings__notifications-help">
        {t(blocked ? 'account.notificationsHelpBlocked' : 'account.notificationsHelp')}
      </p>
    </section>
  )
}

export function AccountSettings({
  open,
  accesses,
  orgAdmin = false,
  people = [],
  onOpenAdmin,
  displayName,
  avatarUrl,
  presence,
  onLoadProfile,
  onSaveProfile,
  onSaveAvatar,
  onClearAvatar,
  onExportData,
  onReset,
  resetStatus = 'idle',
  onSignOut,
  theme,
  onThemeChange,
  language,
  notifications,
  agents,
  agentPolicy = 'admins',
  onCreateAgent,
  narrow = false,
  onClose,
}: {
  open: boolean
  accesses: KnownAccess[]
  // ADR-083 dec. 7: só o admin da organização vê a seção "Organização". Na tela larga ela é a linha
  // "Administrar organização", que abre a Admin (organization-admin.md §2.1 item 5; C7 da fatia 1c).
  orgAdmin?: boolean
  people?: Person[]
  onOpenAdmin?: () => void
  // ADR-040: summary da entry-row "Editar perfil". Opcional — degrada pra sem-summary se ausente
  // (ex.: identidade ainda não resolvida). É o displayName efetivo já limpo (nickname || fullName), P1.
  displayName?: string
  // URL da foto do operador JÁ resolvida pelo Workspace (useMedia); o componente nunca toca MediaRef (P1).
  avatarUrl?: string
  // Presença do PRÓPRIO operador no avatar do header (ADR-056 rollout, §8.4 — self mostra o dot,
  // adjudicação 6). Opcional: o harness bare a omite → Avatar sem a prop, DOM byte-idêntico.
  presence?: Presence
  onLoadProfile: () => Promise<MyProfile>
  onSaveProfile: (patch: { nickname?: string; pronouns?: string; note?: string }) => Promise<void>
  // Foto de perfil (ADR-041 PR-3): required, threaded ao ProfileEditor na view `profile`.
  onSaveAvatar: (file: File) => Promise<void>
  onClearAvatar: () => Promise<void>
  // ADR-096: "Seus dados" → the export dialog, for every person (dec. 9). Required, like the profile verbs.
  onExportData: DataExportVerb
  onReset: () => void
  // ADR-082: where the reset stands, shown in the `confirm` view that started it.
  resetStatus?: ResetStatus
  onSignOut: () => void
  theme: Theme
  onThemeChange: (theme: Theme) => void
  language: LanguageState
  // ADR-117, addendum of 26/Nov/2026 (F1): the "Notificações" section. Absent, or hidden, it is not drawn.
  notifications?: DeviceNotificationsRow
  // ADR-120 (Proposto): "Seus agentes". Without agents the row invites to create, or is not drawn when creating is
  // off (§18.3 items 6 and 8; S10).
  agents?: OwnAgentsRow
  // "+ Criar agente" (§18.3 item 5; PLANO-ADMIN §8.17 S1, S3): the organization's policy, as the sync delivers it, and
  // the verb, with no operator field: who creates operates. The admin always may create (S1); anyone else when the
  // policy is `members`.
  agentPolicy?: AgentPolicy
  onCreateAgent?: (name: string, color: AgentColor) => Promise<NewAgent>
  // Below the width breakpoint: full screens of the stack and bottom sheets (account-access.md §13.2).
  narrow?: boolean
  onClose: () => void
}) {
  const [view, setView] = useState<View>('main')
  const coarse = useCoarsePointer()
  // The narrow window with a coarse pointer: where creating, the credential and the edit point at the computer, and the
  // `agente` screen exists (PLANO-ADMIN §8.21 Z1 to Z3). With a fine pointer the narrow window opens the wide dialogs
  // over the stack (fork 3 of §8.18; the export's pattern, §8.8 V8).
  const touch = narrow && coarse

  // Foco-no-swap main→access: o subtítulo da sub-tela recebe o foco ao entrar nela (anúncio de
  // contexto em drill-in; alvo não-destrutivo). A view `confirm` ancora seu foco no Cancelar
  // (autoFocus), espelhando o ChannelManagementPanel.
  const subtitleRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    // On the narrow window the focus is the screen's back, or the reset box when the sheet closes.
    if (view === 'access' && !narrow) subtitleRef.current?.focus()
  }, [view, narrow])

  // Cargo sob o nome (ADR-054, read-only): só o perfil o traz, lido ao abrir a view main. Ausente ou
  // falha de leitura = sem linha, em silêncio — a identidade não depende dele.
  const [jobTitle, setJobTitle] = useState<string | undefined>(undefined)
  const showsMain = open && view === 'main'
  useEffect(() => {
    if (!showsMain) return
    let alive = true
    onLoadProfile().then(
      (profile) => {
        if (alive) setJobTitle(profile.org?.jobTitle?.trim() || undefined)
      },
      () => {
        if (alive) setJobTitle(undefined)
      },
    )
    return () => {
      alive = false
    }
  }, [showsMain, onLoadProfile])

  // F3: the permission and the subscription are read again each time "Sua conta" opens (no call to the ACL).
  const onOpenNotifications = notifications?.onOpen
  useEffect(() => {
    if (open) onOpenNotifications?.()
  }, [open, onOpenNotifications])

  // "Seus agentes": read when "Sua conta" opens and on each people.changed while it is open.
  const watchAgents = agents?.watch
  useEffect(() => (open && watchAgents ? watchAgents() : undefined), [open, watchAgents])
  const agentLines = agents?.agents ?? []
  const canCreateAgent = orgAdmin || agentPolicy === 'members'
  const [generating, setGenerating] = useState<UserId | undefined>(undefined)
  const [generateFailed, setGenerateFailed] = useState<UserId | undefined>(undefined)
  const [credential, setCredential] = useState<{ agent: User; token: string } | undefined>(undefined)
  // The agent open in the operator's edit (X4).
  const [editing, setEditing] = useState<User | undefined>(undefined)
  // The edit is busy (its reissue among the rest, X8): the narrow stack's back holds too (a window that narrowed with it
  // open keeps it a dialog, H2).
  const [editBusy, setEditBusy] = useState(false)
  // The agent open on the `agente` screen, the sheet over it, and its verb running (Z3, Z4).
  const [agentOpen, setAgentOpen] = useState<User | undefined>(undefined)
  const [agentSheet, setAgentSheet] = useState<OwnAgentSheet | undefined>(undefined)
  const [agentBusy, setAgentBusy] = useState(false)
  const onAgentScreen = view === 'agent' || view === 'agentSheet'
  // While "Gerar credencial" runs, nothing closes "Sua conta" or leaves "Seus agentes" (T1, PLANO-ADMIN §8.14
  // round 2): the reissue revokes the old credential, so the token that arrives is the only one, and it is always
  // shown. The request has the org client's deadline; when it settles the paths work again.
  const holding = generating !== undefined || (view === 'edit' && editBusy) || (onAgentScreen && agentBusy)
  const generate = async (user: User) => {
    if (!agents || generating) return
    setGenerating(user.id)
    setGenerateFailed(undefined)
    try {
      const { token } = await agents.onReissue(user.id)
      setCredential({ agent: user, token })
      setView('credential')
    } catch {
      setGenerateFailed(user.id)
    } finally {
      setGenerating(undefined)
    }
  }

  // A linha atual vem primeiro (manifesto §7.2); as demais mantêm a ordem da ACL (sort estável).
  const orderedAccesses = useMemo(
    () => [...accesses].sort((a, b) => Number(b.current) - Number(a.current)),
    [accesses],
  )

  // Fecha SEMPRE resetando pra main, pro próximo open começar na raiz (o componente não desmonta no
  // close — só retorna null — então o estado de view persiste sem isto).
  const handleClose = () => {
    setView('main')
    setCredential(undefined)
    setEditing(undefined)
    setAgentOpen(undefined)
    setAgentSheet(undefined)
    setGenerateFailed(undefined)
    language.onDismissFailure()
    notifications?.onDismissFailure()
    onClose()
  }

  // H1: four levels at most ("Sua conta" → "Seus agentes" → "Agente" → its sheet; each screen and each sheet is one
  // entry, PLANO-ADMIN §8.21 Z7). The entries are declared bottom first, so they push in that order when all open in
  // one commit (a window that narrows with a view open).
  const under = view === 'main' ? undefined : UNDER[view]
  const depth = depthOf(view)
  const stacked = narrow && open
  const holds = () => holding
  useStackDialog('account', stacked, handleClose, holds)
  useStackDialog('account-view', stacked && depth >= 1, () => setView('main'), holds)
  useStackDialog('account-step', stacked && depth >= 2, () => setView(ancestorOf(view, 1)), holds)
  useStackDialog('account-sheet', stacked && depth >= 3, () => setView(ancestorOf(view, 2)), holds)
  const stackBack = useStackBack(() => (under ? setView(under) : handleClose()))
  const back = holding ? () => {} : stackBack
  // The install sheet has no wide form, and none outside the iPhone's Safari (I1).
  const installable = useCanInstall()
  const showInstall = narrow && installable
  useEffect(() => {
    if (view === 'install' && !showInstall) setView('main')
  }, [view, showInstall])
  const installRef = useRef<HTMLButtonElement>(null)

  // Z5 (§8.21): the `agente` screen open on a window that widens, or whose pointer turns fine, becomes the edit of the
  // same agent; a sheet open over it closes. With its verb running nothing changes until it settles.
  useEffect(() => {
    if (touch || agentBusy || !agentOpen || !onAgentScreen) return
    setEditing(agentOpen)
    setAgentOpen(undefined)
    setAgentSheet(undefined)
    setView('edit')
  }, [touch, agentBusy, agentOpen, onAgentScreen])

  if (!open) return null

  // What a view draws, over the narrow screens under it. Both widths render it in the same place of the tree,
  // so an open view keeps its state when the window crosses the breakpoint.
  const shown = (surface: ReactNode, sheet?: ReactNode) => (
    <>
      {narrow && (
        <AccountScreen
          title={t('account.title')}
          onBack={back}
          covered={view === 'access' || view === 'confirm' || view === 'profile' || view === 'agents' || onAgentScreen}
          behind={DIALOG_ONLY.includes(view)}
        >
          {mainBody()}
        </AccountScreen>
      )}
      {surface}
      {sheet}
    </>
  )

  // ── view 'profile' ── 2º drill-in (ADR-040): o editor possui o próprio Dialog (corpo + footer), tal
  // como cada view aqui dá early-return do seu. onBack volta pra main; onClose reseta via handleClose.
  if (view === 'profile') {
    return shown(
      <ProfileEditor
        narrow={narrow}
        onBack={narrow ? back : () => setView('main')}
        onClose={handleClose}
        onLoadProfile={onLoadProfile}
        onSaveProfile={onSaveProfile}
        onSaveAvatar={onSaveAvatar}
        onClearAvatar={onClearAvatar}
      />,
    )
  }

  // ── view 'export' ── "Exportar seus dados" (account-access.md §12): its own dialog, back to "Sua conta" on
  // close, as the invite goes back to "Pessoas" (PLANO-EXPORT-DADOS §0.3.6 item 1).
  if (view === 'export') {
    return shown(<DataExportDialog onExport={onExportData} onClose={() => setView('main')} />)
  }

  // ── view 'phone' ── "Abrir no celular" (account-access.md §13.1): a dialog of its own, like the export.
  if (view === 'phone') {
    return shown(<OpenOnPhoneDialog onClose={() => setView('main')} />)
  }

  // ── view 'credential' ── the new credential of an agent that had none (§18.4 item 3, L3), in place of the list;
  // "Concluir" goes back to the list, read again.
  if (view === 'credential' && credential) {
    const done = () => {
      setCredential(undefined)
      setView('agents')
      agents?.reload()
    }
    return shown(
      <AgentDialog
        mode={{ kind: 'generated', agent: credential.agent, token: credential.token }}
        onCreate={notOffered}
        onUpdate={notOffered}
        onReissue={notOffered}
        onRemove={notOffered}
        onClose={done}
      />,
    )
  }

  // ── view 'create' ── "+ Criar agente" (§18.3 item 5; S3): the create step of today, with no operator field. The
  // credential shows as today (`criado`); closing goes back to the list, read again. A refusal by the policy keeps the
  // dialog open with its error (S4).
  if (view === 'create' && onCreateAgent) {
    const done = () => {
      setView('agents')
      agents?.reload()
    }
    return shown(
      <AgentDialog
        mode={{ kind: 'create' }}
        operatorName={displayName?.trim() || undefined}
        onCreate={(name, color) => onCreateAgent(name, color)}
        onUpdate={notOffered}
        onReissue={notOffered}
        onRemove={notOffered}
        onClose={done}
      />,
    )
  }

  // ── view 'edit' ── the operator's edit (§18.4 items 1 and 2; X4 to X8): a dialog in place of the list. Closing it — after
  // saving, removing, a new credential, or Cancelar — goes back to the list, read again; so does a session that no longer
  // operates the agent (X6). An exit re-reads the list under it at once (X5).
  if (view === 'edit' && editing && agents) {
    const done = () => {
      setEditing(undefined)
      setEditBusy(false)
      setView('agents')
      agents.reload()
    }
    return shown(
      <AgentDialog
        mode={{ kind: 'editOwn', agent: editing }}
        onCreate={notOffered}
        onUpdate={agents.onUpdate}
        onReissue={agents.onReissue}
        onRemove={agents.onRemove}
        onLoadConversations={agents.onLoadConversations}
        onTakeOut={agents.onTakeOut}
        onAgentsChanged={agents.reload}
        onNotOperator={done}
        onBusyChange={setEditBusy}
        onClose={done}
      />,
    )
  }

  // ── view 'agents' ── "Seus agentes" (§18.3, §18.5), the sub-screen in format B. Under the list: "+ Criar agente"
  // for who may create (on the narrow window "Criar agente", pointing at the computer), else the line that creating
  // is off (S1: never for the admin). It follows the sync: the policy changing shows or hides it.
  if (view === 'agents' || view === 'credential' || view === 'create' || view === 'edit' || onAgentScreen) {
    // Back to "Seus agentes", read again: after a removal, and for a session that no longer operates the agent (X6).
    const leaveAgent = () => {
      setAgentOpen(undefined)
      setAgentSheet(undefined)
      setAgentBusy(false)
      setView('agents')
      agents?.reload()
    }
    const shownAgent = agentOpen && (agentLines.find((l) => l.user.id === agentOpen.id)?.user ?? agentOpen)
    return shown(
      <AccountSurface
        narrow={narrow}
        name="agents"
        title={t('account.agents')}
        covered={onAgentScreen}
        onBack={holding ? () => {} : narrow ? back : () => setView('main')}
        onClose={holding ? () => {} : handleClose}
      >
        <div className="account-settings account-settings--agents">
          {agentLines.length > 0 ? (
            <div role="list" aria-label={t('account.agents')} className="account-list">
              {agentLines.map((line) => (
                <OwnAgentRow
                  key={line.user.id}
                  line={line}
                  narrow={narrow}
                  touch={touch}
                  busy={generating === line.user.id}
                  failed={generateFailed === line.user.id}
                  onGenerate={() => void generate(line.user)}
                  onEdit={() => {
                    setEditing(line.user)
                    setView('edit')
                  }}
                  onOpen={() => {
                    setAgentOpen(line.user)
                    setAgentSheet(undefined)
                    setView('agent')
                  }}
                />
              ))}
            </div>
          ) : (
            canCreateAgent && <p className="account-agents__text">{t('account.agentsEmpty')}</p>
          )}
          {canCreateAgent ? (
            touch ? (
              <p className="account-settings__desktop-only">
                <span className="account-settings__access-entry-label">{t('agent.create')}</span>
                <span className="account-settings__access-entry-summary">{t('dataExport.desktopOnly')}</span>
              </p>
            ) : (
              onCreateAgent && (
                <button type="button" className="account-agents__add" onClick={() => setView('create')}>
                  {t('account.agentsCreate')}
                </button>
              )
            )
          ) : (
            <p className="account-agents__text account-agents__text--off">{t('account.agentsCreationOff')}</p>
          )}
        </div>
      </AccountSurface>,
      onAgentScreen && shownAgent && agents && (
        <OwnAgentScreen
          agent={shownAgent}
          sheet={view === 'agentSheet' ? agentSheet : undefined}
          onSheet={(sheet) => {
            setAgentSheet(sheet)
            setView('agentSheet')
          }}
          onSheetClose={() => setView('agent')}
          onBack={back}
          onLoadConversations={agents.onLoadConversations}
          onTakeOut={agents.onTakeOut}
          onRemove={agents.onRemove}
          onAgentsChanged={agents.reload}
          onRemoved={leaveAgent}
          onNotOperator={leaveAgent}
          onBusyChange={setAgentBusy}
        />
      ),
    )
  }

  if (showInstall && view === 'install') {
    const close = () => setView('main')
    return shown(
      null,
      <InstallSheet action="install.notNow" onAction={close} onClose={close} returnFocus={installRef.current} />,
    )
  }

  // On the narrow window the confirm is a sheet over this view, which stays mounted under it.
  if (view === 'access' || (narrow && view === 'confirm')) {
    return shown(
      <AccountSurface
        narrow={narrow}
        name="access"
        title={t('account.accessTitle')}
        onBack={narrow ? back : () => setView('main')}
        onClose={handleClose}
      >
        <div className="account-settings account-settings--access">
          <p ref={subtitleRef} tabIndex={-1} className="account-settings__subtitle">
            {t('account.accessSubtitle')}
          </p>
          {accesses.length > 0 && (
            <>
              <ul className="account-settings__list" aria-label={t('account.accessTitle')}>
                {orderedAccesses.map((a) => {
                  const name = a.friendlyName?.trim()
                  const meta = accessMeta(a)
                  return (
                    <li
                      key={a.id}
                      className={
                        a.current
                          ? 'account-settings__access account-settings__access--current'
                          : 'account-settings__access'
                      }
                    >
                      <span
                        className={
                          name
                            ? 'account-settings__access-mono'
                            : 'account-settings__access-mono account-settings__access-mono--unknown'
                        }
                        aria-hidden="true"
                      >
                        {name ? accessMonogram(name) : null}
                      </span>
                      <span className="account-settings__access-text">
                        <span className="account-settings__access-name">
                          {name ? name : t('account.accessUnknown')}
                        </span>
                        {meta && <span className="account-settings__access-meta">{meta}</span>}
                      </span>
                      {a.current && (
                        <span className="account-settings__access-badge">{t('account.thisBrowser')}</span>
                      )}
                    </li>
                  )
                })}
              </ul>
              <hr className="account-settings__divider" />
            </>
          )}
          {/* Reset voluntário: caixa descritiva (teaser, sem caveat) que abre o gate de confirmação.
              Só o danger-fill do `confirm` chama onReset — a caixa nunca reseta direto (A4). */}
          <button
            type="button"
            className="account-settings__reset"
            onClick={() => setView('confirm')}
          >
            <span className="account-settings__reset-title">
              <span className="account-settings__reset-dot" aria-hidden="true" />
              {t('account.resetTitle')}
            </span>
            <span className="account-settings__reset-desc">
              {t('account.resetDesc')}
            </span>
          </button>
        </div>
      </AccountSurface>,
      narrow && view === 'confirm' && (
        <ResetSheet status={resetStatus} onReset={onReset} onSignOut={onSignOut} onClose={() => setView('access')} />
      ),
    )
  }

  // ── view 'confirm' ── gate do reset voluntário, carregando o caveat de histórico F3. Espelha o
  // idioma do ChannelManagementPanel: Dialog sem × (closeLabel ausente), Esc/onClose volta pra
  // `access` sem resetar, footer = Cancelar (autoFocus, não-destrutivo) + danger-fill. Estados
  // (account-access.md §10): `pending` = status + varredura, sem rodapé; `notDone` = Cancelar +
  // "Tentar de novo" danger-fill; `done` = só "Entrar de novo", primário. Botões `gestao`. onReset é
  // chamado SÓ pelo danger-fill. Assimetria intencional: o ResetAccessBanner (recuperação) segue
  // direto, sem confirmação — lá o reset restaura histórico; aqui ele queima histórico ainda legível.
  if (view === 'confirm') {
    return shown(
      <Dialog
        size="gestao"
        ariaLabel={t('account.resetTitle')}
        title={
          <span className="account-settings__confirm-title">
            <span className="account-settings__confirm-dot" aria-hidden="true" />
            {t('account.resetTitle')}
          </span>
        }
        onClose={() => setView('access')}
        footer={
          resetStatus === 'pending' ? undefined : resetStatus === 'done' ? (
            <Button variant="fill" size="gestao" autoFocus onClick={onSignOut}>
              {t('account.resetSignInAgain')}
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                size="gestao"
                autoFocus
                onClick={() => setView('access')}
              >
                {t('account.cancel')}
              </Button>
              <Button variant="danger-fill" size="gestao" onClick={onReset}>
                {resetStatus === 'notDone' ? t('account.resetTryAgain') : t('account.reset')}
              </Button>
            </>
          )
        }
      >
        {resetStatus === 'idle' ? (
          <div className="account-settings__confirm-body">
            <p>
              {t('account.resetWarning')}
            </p>
            <p className="account-settings__confirm-caveat">{t('account.resetCaveat')}</p>
          </div>
        ) : (
          <div className="account-settings__confirm-body">
            <p role="status">{t(RESET_STATUS_COPY[resetStatus])}</p>
            {resetStatus === 'pending' && (
              <span className="account-settings__confirm-sweep">
                <Sweep />
              </span>
            )}
          </div>
        )}
      </Dialog>,
    )
  }

  // ── view 'main' ──
  if (narrow) return shown(null)
  return shown(
    <Dialog
      className="account-settings-dialog account-settings-dialog--main"
      title={t('account.title')}
      onClose={handleClose}
      closeLabel={t('dialog.close')}
    >
      {mainBody()}
    </Dialog>,
  )

  // Shared by the wide dialog and the narrow screen.
  function mainBody() {
    const knownCount = accesses.length
    const unknownCount = accesses.filter((a) => !a.friendlyName?.trim()).length
    // A1: with a single access, in any width.
    const accessSummary =
      knownCount === 1
        ? t('account.accessesOnlyThis')
        : t('account.accessCount', { n: knownCount }) +
          (unknownCount > 0 ? ` ${GLYPH.dot} ${t('account.unknownCount', { n: unknownCount })}` : '')
    // §18.3 item 4 and S6: "{n} agentes", with "· {k} precisam de credencial nova" and the mark when some need one.
    // Without agents (S10): the invitation to create, or no row when creating is off (§18.3 item 8).
    const needing = agentLines.filter((a) => a.needsCredential).length
    const agentsSummary =
      agentLines.length === 0
        ? t(touch ? 'account.agentsInviteOnComputer' : 'account.agentsInvite')
        : t('account.agentsCount', { n: agentLines.length }) +
          (needing > 0 ? ` ${GLYPH.dot} ${t('account.agentsNeedCredential', { n: needing })}` : '')
    const chevron = (
      <span className="account-settings__access-entry-chevron" aria-hidden="true">
        {narrow ? <Chevron /> : GLYPH.chevron}
      </span>
    )
    // One row of the "Sua conta" list (§18.1 item 3): title, summary and chevron; it opens what it opened before (B8).
    const guests = people.filter((p) => p.user.kind === 'guest').length
    const adminSummary =
      t('people.summaryPeople', { n: people.length }) + ` ${GLYPH.dot} ${t('people.summaryGuests', { n: guests })}`
    const entry = (
      label: string,
      summary: string,
      onClick: () => void,
      opts: { flag?: boolean; ref?: Ref<HTMLButtonElement> } = {},
    ) => (
      <div key={label} role="listitem" className="account-list__item">
        <button ref={opts.ref} type="button" className="account-list__row" onClick={onClick}>
          <span className="account-settings__access-entry-text">
            <span className="account-settings__access-entry-label">{label}</span>
            <span className={opts.flag ? 'account-agents__flag' : 'account-settings__access-entry-summary'}>{summary}</span>
          </span>
          {chevron}
        </button>
      </div>
    )
    return (
      <div className="account-settings">
        <header className="account-settings__identity">
          <Avatar label={(displayName?.trim()?.[0] ?? t('account.title')[0]!).toUpperCase()} src={avatarUrl} presence={presence} />
          <div className="account-settings__identity-text">
            <span className="account-settings__identity-name">{displayName?.trim() || t('account.title')}</span>
            {jobTitle && <span className="account-settings__identity-role">{jobTitle}</span>}
          </div>
          <Button variant="secondary" onClick={() => setView('profile')}>
            {t('account.edit')}
          </Button>
        </header>
        {/* Direção B (§18.1): identidade → Preferências → a lista "Sua conta" → Sair, with a divider before and after
            the list and none inside Preferências. */}
        <section className="account-settings__group">
          <h3 className="account-settings__section-title">{t('account.preferences')}</h3>
          <div className="account-settings__appearance">
            <div className="account-settings__appearance-text">
              <h4 className="account-settings__appearance-title">{t('account.appearance')}</h4>
              <p className="account-settings__appearance-flavor">{t('account.appearanceFlavor')}</p>
            </div>
            <Segmented
              ariaLabel={t('account.appearance')}
              value={theme}
              options={themeOptions()}
              onChange={onThemeChange}
              fill={narrow}
            />
          </div>
          <LanguageRow language={language} />
          {notifications && <NotificationsRow row={notifications} />}
        </section>
        <hr className="account-settings__divider" />
        <section className="account-settings__group">
          <h3 className="account-settings__section-title">{t('account.title')}</h3>
          <div role="list" className="account-list">
            {/* Always present, even with no access: the reset that is always available (ADR-019 §3.4) lives there. */}
            {entry(t('account.accessTitle'), accessSummary, () => setView('access'))}
            {(agentLines.length > 0 || canCreateAgent) &&
              entry(t('account.agents'), agentsSummary, () => setView('agents'), { flag: needing > 0 })}
            {narrow && coarse ? (
              // §13.2 item 2: with a coarse pointer it points at the computer, with no action and no chevron. With a
              // fine pointer the narrow window opens the wide dialog over the stack (#421 P3 a; PLANO-ADMIN §8.8 V8).
              <div role="listitem" className="account-list__item">
                <p className="account-list__row account-list__row--static">
                  <span className="account-settings__access-entry-text">
                    <span className="account-settings__access-entry-label">{t('dataExport.entry')}</span>
                    <span className="account-settings__access-entry-summary">{t('dataExport.desktopOnly')}</span>
                  </span>
                </p>
              </div>
            ) : (
              entry(t('dataExport.entry'), t('dataExport.entrySummary'), () => setView('export'))
            )}
            {showInstall && entry(t('install.row'), t('install.rowHint'), () => setView('install'), { ref: installRef })}
            {!narrow && entry(t('account.openOnPhone'), t('account.openOnPhoneHint'), () => setView('phone'))}
            {orgAdmin &&
              !narrow &&
              onOpenAdmin &&
              entry(t('admin.entry'), adminSummary, () => {
                handleClose()
                onOpenAdmin()
              })}
          </div>
        </section>
        <hr className="account-settings__divider" />
        <Button variant="secondary" className="account-settings__signout" onClick={onSignOut}>
          {t('account.signOut')}
        </Button>
      </div>
    )
  }
}
