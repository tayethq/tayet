import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { AgentBusyError, AgentPolicyError, NameInUseError, NotMemberError, NotOperatorError } from '@tayet/client'
import type { AgentColor, AgentConversation, AgentPatch, ChannelId, NewAgent, Person, User, UserId } from '@tayet/client'
import { Button, Dialog, Field } from '../primitives'
import { AgentAvatar, agentColorOf } from './AgentAvatar'
import { OperatorPicker } from './OperatorPicker'
import { t, getLocale } from '../i18n'

// AgentDialog (manifesto account-access.md §11.2; ADR-086 Proposto). The admin creates, edits, reissues
// and removes an agent. States of the canvas (AgentDialog.dc.html): `criar`, `nomeEmUso`, `criado`,
// `editar`, `reemitir`, `reemitido`, `remover`. The form states reuse the Convidar pessoa shell
// (compose-dialog); the confirms reuse the Remover pessoa idiom (alertdialog, dot + title).
//
// The credential (`criado`, `reemitido`) is shown ONCE: it lives only in this component's state while
// the dialog is open, is never logged and never stored, and goes away with the dialog (the service
// does not keep it either). P1: the agent is named by its display name; user.id only travels in the
// verbs' closures.
//
// Those two states show the whole command (manifesto §11.5; PLANO-AGENTES §0.3.8): `npx tayet-agent
// --server <the product's address> --token <credential>`. The address is the page's own origin — what
// the person already sees in the address bar — never a protocol address (P1 exclusion-with-pointer,
// §11.5).

// The order of the picker (2 rows of 5), as on the canvas.
export const AGENT_COLORS: readonly AgentColor[] = [
  'areia',
  'petroleo',
  'turquesa',
  'salvia',
  'ocre',
  'argila',
  'barro',
  'malva',
  'ardosia',
  'grafite',
]

// The install command shown in `criado`/`reemitido` (§11.5): the product's address is the page's origin.
// `prefix` is everything before the credential, so the credential can sit in its own element.
export function agentCommand(origin: string, token: string): { prefix: string; text: string } {
  const prefix = `npx tayet-agent --server ${origin} --token `
  return { prefix, text: prefix + token }
}

// The label of one of the agent's conversations (PLANO-ADMIN §8.19 X2): its name; else a direct message (the `direct`
// marker, or a `channel` without a name and with a single member) "with you" or "with {name}"; else the members joined
// by the interface language's list, this person first as "Você" and the rest as one more item; else nobody else.
export type ConversationLabel = { direct: true; you: boolean; name: string } | { direct: false; text: string }
export function conversationLabelOf(c: AgentConversation): ConversationLabel {
  if (c.name) return { direct: false, text: c.name }
  const members = c.members ?? []
  const single = members.length === 1 && !c.others
  if (members.length > 0 && (c.kind === 'direct' || (c.kind === 'channel' && single))) {
    const other = members[0]!
    return { direct: true, you: other.self, name: other.name }
  }
  if (members.length === 0) return { direct: false, text: t('agent.conversationAlone') }
  const names = [
    ...members.filter((m) => m.self).map(() => t('timeline.you')),
    ...members.filter((m) => !m.self).map((m) => m.name),
    ...(c.others ? [t('agent.conversationMore', { n: c.others })] : []),
  ]
  return { direct: false, text: new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(names) }
}
export function conversationLabel(c: AgentConversation): string {
  const label = conversationLabelOf(c)
  if (!label.direct) return label.text
  return label.you ? t('agent.directWithYou') : t('agent.directWith', { name: label.name })
}
// The `tirar` confirm's title (X5).
export function takeOutTitle(agent: string, c: AgentConversation): string {
  const label = conversationLabelOf(c)
  if (!label.direct) return t('agent.takeOutTitle', { agent, conversation: label.text })
  return label.you ? t('agent.takeOutDirectYouTitle', { agent }) : t('agent.takeOutDirectTitle', { agent, name: label.name })
}

// The colour a new agent starts with: the service's default when none is sent.
const DEFAULT_COLOR: AgentColor = 'areia'

type Step =
  | { kind: 'form' } // criar / nomeEmUso / editar
  | { kind: 'credential'; token: string; reissued: boolean; generated?: boolean } // criado / reemitido / gerado
  | { kind: 'reissue' } // reemitir
  | { kind: 'remove' } // remover
  | { kind: 'takeOut'; conversation: AgentConversation } // tirar

// `generated` (account-access.md §18.4 item 3, PLANO-ADMIN §8.13 L3): the operator's new credential for an agent
// that had none, generated in "Seus agentes" before the dialog opens; the dialog only shows it.
export type AgentDialogMode =
  | { kind: 'create' }
  | { kind: 'edit'; agent: Person }
  | { kind: 'remove'; agent: Person }
  | { kind: 'generated'; agent: User; token: string }
  // `editarSeu` (account-access.md §18.4 items 1 and 2, §22; PLANO-ADMIN §8.19 X5 to X8): the operator's edit, opened
  // from "Seus agentes" on the wide window — the form of today plus the Conversas block and "Remover agente".
  | { kind: 'editOwn'; agent: User }

type Conversations = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; list: AgentConversation[] }

// The colour picker: 10 options in 2×5, each option IS the agent avatar of the list, with no text —
// the colour's name is only its accessible name. A radiogroup with roving focus (arrows move and
// select, as a native radio group does). Selected = accent ring (CSS).
function ColorPicker({ value, onChange, labelId }: { value: AgentColor; onChange: (c: AgentColor) => void; labelId: string }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const move = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    e.preventDefault()
    const next = (index + step + AGENT_COLORS.length) % AGENT_COLORS.length
    onChange(AGENT_COLORS[next]!)
    refs.current[next]?.focus()
  }
  return (
    <div className="agent-dialog__swatches" role="radiogroup" aria-labelledby={labelId}>
      {AGENT_COLORS.map((color, i) => (
        <button
          key={color}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          className="agent-dialog__swatch"
          aria-checked={color === value}
          aria-label={t(`agent.colors.${color}`)}
          tabIndex={color === value ? 0 : -1}
          onClick={() => onChange(color)}
          onKeyDown={(e) => move(e, i)}
        >
          <AgentAvatar color={color} decorative />
        </button>
      ))}
    </div>
  )
}

export function AgentDialog({
  returnFocus,
  mode,
  operatorName,
  operators,
  onCreate,
  onUpdate,
  onReissue,
  onRemove,
  onLoadConversations,
  onTakeOut,
  onAgentsChanged,
  onNotOperator,
  onBusyChange,
  onClose,
}: {
  returnFocus?: HTMLElement | null
  mode: AgentDialogMode
  // The admin's own name: the operator of an agent they create (the `criado` header line).
  operatorName?: string
  // account-access.md §18.4 item 4 (N4): only the Admin's create passes the known set of operators (people of the
  // organization, members, not pending); then the "Operador" field shows, born in this session's own person.
  operators?: Person[]
  onCreate: (name: string, color: AgentColor, operator?: UserId) => Promise<NewAgent>
  onUpdate: (user: UserId, patch: AgentPatch) => Promise<void>
  onReissue: (user: UserId) => Promise<{ token: string }>
  onRemove: (user: UserId) => Promise<void>
  // `editOwn` only: the read and the exit of the agent's conversations (X1); the operator's agents changed (X5); and
  // this session no longer operates the agent (X6), which closes the dialog.
  onLoadConversations?: (agent: UserId) => Promise<AgentConversation[]>
  onTakeOut?: (agent: UserId, conversation: ChannelId) => Promise<void>
  onAgentsChanged?: () => void
  onNotOperator?: () => void
  // Told when a verb starts and settles, so the surface under the dialog can hold its own back (T1, X8).
  onBusyChange?: (busy: boolean) => void
  onClose: () => void
}) {
  const existing: Pick<Person, 'user'> | undefined =
    mode.kind === 'create'
      ? undefined
      : mode.kind === 'generated' || mode.kind === 'editOwn'
        ? { user: mode.agent }
        : mode.agent
  const own = mode.kind === 'editOwn'
  const [step, setStep] = useState<Step>(
    mode.kind === 'remove'
      ? { kind: 'remove' }
      : mode.kind === 'generated'
        ? { kind: 'credential', token: mode.token, reissued: false, generated: true }
        : { kind: 'form' },
  )
  const [name, setName] = useState(existing?.user.displayName ?? '')
  const [color, setColor] = useState<AgentColor>(agentColorOf(existing?.user) ?? DEFAULT_COLOR)
  const [busy, setBusy] = useState(false)
  const [nameInUse, setNameInUse] = useState(false)
  const [failed, setFailed] = useState(false)
  // N4: someone else chosen as the operator (undefined: this session's own person). N5: the service refused them.
  const [operator, setOperator] = useState<Person | undefined>(undefined)
  const [operatorRefused, setOperatorRefused] = useState(false)
  // S4 (PLANO-ADMIN §8.15 B2, §8.17): the organization turned creating off while the dialog was open. It stays open
  // with the error under the form, and "Criar agente" repeats.
  const [policyOff, setPolicyOff] = useState(false)
  // X5: the `tirar` confirm met the exits in progress.
  const [agentBusy, setAgentBusy] = useState(false)
  const self = operators?.find((p) => p.self)
  // What the `criado` header shows: the name and colour as created.
  const [created, setCreated] = useState<{ name: string; color: AgentColor } | undefined>(undefined)

  const nameRef = useRef<HTMLInputElement>(null)
  const commandRef = useRef<HTMLElement>(null)
  const tokenRef = useRef<HTMLElement>(null)
  const ids = useId()
  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  // The Conversas block (X3): read when the dialog opens, again by "Tentar de novo" (with "Carregando…") and after an
  // exit (quietly, keeping the list in place). A later read wins over an earlier one still in flight.
  const [conversations, setConversations] = useState<Conversations>({ status: 'loading' })
  const reads = useRef(0)
  const agentId = existing?.user.id
  const load = useCallback(
    async (quiet = false) => {
      if (!own || !onLoadConversations || agentId === undefined) return
      const mine = ++reads.current
      if (!quiet) setConversations({ status: 'loading' })
      try {
        const list = await onLoadConversations(agentId)
        if (mine === reads.current) setConversations({ status: 'ready', list })
      } catch (error) {
        if (mine !== reads.current) return
        if (error instanceof NotOperatorError) onNotOperator?.()
        else if (!quiet) setConversations({ status: 'failed' })
      }
    },
    [own, onLoadConversations, agentId, onNotOperator],
  )
  useEffect(() => {
    void load()
    return () => {
      reads.current++
    }
    // Once, when the dialog opens.
  }, [])

  // Back on the form: the name field, or (after the `tirar` confirm) the "Tirar desta conversa" of the row that now
  // stands where the one taken out was, the one above when it was the last, and the name field when none is left.
  // The body is inert while a verb runs, so the focus waits for it to settle.
  const takeOutRefs = useRef<Array<HTMLButtonElement | null>>([])
  const focusRow = useRef<number | undefined>(undefined)
  const focusPending = useRef(false)
  useEffect(() => {
    if (step.kind === 'form') focusPending.current = true
  }, [step.kind])
  useEffect(() => {
    if (step.kind !== 'form' || busy || !focusPending.current) return
    focusPending.current = false
    const row = focusRow.current
    focusRow.current = undefined
    const count = conversations.status === 'ready' ? conversations.list.length : 0
    if (row === undefined || count === 0) nameRef.current?.focus()
    else takeOutRefs.current[Math.min(row, count - 1)]?.focus()
  }, [step.kind, busy])

  const trimmed = name.trim()
  const guard = busy ? () => {} : onClose
  const agentName = existing?.user.displayName ?? trimmed

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setFailed(false)
    setPolicyOff(false)
    setAgentBusy(false)
    try {
      await action()
    } catch (error) {
      if (error instanceof NotOperatorError) onNotOperator?.()
      else if (error instanceof AgentBusyError) setAgentBusy(true)
      else if (error instanceof NameInUseError) setNameInUse(true)
      else if (error instanceof NotMemberError && operator) setOperatorRefused(true)
      else if (error instanceof AgentPolicyError) setPolicyOff(true)
      else setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy || trimmed.length === 0 || nameInUse) return
    if (!existing) {
      await run(async () => {
        const { token } = await (operator ? onCreate(trimmed, color, operator.user.id) : onCreate(trimmed, color))
        // N4: created for someone else, no credential comes back, and the dialog closes (the list follows).
        if (token === undefined) {
          onClose()
          return
        }
        setCreated({ name: trimmed, color })
        setStep({ kind: 'credential', token, reissued: false })
      })
      return
    }
    const patch: AgentPatch = {
      ...(trimmed !== existing.user.displayName ? { name: trimmed } : {}),
      ...(color !== agentColorOf(existing.user) ? { color } : {}),
    }
    if (Object.keys(patch).length === 0) {
      onClose()
      return
    }
    await run(async () => {
      await onUpdate(existing.user.id, patch)
      onClose()
    })
  }

  // Copiar copies the whole command; "Copiar só a credencial" only the credential. Without a clipboard
  // (a denied permission, a plain-http origin) the same text is left selected to copy by hand.
  async function copy(text: string, which: 'command' | 'credential') {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const box = which === 'command' ? commandRef.current : tokenRef.current
      if (box) window.getSelection()?.selectAllChildren(box)
    }
  }

  // ── tirar (X5): the same confirm idiom, primary. It does not close while it runs; on success, back to the form, with
  // the name and colour as typed; busy and any other failure keep it open with the error, and "Tirar" repeats. ──
  if (step.kind === 'takeOut') {
    const target = step.conversation
    const list = conversations.status === 'ready' ? conversations.list : []
    const index = Math.max(
      0,
      list.findIndex((c) => c.id === target.id),
    )
    const title = takeOutTitle(agentName, target)
    const back = busy
      ? () => {}
      : () => {
          setFailed(false)
          setAgentBusy(false)
          focusRow.current = index
          setStep({ kind: 'form' })
        }
    const confirm = () =>
      run(async () => {
        if (!existing || !onTakeOut) return
        await onTakeOut(existing.user.id, target.id)
        setConversations({ status: 'ready', list: list.filter((c) => c.id !== target.id) })
        focusRow.current = index
        setStep({ kind: 'form' })
        onAgentsChanged?.()
        void load(true)
      })
    return (
      <Dialog
        returnFocus={returnFocus}
        role="alertdialog"
        size="gestao"
        ariaLabel={title}
        title={
          <span className="account-settings__confirm-title">
            <span className="account-settings__confirm-dot agent-dialog__dot--primary" aria-hidden="true" />
            {title}
          </span>
        }
        onClose={back}
        footer={
          <>
            <Button variant="secondary" autoFocus disabled={busy} onClick={back}>
              {t('agent.cancel')}
            </Button>
            <Button variant="fill" disabled={busy} aria-busy={busy || undefined} onClick={() => void confirm()}>
              {t('agent.takeOutConfirm')}
            </Button>
          </>
        }
      >
        <div className="account-settings__confirm-body people__confirm-body">
          <p>{t('agent.takeOutBody')}</p>
          {(failed || agentBusy) && (
            <p className="compose-dialog__error" role="alert">
              {agentBusy ? t('agent.busy') : t('agent.failed')}
            </p>
          )}
        </div>
      </Dialog>
    )
  }

  // ── reemitir / remover: the Remover pessoa confirm idiom ──
  if (step.kind === 'reissue' || step.kind === 'remove') {
    const removing = step.kind === 'remove'
    const title = removing ? t('agent.removeTitle', { name: agentName }) : t('agent.reissueTitle', { name: agentName })
    // Cancel: a reissue goes back to the edit it came from, and so does the operator's removal (X7); the Admin's
    // removal, opened from its ⋯, closes.
    const back = busy
      ? () => {}
      : removing && !own
        ? onClose
        : () => {
            // The operator's edit drops the confirm's error on the way back (the form has its own).
            if (own) setFailed(false)
            setStep({ kind: 'form' })
          }
    const confirm = () =>
      run(async () => {
        if (!existing) return
        if (removing) {
          await onRemove(existing.user.id)
          onClose()
        } else {
          const { token } = await onReissue(existing.user.id)
          setStep({ kind: 'credential', token, reissued: true })
        }
      })
    return (
      <Dialog
        returnFocus={returnFocus}
        role="alertdialog"
        size="gestao"
        ariaLabel={title}
        title={
          <span className="account-settings__confirm-title">
            <span
              className={removing ? 'account-settings__confirm-dot' : 'account-settings__confirm-dot agent-dialog__dot--primary'}
              aria-hidden="true"
            />
            {title}
          </span>
        }
        onClose={back}
        footer={
          <>
            <Button variant="secondary" autoFocus disabled={busy} onClick={back}>
              {t('agent.cancel')}
            </Button>
            <Button variant={removing ? 'danger-fill' : 'fill'} disabled={busy} onClick={() => void confirm()}>
              {removing ? t('agent.remove') : t('agent.reissue')}
            </Button>
          </>
        }
      >
        <div className="account-settings__confirm-body people__confirm-body">
          <p>{removing ? t('agent.removeBody', { name: agentName }) : t('agent.reissueBody')}</p>
          {failed && (
            <p className="compose-dialog__error" role="alert">
              {t('agent.failed')}
            </p>
          )}
        </div>
      </Dialog>
    )
  }

  // ── criado / reemitido: the credential, once ──
  if (step.kind === 'credential') {
    const shown = created ?? { name: agentName, color: agentColorOf(existing?.user) ?? DEFAULT_COLOR }
    const operator = existing ? existing.user.operatorName : operatorName
    const command = agentCommand(window.location.origin, step.token)
    return (
      <Dialog
        returnFocus={returnFocus}
        className="compose-dialog agent-dialog"
        title={step.generated ? t('agent.generatedTitle') : step.reissued ? t('agent.reissuedTitle') : t('agent.createdTitle')}
        onClose={onClose}
        closeLabel={t('dialog.close')}
        footer={
          <Button variant="fill" onClick={onClose}>
            {t('agent.done')}
          </Button>
        }
      >
        <div className="compose-dialog__fields agent-dialog__body">
          <div className="agent-dialog__who">
            <AgentAvatar color={shown.color} />
            <span className="agent-dialog__who-text">
              <span className="agent-dialog__who-name">{shown.name}</span>
              {operator !== undefined && (
                <span className="agent-dialog__help">{t('agent.operatedBy', { name: operator })}</span>
              )}
            </span>
          </div>
          <p className="agent-dialog__intro">
            {step.generated ? t('agent.generatedIntro') : step.reissued ? t('agent.reissuedIntro') : t('agent.createdIntro')}
          </p>
          <div className="ui-field">
            <span className="ui-field__label">{t('agent.command')}</span>
            <div className="agent-dialog__token">
              <code ref={commandRef} data-agent-command="">
                {command.prefix}
                <span ref={tokenRef} data-agent-credential="">
                  {step.token}
                </span>
              </code>
              <button type="button" className="agent-dialog__copy" autoFocus onClick={() => void copy(command.text, 'command')}>
                {t('agent.copy')}
              </button>
            </div>
            <p className="agent-dialog__help">{t('agent.nodeRequirement')}</p>
          </div>
          <button type="button" className="agent-dialog__alt" onClick={() => void copy(step.token, 'credential')}>
            {t('agent.copyCredentialOnly')}
          </button>
          <p className="agent-dialog__warn">{t('agent.credentialOnce')}</p>
        </div>
      </Dialog>
    )
  }

  // ── criar / nomeEmUso / editar ──
  const editing = existing !== undefined
  const colorLabelId = 'agent-dialog-color'
  return (
    <Dialog
      returnFocus={returnFocus}
      className="compose-dialog agent-dialog"
      title={editing ? t('agent.editTitle') : t('agent.createTitle')}
      onClose={guard}
      closeLabel={t('dialog.close')}
    >
      <form className="compose-dialog__form" onSubmit={submit} noValidate>
        <div className="compose-dialog__fields agent-dialog__body" inert={busy}>
          {!editing && (
            <p className="agent-dialog__intro">
              {operator ? t('agent.introOther', { name: operator.user.displayName }) : t('agent.intro')}
            </p>
          )}
          <div className="invite-person__field">
            <Field
              label={t('agent.fieldName')}
              htmlFor="agent-name"
              inputRef={nameRef}
              inputProps={{
                value: name,
                autoComplete: 'off',
                'aria-invalid': nameInUse,
                'aria-describedby': nameInUse ? 'agent-name-error' : undefined,
                onChange: (e) => {
                  setName(e.target.value)
                  setNameInUse(false)
                  setFailed(false)
                },
              }}
            />
            {nameInUse && (
              <p id="agent-name-error" className="compose-dialog__error">
                {t('agent.nameInUse')}
              </p>
            )}
          </div>
          <div className="ui-field">
            <span id={colorLabelId} className="ui-field__label">
              {t('agent.fieldColor')}
            </span>
            <ColorPicker value={color} onChange={setColor} labelId={colorLabelId} />
          </div>
          {!editing && operators && self && (
            <div className="agent-dialog__operator">
              <OperatorPicker
                candidates={operators}
                single
                chosen={operator ?? self}
                counts={{ status: 'idle' }}
                label={t('agent.fieldOperator')}
                chosenName={operator ? undefined : t('agent.operatorSelf', { name: operatorName ?? self.user.displayName })}
                onChoose={(person) => {
                  setOperator(person.self ? undefined : person)
                  setOperatorRefused(false)
                  setFailed(false)
                }}
              />
              {operatorRefused && (
                <p className="compose-dialog__error" role="alert">
                  {t('agent.operatorNotMember')}
                </p>
              )}
            </div>
          )}
          {own && (
            <div className="ui-field">
              <span id={`${ids}-conversations`} className="ui-field__label">
                {t('agent.conversations')}
              </span>
              {conversations.status === 'loading' && (
                <p className="agent-dialog__help" role="status">
                  {t('channel.loading')}
                </p>
              )}
              {conversations.status === 'failed' && (
                <div className="agent-dialog__conversations-failed">
                  <p className="compose-dialog__error" role="alert">
                    {t('agent.conversationsFailed')}
                  </p>
                  <button type="button" className="agent-dialog__alt" onClick={() => void load()}>
                    {t('timeline.retry')}
                  </button>
                </div>
              )}
              {conversations.status === 'ready' && conversations.list.length === 0 && (
                <p className="agent-dialog__help">{t('agent.conversationsEmpty')}</p>
              )}
              {conversations.status === 'ready' && conversations.list.length > 0 && (
                <ul className="agent-dialog__conversations" aria-labelledby={`${ids}-conversations`}>
                  {conversations.list.map((c, i) => (
                    <li key={c.id} className="agent-dialog__conversation">
                      <span id={`${ids}-conversation-${i}`} className="agent-dialog__conversation-name">
                        {conversationLabel(c)}
                      </span>
                      <button
                        ref={(el) => {
                          takeOutRefs.current[i] = el
                        }}
                        type="button"
                        className="agent-dialog__alt"
                        aria-describedby={`${ids}-conversation-${i}`}
                        onClick={() => {
                          setFailed(false)
                          setAgentBusy(false)
                          setStep({ kind: 'takeOut', conversation: c })
                        }}
                      >
                        {t('agent.takeOut')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {own && (
            <Button
              variant="secondary"
              className="agent-dialog__remove"
              onClick={() => {
                setFailed(false)
                setStep({ kind: 'remove' })
              }}
            >
              {t('agent.removeAgent')}
            </Button>
          )}
          {failed && (
            <p className="compose-dialog__error" role="alert">
              {t('agent.failed')}
            </p>
          )}
          {policyOff && (
            <p className="compose-dialog__error" role="alert">
              {t('agent.policyOff')}
            </p>
          )}
        </div>
        <div className="ui-dialog__footer">
          {editing && (
            <Button
              variant="secondary"
              className="agent-dialog__reissue"
              disabled={busy}
              onClick={() => {
                setFailed(false)
                setStep({ kind: 'reissue' })
              }}
            >
              {t('agent.reissueCredential')}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('agent.cancel')}
          </Button>
          <Button variant="fill" type="submit" disabled={busy || trimmed.length === 0 || nameInUse} aria-busy={busy || undefined}>
            {editing ? t('agent.save') : t('agent.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
