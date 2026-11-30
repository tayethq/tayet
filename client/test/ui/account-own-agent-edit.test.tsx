// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { AgentDialog, conversationLabel, takeOutTitle } from '../../src/ui/components/AgentDialog'
import { AccountSettings } from '../../src/ui/components/AccountSettings'
import type { OwnAgentLine, OwnAgentsRow } from '../../src/ui/useOwnAgents'
import {
  AgentBusyError,
  NotOperatorError,
  PeopleUnavailableError,
  type AgentConversation,
  type ChannelId,
  type Person,
  type User,
  type UserId,
} from '../../src/acl'
import { applyLocale } from '../../src/ui/i18n'
import { en } from '../../src/ui/i18n/en'
import { copy, fill } from '../support/copy'
import { fakeDevice } from '../support/device-fake'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'

// The operator's edit on the wide window (account-access.md §18.4 items 1 and 2, §22; ADR-120 Proposto dec. 10 and 15;
// PLANO-ADMIN §8.19 X2 to X8, X10): the label of each conversation, the Conversas block, the `tirar` confirm, "Remover
// agente", the reissue, and the row of "Seus agentes" that opens it. Fixtures with protocol-shaped ids on purpose: they
// never reach the DOM.

const uid = (s: string) => s as unknown as UserId
const cid = (s: string) => s as unknown as ChannelId
const ME = uid('@u-meeeeeeeeeee:tayet.local')
const BRUNO = uid('@u-bbbbbbbbbbbb:tayet.local')
const ANA = uid('@u-aaaaaaaaaaaa:tayet.local')
const REPORT: User = {
  id: uid('@a-aaaaaaaa2345:tayet.local'),
  displayName: 'Relatório diário',
  kind: 'agent',
  agentColor: 'argila',
  operatorName: 'Marina Alves',
}
const named = (id: string, name: string): AgentConversation => ({ id: cid(`!${id}:tayet.local`), kind: 'channel', name })
const DM_ME: AgentConversation = { id: cid('!dm:tayet.local'), kind: 'direct', members: [{ user: ME, name: 'Marina Alves', self: true }] }
const DM_BRUNO: AgentConversation = { id: cid('!dmb:tayet.local'), kind: 'direct', members: [{ user: BRUNO, name: 'Bruno', self: false }] }
const GROUP: AgentConversation = {
  id: cid('!g:tayet.local'),
  kind: 'group',
  members: [
    { user: BRUNO, name: 'Bruno', self: false },
    { user: ME, name: 'Marina Alves', self: true },
  ],
  others: 3,
}
const THREE = [named('a', 'Equipe Produto'), named('b', 'Fechamento do mês'), DM_ME]

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('X2: the label of a conversation, case by case', () => {
  const cases = (c: typeof copy | typeof en, intl: string) => {
    const list = (items: string[]) => new Intl.ListFormat(intl, { style: 'long', type: 'conjunction' }).format(items)
    return [
      ['a name, with no prefix', named('n', 'Fechamento do mês'), 'Fechamento do mês'],
      ['direct, with this person', DM_ME, c.agent.directWithYou],
      ['direct, with someone else', DM_BRUNO, fill(c.agent.directWith, { name: 'Bruno' })],
      [
        'a channel with no name and a single member',
        { id: cid('!c:tayet.local'), kind: 'channel', members: [{ user: ANA, name: 'Ana', self: false }] },
        fill(c.agent.directWith, { name: 'Ana' }),
      ],
      ['a group: this person first, as "Você", and `others` as one more item', GROUP, list([c.timeline.you, 'Bruno', fill(c.agent.conversationMore, { n: 3 })])],
      [
        'a channel with one member and more beyond the cut is not a direct message',
        { id: cid('!c:tayet.local'), kind: 'channel', members: [{ user: ANA, name: 'Ana', self: false }], others: 2 },
        list(['Ana', fill(c.agent.conversationMore, { n: 2 })]),
      ],
      [
        'a group without this person',
        { id: cid('!c:tayet.local'), kind: 'group', members: [{ user: ANA, name: 'Ana', self: false }, { user: BRUNO, name: 'Bruno', self: false }] },
        list(['Ana', 'Bruno']),
      ],
      ['no name and no members', { id: cid('!c:tayet.local'), kind: 'group', members: [] }, c.agent.conversationAlone],
      ['a direct message with nobody named', { id: cid('!c:tayet.local'), kind: 'direct' }, c.agent.conversationAlone],
    ] as Array<[string, AgentConversation, string]>
  }

  it.each(cases(copy, 'pt-BR'))('pt-BR: %s', (_name, conversation, expected) => {
    expect(conversationLabel(conversation)).toBe(expected)
  })

  it.each(cases(en, 'en'))('en: %s', (_name, conversation, expected) => {
    applyLocale('en')
    expect(conversationLabel(conversation)).toBe(expected)
  })

  it('X5: the confirm title, in both languages', () => {
    const agent = 'Relatório diário'
    expect(takeOutTitle(agent, named('n', 'Fechamento do mês'))).toBe(
      fill(copy.agent.takeOutTitle, { agent, conversation: 'Fechamento do mês' }),
    )
    expect(takeOutTitle(agent, DM_ME)).toBe(fill(copy.agent.takeOutDirectYouTitle, { agent }))
    expect(takeOutTitle(agent, DM_BRUNO)).toBe(fill(copy.agent.takeOutDirectTitle, { agent, name: 'Bruno' }))
    applyLocale('en')
    expect(takeOutTitle(agent, DM_BRUNO)).toBe(fill(en.agent.takeOutDirectTitle, { agent, name: 'Bruno' }))
    expect(takeOutTitle(agent, GROUP)).toBe(
      fill(en.agent.takeOutTitle, { agent, conversation: `${en.timeline.you}, Bruno, and ${fill(en.agent.conversationMore, { n: 3 })}` }),
    )
  })
})

type DialogProps = Partial<ComponentProps<typeof AgentDialog>>
function editOwn(props: DialogProps = {}) {
  const verbs = {
    onLoadConversations: vi.fn(async (): Promise<AgentConversation[]> => THREE),
    onTakeOut: vi.fn(async () => {}),
    onAgentsChanged: vi.fn(),
    onNotOperator: vi.fn(),
    onUpdate: vi.fn(async () => {}),
    onReissue: vi.fn(async () => ({ token: 'tok-new' })),
    onRemove: vi.fn(async () => {}),
    onClose: vi.fn(),
    ...props,
  }
  const ui = render(<AgentDialog mode={{ kind: 'editOwn', agent: REPORT }} onCreate={() => Promise.reject(new Error('unused'))} {...verbs} />)
  return { ui, ...verbs }
}
const list = () => document.querySelector<HTMLElement>('.agent-dialog__conversations')
const rows = () => [...(list()?.querySelectorAll<HTMLElement>('li') ?? [])]
const takeOutButtons = () => rows().map((r) => within(r).getByRole('button', { name: copy.agent.takeOut }))
const formDialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const nameField = () => document.querySelector<HTMLInputElement>('#agent-name')!

describe('AgentDialog, editarSeu (§18.4 item 1, X3)', () => {
  it('reads the conversations once on opening, with "Carregando…" meanwhile; the form, footer and order of the artboard', async () => {
    let answer!: (l: AgentConversation[]) => void
    const { onLoadConversations } = editOwn({ onLoadConversations: vi.fn(() => new Promise<AgentConversation[]>((r) => (answer = r))) })
    expect(onLoadConversations).toHaveBeenCalledWith(REPORT.id)
    expect(formDialog()!.textContent).toContain(copy.channel.loading)
    expect(within(formDialog()!).getByRole('status').textContent).toBe(copy.channel.loading)
    await act(async () => answer(THREE))
    expect(rows().map((r) => r.querySelector('.agent-dialog__conversation-name')!.textContent)).toEqual([
      'Equipe Produto',
      'Fechamento do mês',
      copy.agent.directWithYou,
    ])
    expect(onLoadConversations).toHaveBeenCalledTimes(1)
    const dialog = formDialog()!
    expect(within(dialog).getByRole('heading', { name: copy.agent.editTitle })).toBeTruthy()
    // Nome, Cor, Conversas, "Remover agente"; the footer of `editar`.
    const labels = [...dialog.querySelectorAll('.ui-field__label, label')].map((l) => l.textContent)
    expect(labels).toEqual([copy.agent.fieldName, copy.agent.fieldColor, copy.agent.conversations])
    const remove = within(dialog).getByRole('button', { name: copy.agent.removeAgent })
    expect(list()!.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const footer = [...dialog.querySelectorAll('.ui-dialog__footer button')].map((b) => b.textContent)
    expect(footer).toEqual([copy.agent.reissueCredential, copy.agent.cancel, copy.agent.save])
    expect(document.getElementById(list()!.getAttribute('aria-labelledby')!)!.textContent).toBe(copy.agent.conversations)
    expect(findProtocolLeaksInText(dialog.innerHTML)).toEqual([])
    expect(dialog.innerHTML).not.toContain('tayet.local')
  })

  it('a failed read: the error and "Tentar de novo", which reads again with "Carregando…"', async () => {
    const onLoadConversations = vi
      .fn<(a: UserId) => Promise<AgentConversation[]>>()
      .mockRejectedValueOnce(new PeopleUnavailableError())
      .mockResolvedValueOnce(THREE)
    editOwn({ onLoadConversations })
    await waitFor(() => expect(formDialog()!.textContent).toContain(copy.agent.conversationsFailed))
    expect(within(formDialog()!).getByRole('alert').textContent).toBe(copy.agent.conversationsFailed)
    expect(list()).toBeNull()
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.timeline.retry }))
    expect(formDialog()!.textContent).toContain(copy.channel.loading)
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(onLoadConversations).toHaveBeenCalledTimes(2)
  })

  it('empty: the sentence, no list', async () => {
    editOwn({ onLoadConversations: vi.fn(async () => []) })
    await waitFor(() => expect(formDialog()!.textContent).toContain(copy.agent.conversationsEmpty))
    expect(list()).toBeNull()
  })

  it('many: every row in the one list, which holds five rows at most and scrolls inside', async () => {
    editOwn({ onLoadConversations: vi.fn(async () => Array.from({ length: 7 }, (_, i) => named(`r${i}`, `Conversa ${i}`))) })
    await waitFor(() => expect(rows()).toHaveLength(7))
    const css = readFileSync('src/ui/styles.css', 'utf8')
    const rule = css.slice(css.indexOf('.agent-dialog__conversations {'), css.indexOf('}', css.indexOf('.agent-dialog__conversations {')))
    expect(rule).toContain('max-height: calc(5 * var(--density-cotidiano-row-height));')
    expect(rule).toContain('overflow-y: auto;')
    const row = css.slice(css.indexOf('.agent-dialog__conversation {'), css.indexOf('}', css.indexOf('.agent-dialog__conversation {')))
    expect(row).toContain('min-height: var(--density-cotidiano-row-height);')
  })

  it('X5: "Tirar desta conversa" → the confirm; success goes back with the name and colour as typed, the row gone, both lists read again', async () => {
    const onLoadConversations = vi
      .fn<(a: UserId) => Promise<AgentConversation[]>>()
      .mockResolvedValueOnce(THREE)
      .mockResolvedValueOnce([THREE[0]!, THREE[2]!])
    const { onTakeOut, onAgentsChanged, onUpdate } = editOwn({ onLoadConversations })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.change(nameField(), { target: { value: 'Relatório semanal' } })
    fireEvent.click(within(formDialog()!).getByRole('radio', { name: copy.agent.colors.malva }))
    fireEvent.click(takeOutButtons()[1]!)
    const confirm = confirmDialog()!
    expect(confirm.getAttribute('aria-label')).toBe(fill(copy.agent.takeOutTitle, { agent: 'Relatório diário', conversation: 'Fechamento do mês' }))
    expect(confirm.textContent).toContain(copy.agent.takeOutBody)
    expect(confirm.querySelector('.agent-dialog__dot--primary')).not.toBeNull()
    expect([...confirm.querySelectorAll('button')].map((b) => b.textContent)).toEqual([copy.agent.cancel, copy.agent.takeOutConfirm])
    await act(async () => fireEvent.click(within(confirm).getByRole('button', { name: copy.agent.takeOutConfirm })))
    expect(onTakeOut).toHaveBeenCalledWith(REPORT.id, THREE[1]!.id)
    expect(confirmDialog()).toBeNull()
    expect(nameField().value).toBe('Relatório semanal')
    expect(within(formDialog()!).getByRole('radio', { name: copy.agent.colors.malva }).getAttribute('aria-checked')).toBe('true')
    expect(rows().map((r) => r.querySelector('.agent-dialog__conversation-name')!.textContent)).toEqual(['Equipe Produto', copy.agent.directWithYou])
    // The focus is on the row that now stands where the one taken out was.
    expect(document.activeElement).toBe(takeOutButtons()[1])
    expect(onAgentsChanged).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onLoadConversations).toHaveBeenCalledTimes(2))
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('X5: the last row taken out → focus on the row above; the only row → the "Nome" field', async () => {
    editOwn({
      onLoadConversations: vi
        .fn<(a: UserId) => Promise<AgentConversation[]>>()
        .mockResolvedValueOnce([named('a', 'A'), named('b', 'B')])
        .mockResolvedValue([named('a', 'A')]),
    })
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(takeOutButtons()[1]!)
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.takeOutConfirm })))
    expect(document.activeElement).toBe(takeOutButtons()[0])
    cleanup()
    editOwn({
      onLoadConversations: vi
        .fn<(a: UserId) => Promise<AgentConversation[]>>()
        .mockResolvedValueOnce([named('a', 'A')])
        .mockResolvedValue([]),
    })
    await waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(takeOutButtons()[0]!)
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.takeOutConfirm })))
    expect(document.activeElement).toBe(nameField())
  })

  it('X5: while it runs the confirm does not close; Cancelar goes back to the form, the focus on that row', async () => {
    let finish!: () => void
    editOwn({ onTakeOut: vi.fn(() => new Promise<void>((r) => (finish = r))) })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(takeOutButtons()[2]!)
    expect(confirmDialog()!.getAttribute('aria-label')).toBe(fill(copy.agent.takeOutDirectYouTitle, { agent: 'Relatório diário' }))
    fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.takeOutConfirm }))
    const buttons = [...confirmDialog()!.querySelectorAll('button')]
    expect(buttons.every((b) => b.disabled)).toBe(true)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(confirmDialog()).not.toBeNull()
    await act(async () => finish())
    expect(confirmDialog()).toBeNull()
    cleanup()
    editOwn()
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(takeOutButtons()[1]!)
    fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.cancel }))
    expect(confirmDialog()).toBeNull()
    expect(rows()).toHaveLength(3)
    expect(document.activeElement).toBe(takeOutButtons()[1])
  })

  it('X5: AgentBusyError keeps the confirm open with its sentence and "Tirar" repeats; any other failure shows agent.failed', async () => {
    const onTakeOut = vi
      .fn<(a: UserId, c: ChannelId) => Promise<void>>()
      .mockRejectedValueOnce(new AgentBusyError())
      .mockRejectedValueOnce(new PeopleUnavailableError())
      .mockResolvedValueOnce(undefined)
    editOwn({ onTakeOut })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(takeOutButtons()[0]!)
    const tirar = () => within(confirmDialog()!).getByRole('button', { name: copy.agent.takeOutConfirm })
    await act(async () => fireEvent.click(tirar()))
    expect(within(confirmDialog()!).getByRole('alert').textContent).toBe(copy.agent.busy)
    await act(async () => fireEvent.click(tirar()))
    expect(within(confirmDialog()!).getByRole('alert').textContent).toBe(copy.agent.failed)
    await act(async () => fireEvent.click(tirar()))
    expect(onTakeOut).toHaveBeenCalledTimes(3)
    expect(confirmDialog()).toBeNull()
    // The form does not carry the confirm's error back.
    expect(within(formDialog()!).queryByRole('alert')).toBeNull()
  })

  it('X6: NotOperatorError on the read or on the exit → onNotOperator', async () => {
    const first = editOwn({ onLoadConversations: vi.fn(() => Promise.reject(new NotOperatorError())) })
    await waitFor(() => expect(first.onNotOperator).toHaveBeenCalledTimes(1))
    cleanup()
    const second = editOwn({ onTakeOut: vi.fn(() => Promise.reject(new NotOperatorError())) })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(takeOutButtons()[0]!)
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.takeOutConfirm })))
    expect(second.onNotOperator).toHaveBeenCalledTimes(1)
  })

  it('X7: "Remover agente" opens the confirm of today; Cancelar goes back to the edit; Remover removes and closes', async () => {
    const { onRemove, onClose } = editOwn()
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.removeAgent }))
    expect(confirmDialog()!.getAttribute('aria-label')).toBe(fill(copy.agent.removeTitle, { name: 'Relatório diário' }))
    expect(confirmDialog()!.textContent).toContain(fill(copy.agent.removeBody, { name: 'Relatório diário' }))
    fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.cancel }))
    expect(confirmDialog()).toBeNull()
    expect(within(formDialog()!).getByRole('heading', { name: copy.agent.editTitle })).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.removeAgent }))
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.remove })))
    expect(onRemove).toHaveBeenCalledWith(REPORT.id)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('X8: "Reemitir credencial" is the flow of today; "Concluir" closes', async () => {
    const { onReissue, onClose } = editOwn()
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.reissueCredential }))
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.reissue })))
    expect(onReissue).toHaveBeenCalledWith(REPORT.id)
    expect(within(formDialog()!).getByRole('heading', { name: copy.agent.reissuedTitle })).toBeTruthy()
    expect(document.querySelector('[data-agent-credential]')!.textContent).toBe('tok-new')
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.done }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('X10: the Admin edit (from ⋯) has no Conversas block and no "Remover agente", even for the operator', async () => {
    const person: Person = { user: REPORT, pending: false, self: false }
    const onLoadConversations = vi.fn(async () => THREE)
    render(
      <AgentDialog
        mode={{ kind: 'edit', agent: person }}
        onCreate={() => Promise.reject(new Error('unused'))}
        onUpdate={async () => {}}
        onReissue={async () => ({ token: 't' })}
        onRemove={async () => {}}
        onLoadConversations={onLoadConversations}
        onClose={() => {}}
      />,
    )
    await act(async () => {})
    expect(onLoadConversations).not.toHaveBeenCalled()
    expect(formDialog()!.textContent).not.toContain(copy.agent.conversations)
    expect(within(formDialog()!).queryByRole('button', { name: copy.agent.removeAgent })).toBeNull()
  })
})

// AccountSettings (X4, X5 to X8): the row of "Seus agentes" on the wide window, and the edit view.
const lines: OwnAgentLine[] = [
  { user: REPORT, conversations: 3, needsCredential: false },
  { user: { ...REPORT, id: uid('@a-bbbbbbbb2345:tayet.local'), displayName: 'Triagem' }, conversations: 0, needsCredential: true },
]
function agentsRow(over: Partial<OwnAgentsRow> = {}): OwnAgentsRow {
  return {
    agents: lines,
    watch: vi.fn(() => () => {}),
    reload: vi.fn(),
    onReissue: vi.fn(async () => ({ token: 'tok-new' })),
    onUpdate: vi.fn(async () => {}),
    onRemove: vi.fn(async () => {}),
    onLoadConversations: vi.fn(async () => THREE),
    onTakeOut: vi.fn(async () => {}),
    ...over,
  }
}
function account(agents: OwnAgentsRow, narrow = false) {
  const ui = render(
    <AccountSettings
      open
      accesses={[]}
      onLoadProfile={async () => ({ fullName: 'Marina' })}
      onSaveProfile={async () => {}}
      onSaveAvatar={async () => {}}
      onClearAvatar={async () => {}}
      onExportData={noExport}
      onReset={() => {}}
      onSignOut={() => {}}
      theme="light"
      onThemeChange={() => {}}
      language={idleLanguage}
      agents={agents}
      narrow={narrow}
      onClose={() => {}}
    />,
  )
  const entry = [...ui.container.ownerDocument.querySelectorAll<HTMLButtonElement>('.account-list__row')].find((b) =>
    b.textContent?.includes(copy.account.agents),
  )!
  fireEvent.click(entry)
  return ui
}
const agentList = () => document.querySelector<HTMLElement>(`[aria-label="${copy.account.agents}"][role="list"]`)
const agentItems = () => [...agentList()!.querySelectorAll<HTMLElement>(':scope > [role="listitem"]')]

describe('AccountSettings, the operator edit (X4 to X8)', () => {
  it('X4: on the wide window the row of an agent with a credential is a button with the chevron; the received one is not', () => {
    account(agentsRow())
    const [report, triage] = agentItems()
    const button = report!.querySelector('button.account-list__row')!
    expect(button.textContent).toContain('Relatório diário')
    expect(button.querySelector('.account-settings__access-entry-chevron')).not.toBeNull()
    expect(triage!.querySelector('button.account-list__row')).toBeNull()
    expect(within(triage!).getByRole('button', { name: copy.account.agentGenerate })).toBeTruthy()
  })

  // Z1 (PLANO-ADMIN §8.21) supersedes "on the narrow window the row still opens nothing": with a coarse pointer the row
  // opens the `agente` screen, not the edit (account-own-agent-narrow.test.tsx).
  it('X4, Z1: on the narrow window with a coarse pointer the row opens the `agente` screen, not the edit', () => {
    fakeDevice({ coarse: true })
    account(agentsRow(), true)
    const [report, triage] = agentItems()
    expect(triage!.querySelector('button')).toBeNull()
    fireEvent.click(report!.querySelector('button.account-list__row')!)
    expect(formDialog()).toBeNull()
    expect(document.querySelector(`.account-screen[aria-label="${copy.agent.label}"]`)).not.toBeNull()
  })

  it('X4, X5: the row opens the edit in place of the list; an exit re-reads "Seus agentes"; Cancelar goes back to the list, read again', async () => {
    const agents = agentsRow()
    account(agents)
    fireEvent.click(agentItems()[0]!.querySelector('button')!)
    expect(agentList()).toBeNull()
    expect(within(formDialog()!).getByRole('heading', { name: copy.agent.editTitle })).toBeTruthy()
    expect(nameField().value).toBe('Relatório diário')
    expect(agents.onLoadConversations).toHaveBeenCalledWith(REPORT.id)
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(takeOutButtons()[0]!)
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.takeOutConfirm })))
    expect(agents.onTakeOut).toHaveBeenCalledWith(REPORT.id, THREE[0]!.id)
    expect(agents.reload).toHaveBeenCalledTimes(1)
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.cancel }))
    expect(agentList()).not.toBeNull()
    expect(agents.reload).toHaveBeenCalledTimes(2)
  })

  it('X6: NotOperatorError closes the edit, back to "Seus agentes", read again', async () => {
    const agents = agentsRow({ onLoadConversations: vi.fn(() => Promise.reject(new NotOperatorError())) })
    account(agents)
    fireEvent.click(agentItems()[0]!.querySelector('button')!)
    await waitFor(() => expect(agentList()).not.toBeNull())
    expect(formDialog()?.querySelector('#agent-name') ?? null).toBeNull()
    expect(agents.reload).toHaveBeenCalledTimes(1)
  })

  it('X7: removed, the dialog closes and the list is read again; X8: after the new credential, back to the list', async () => {
    const agents = agentsRow()
    account(agents)
    fireEvent.click(agentItems()[0]!.querySelector('button')!)
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.removeAgent }))
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.remove })))
    expect(agents.onRemove).toHaveBeenCalledWith(REPORT.id)
    expect(agentList()).not.toBeNull()
    expect(agents.reload).toHaveBeenCalledTimes(1)
    fireEvent.click(agentItems()[0]!.querySelector('button')!)
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.reissueCredential }))
    await act(async () => fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.reissue })))
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.done }))
    expect(agentList()).not.toBeNull()
    expect(agents.reload).toHaveBeenCalledTimes(2)
  })

  it('X8 (T1): while the reissue runs, Esc closes neither the confirm nor "Sua conta"', async () => {
    let finish!: (v: { token: string }) => void
    const agents = agentsRow({ onReissue: vi.fn(() => new Promise<{ token: string }>((r) => (finish = r))) })
    account(agents)
    fireEvent.click(agentItems()[0]!.querySelector('button')!)
    fireEvent.click(within(formDialog()!).getByRole('button', { name: copy.agent.reissueCredential }))
    fireEvent.click(within(confirmDialog()!).getByRole('button', { name: copy.agent.reissue }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(confirmDialog()).not.toBeNull()
    await act(async () => finish({ token: 'tok-new' }))
    expect(document.querySelector('[data-agent-credential]')!.textContent).toBe('tok-new')
  })
})
