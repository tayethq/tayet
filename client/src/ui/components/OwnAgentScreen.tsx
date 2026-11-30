import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AgentBusyError, NotOperatorError } from '@tayet/client'
import type { AgentConversation, ChannelId, User, UserId } from '@tayet/client'
import { BottomSheet, Button } from '../primitives'
import { AccountScreen } from './AccountScreen'
import { AgentAvatar, agentColorOf } from './AgentAvatar'
import { conversationLabel, takeOutTitle } from './AgentDialog'
import { t } from '../i18n'

// The sheet over the `agente` screen (account-access.md §18.5 item 4; PLANO-ADMIN §8.21 Z4): taking the agent out of one
// conversation, or removing it.
export type OwnAgentSheet = { kind: 'takeOut'; conversation: AgentConversation } | { kind: 'remove' }

type Conversations = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; list: AgentConversation[] }

// The `agente` screen of the narrow window with a coarse pointer (account-access.md §18.5 item 3; PLANO-ADMIN §8.21 Z3,
// Z4): who the agent is, its conversations with "Tirar" on each, the line that sends name, colour and credential to the
// computer, and "Remover agente". The list has no ceiling: the screen scrolls. The sheet is one entry of the stack of
// its own (Z7), so "Sua conta" decides when it is open; this screen draws it and runs its verb. A session that no longer
// operates the agent goes back to "Seus agentes" (X6).
export function OwnAgentScreen({
  agent,
  sheet,
  onSheet,
  onSheetClose,
  onBack,
  onLoadConversations,
  onTakeOut,
  onRemove,
  onAgentsChanged,
  onRemoved,
  onNotOperator,
  onBusyChange,
}: {
  agent: User
  sheet?: OwnAgentSheet
  onSheet: (sheet: OwnAgentSheet) => void
  onSheetClose: () => void
  onBack: () => void
  onLoadConversations: (agent: UserId) => Promise<AgentConversation[]>
  onTakeOut: (agent: UserId, conversation: ChannelId) => Promise<void>
  onRemove: (agent: UserId) => Promise<void>
  onAgentsChanged: () => void
  onRemoved: () => void
  onNotOperator: () => void
  onBusyChange: (busy: boolean) => void
}) {
  const ids = useId()
  const [conversations, setConversations] = useState<Conversations>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)
  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange(false), [onBusyChange])

  // Read when the screen opens, again by "Tentar de novo" (with "Carregando…") and after an exit (quietly, the list kept
  // in place). A later read wins over an earlier one still in flight.
  const reads = useRef(0)
  const load = async (quiet = false) => {
    const mine = ++reads.current
    if (!quiet) setConversations({ status: 'loading' })
    try {
      const list = await onLoadConversations(agent.id)
      if (mine === reads.current) setConversations({ status: 'ready', list })
    } catch (error) {
      if (mine !== reads.current) return
      if (error instanceof NotOperatorError) onNotOperator()
      else if (!quiet) setConversations({ status: 'failed' })
    }
  }
  useEffect(() => {
    void load()
    return () => {
      reads.current++
    }
    // Once, when the screen opens.
  }, [])

  // After an exit the focus goes to the "Tirar" of the row that now stands where the one taken out was (the one above
  // when it was the last), or to the screen's back when the list is empty. It waits for the sheet to be gone.
  const bodyRef = useRef<HTMLDivElement>(null)
  const takeOutRefs = useRef<Array<HTMLButtonElement | null>>([])
  const focusRow = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (sheet || focusRow.current === undefined || conversations.status !== 'ready') return
    const row = focusRow.current
    focusRow.current = undefined
    const count = conversations.list.length
    if (count === 0) bodyRef.current?.closest('.account-screen')?.querySelector<HTMLElement>('.ui-screen-header__back')?.focus()
    else takeOutRefs.current[Math.min(row, count - 1)]?.focus()
  }, [sheet, conversations])

  // Where the focus goes back when the sheet closes without its verb: the control that opened it (a click does not
  // focus a button in Safari, so it is named, not read from the focus).
  const returnTo = useRef<HTMLElement | null>(null)
  const open = (next: OwnAgentSheet, from: HTMLElement | null) => {
    returnTo.current = from
    setFailed(false)
    setAgentBusy(false)
    onSheet(next)
  }
  const close = () => {
    if (busy) return
    setFailed(false)
    setAgentBusy(false)
    onSheetClose()
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setFailed(false)
    setAgentBusy(false)
    try {
      await action()
    } catch (error) {
      if (error instanceof NotOperatorError) onNotOperator()
      else if (error instanceof AgentBusyError) setAgentBusy(true)
      else setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const confirm = () => {
    if (busy || !sheet) return
    if (sheet.kind === 'remove') {
      void run(async () => {
        await onRemove(agent.id)
        onRemoved()
      })
      return
    }
    const target = sheet.conversation
    void run(async () => {
      await onTakeOut(agent.id, target.id)
      const list = conversations.status === 'ready' ? conversations.list : []
      focusRow.current = Math.max(
        0,
        list.findIndex((c) => c.id === target.id),
      )
      setConversations({ status: 'ready', list: list.filter((c) => c.id !== target.id) })
      onSheetClose()
      onAgentsChanged()
      void load(true)
    })
  }

  return (
    <>
      <AccountScreen title={t('agent.label')} onBack={onBack}>
        <div ref={bodyRef} className="account-settings account-settings--agent">
          <div className="own-agent__who">
            <AgentAvatar color={agentColorOf(agent) ?? 'areia'} />
            <span className="own-agent__who-text">
              <span className="own-agent__name">{agent.displayName}</span>
              <span className="own-agent__role">{t('agent.youOperate')}</span>
            </span>
          </div>
          <section className="account-settings__group">
            <h3 id={`${ids}-conversations`} className="account-settings__section-title">
              {t('agent.conversations')}
            </h3>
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
              <ul className="account-list own-agent__conversations" aria-labelledby={`${ids}-conversations`}>
                {conversations.list.map((c, i) => (
                  <li key={c.id} className="account-list__item own-agent__conversation">
                    <span id={`${ids}-conversation-${i}`} className="own-agent__conversation-name">
                      {conversationLabel(c)}
                    </span>
                    <button
                      ref={(el) => {
                        takeOutRefs.current[i] = el
                      }}
                      type="button"
                      className="own-agent__take-out"
                      aria-describedby={`${ids}-conversation-${i}`}
                      onClick={(e) => open({ kind: 'takeOut', conversation: c }, e.currentTarget)}
                    >
                      {t('agent.takeOutConfirm')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <hr className="account-settings__divider" />
          <p className="account-settings__desktop-only">
            <span className="account-settings__access-entry-label">{t('agent.nameColorCredential')}</span>
            <span className="account-settings__access-entry-summary">{t('dataExport.desktopOnly')}</span>
          </p>
          <Button variant="secondary" className="own-agent__remove" onClick={(e) => open({ kind: 'remove' }, e.currentTarget)}>
            {t('agent.removeAgent')}
          </Button>
        </div>
      </AccountScreen>
      {sheet && (
        <AgentSheet
          key={sheet.kind === 'remove' ? 'remove' : sheet.conversation.id}
          title={
            sheet.kind === 'remove'
              ? t('agent.removeTitle', { name: agent.displayName })
              : takeOutTitle(agent.displayName, sheet.conversation)
          }
          body={sheet.kind === 'remove' ? t('agent.removeBody', { name: agent.displayName }) : t('agent.takeOutBody')}
          removing={sheet.kind === 'remove'}
          busy={busy}
          returnFocus={returnTo.current}
          error={agentBusy ? t('agent.busy') : failed ? t('agent.failed') : undefined}
          onConfirm={confirm}
          onClose={close}
        />
      )}
    </>
  )
}

// The confirm as a bottom sheet (workspace.md §23.9), in the reset sheet's layout: the title with its dot (accent to
// take out, danger to remove), the body, the error, the action and "Cancelar". While the verb runs neither closes; the
// first focus is "Cancelar", never the action.
function AgentSheet({
  title,
  body,
  removing,
  busy,
  returnFocus,
  error,
  onConfirm,
  onClose,
}: {
  title: string
  body: string
  removing: boolean
  busy: boolean
  returnFocus: HTMLElement | null
  error?: string
  onConfirm: () => void
  onClose: () => void
}) {
  const panel = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    panel.current?.querySelector<HTMLElement>('[data-first-focus]')?.focus()
  }, [])
  return (
    <BottomSheet role="alertdialog" ariaLabel={title} onClose={onClose} returnFocus={returnFocus} padding="form" panelRef={panel}>
      <div className="reset-sheet">
        <h2 className="reset-sheet__title">
          <span
            className={removing ? 'account-settings__confirm-dot' : 'account-settings__confirm-dot agent-dialog__dot--primary'}
            aria-hidden="true"
          />
          {title}
        </h2>
        <p className="reset-sheet__text">{body}</p>
        {error && (
          <p className="compose-dialog__error" role="alert">
            {error}
          </p>
        )}
        <div className="reset-sheet__actions">
          <Button
            variant={removing ? 'danger-fill' : 'fill'}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            onClick={onConfirm}
          >
            {removing ? t('agent.remove') : t('agent.takeOutConfirm')}
          </Button>
          <Button variant="secondary" data-first-focus="" aria-disabled={busy || undefined} onClick={onClose}>
            {t('agent.cancel')}
          </Button>
        </div>
      </div>
    </BottomSheet>
  )
}
