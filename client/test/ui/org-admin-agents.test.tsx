// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { OrgAdmin } from '../../src/ui/components/OrgAdmin'
import { OperatesAgentsError, PeopleUnavailableError } from '../../src/acl'
import type { AgentTransferCounts, OrgAccess, OrgAgent, Person, UserId } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'

// Agents in the Admin, subslice 2a-2 (organization-admin.md §8.3 items 1 to 4; ADR-120 Proposto; PLANO-ADMIN
// P4, P5, P6, Q2): the orphan mark and the two menus, the remove confirm with the agents' choice (the four
// values of the `destino` Tweak), the transfer dialogs and the read of the agents.

const uid = (s: string): UserId => s as unknown as UserId
const member = (name: string, over: Partial<Pick<Person, 'pending' | 'self'>> & { guest?: boolean } = {}): Person => ({
  user: { id: uid(`@u-${name.split(' ')[0]!.toLowerCase().padEnd(12, 'x')}:tayet.local`), displayName: name, kind: over.guest ? 'guest' : 'member' },
  email: `${name.split(' ')[0]!.toLowerCase()}@vega.com`,
  pending: over.pending ?? false,
  self: over.self ?? false,
})
const agent = (name: string, n: number, operatorName?: string): Person => ({
  user: { id: uid(`@a-agent${n}xxxxxx:tayet.local`), displayName: name, kind: 'agent', agentColor: 'malva', operatorName },
  pending: false,
  self: false,
})

const MARINA = member('Marina Alves', { self: true })
const PAULA = member('Paula Reis')
const RAFAEL = member('Rafael Souza')
const HELENA = member('Helena Dias')
const BRUNA = member('Bruna Lima')
const LUCIA = member('Lúcia Ferraz', { pending: true })
const VERA = member('Vera Campos', { guest: true })
const REL = agent('Relatório diário', 1, 'Paula Reis')
const CON = agent('Conciliação bancária', 2)
const R1 = agent('Agenda', 3, 'Rafael Souza')
const R2 = agent('Backup', 4, 'Rafael Souza')
const R3 = agent('Cobrança', 5, 'Rafael Souza')
const R4 = agent('Despesas', 6, 'Rafael Souza')
const everyone = [MARINA, PAULA, RAFAEL, HELENA, BRUNA, LUCIA, VERA, REL, CON, R1, R2, R3, R4]

const orgAgents = (over: OrgAgent[] = []): OrgAgent[] => [
  { agent: REL.user.id, operator: PAULA.user.id, conversations: 6, orphan: false },
  { agent: CON.user.id, conversations: 4, orphan: true },
  ...[R1, R2, R3, R4].map((a) => ({ agent: a.user.id, operator: RAFAEL.user.id, conversations: 2, orphan: false })),
  ...over,
]
const access = (): OrgAccess => ({ admins: [MARINA.user.id], withoutAccess: [] })

function mount(props: Partial<ComponentProps<typeof OrgAdmin>> = {}) {
  const onGetOrgAgents = vi.fn(async () => orgAgents())
  const onPreviewAgentTransfer = vi.fn(async (): Promise<AgentTransferCounts> => ({ stays: 2, leaves: 1 }))
  const onTransferAgent = vi.fn(async (): Promise<AgentTransferCounts> => ({ stays: 2, leaves: 1 }))
  const onRemovePerson = vi.fn(async () => {})
  const all = { onGetOrgAgents, onPreviewAgentTransfer, onTransferAgent, onRemovePerson, ...props }
  const ui = render(
    <OrgAdmin
      people={everyone}
      inviteChannels={[]}
      onBack={() => {}}
      onGetOrgAccess={async () => access()}
      onSetOrgAdmin={async () => {}}
      onInvitePerson={async () => ({ user: BRUNA.user, failedChannels: [] })}
      onCreateAgent={async () => ({ userId: REL.user.id, token: 'x' })}
      onUpdateAgent={async () => {}}
      onReissueAgent={async () => ({ token: 'x' })}
      onRemoveAgent={async () => {}}
      {...all}
    />,
  )
  fireEvent.click(within(ui.getByRole('navigation', { name: copy.admin.nav })).getByRole('button', { name: copy.people.title }))
  return { ui, ...all }
}

afterEach(cleanup)

const rowOf = (ui: ReturnType<typeof render>, name: string) =>
  within(ui.getByRole('table', { name: copy.people.title }))
    .getAllByRole('row')
    .find((r) => r.querySelector('.admin-people__name')?.textContent?.startsWith(name))!
const openMenu = (ui: ReturnType<typeof render>, name: string) =>
  fireEvent.click(ui.getByRole('button', { name: fill(copy.admin.actionsFor, { name }) }))
const menuItems = (ui: ReturnType<typeof render>) =>
  within(ui.getByRole('menu')).getAllByRole('menuitem').map((i) => i.firstElementChild?.textContent)
const agentsRead = async (ui: ReturnType<typeof render>) =>
  waitFor(() => expect(within(rowOf(ui, CON.user.displayName)).queryByText(copy.admin.orphan)).toBeTruthy())
const dialog = (ui: ReturnType<typeof render>) => ui.getByRole('alertdialog')
const action = (ui: ReturnType<typeof render>, name: string) => within(dialog(ui)).getByRole('button', { name })
const combobox = (ui: ReturnType<typeof render>) => within(dialog(ui)).getByRole('combobox', { name: copy.admin.transferTo })
const optionNames = (ui: ReturnType<typeof render>) =>
  within(ui.getByRole('listbox', { name: copy.admin.transferPeople }))
    .getAllByRole('option')
    .map((o) => o.querySelector('span span')?.textContent)
const choose = (ui: ReturnType<typeof render>, name: string) => {
  fireEvent.focus(combobox(ui))
  fireEvent.mouseDown(within(ui.getByRole('listbox')).getByText(name))
}
const removeConfirm = async (ui: ReturnType<typeof render>, who: Person) => {
  await agentsRead(ui)
  openMenu(ui, who.user.displayName)
  fireEvent.click(within(ui.getByRole('menu')).getByRole('menuitem', { name: copy.admin.removeFromOrg }))
}
const radio = (ui: ReturnType<typeof render>, name: string) => within(dialog(ui)).getByRole('radio', { name: new RegExp(`^${name}`) })

it('returns to the agent menu in Agentes after stepping out of a confirmation', async () => {
  const { ui } = mount()
  await agentsRead(ui)
  fireEvent.click(within(ui.getByRole('navigation', { name: copy.admin.nav })).getByRole('button', { name: copy.admin.agents }))
  const opener = ui.getByRole('button', { name: fill(copy.admin.actionsFor, { name: REL.user.displayName }) })
  opener.focus()
  fireEvent.keyDown(opener, { key: 'ArrowDown' })
  fireEvent.click(ui.getByRole('menuitem', { name: copy.agent.edit }))
  fireEvent.click(ui.getByRole('button', { name: copy.agent.reissueCredential }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(ui.getByRole('button', { name: copy.agent.reissueCredential })).toBeTruthy()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(opener))
})

describe('the agents read and the marks (§8.3 item 4)', () => {
  it('read on opening Pessoas and again on every people.changed (a new list)', async () => {
    const { ui, onGetOrgAgents } = mount()
    await agentsRead(ui)
    expect(onGetOrgAgents).toHaveBeenCalledTimes(1)
    ui.rerender(
      <OrgAdmin
        people={[...everyone]}
        inviteChannels={[]}
        onBack={() => {}}
        onGetOrgAccess={async () => access()}
        onSetOrgAdmin={async () => {}}
        onInvitePerson={async () => ({ user: BRUNA.user, failedChannels: [] })}
        onRemovePerson={async () => {}}
        onGetOrgAgents={onGetOrgAgents}
      />,
    )
    await waitFor(() => expect(onGetOrgAgents).toHaveBeenCalledTimes(2))
  })

  it('the orphan: "Sem operador" in Situação, the meta, and the reduced menu; with an operator, Editar · Transferir · Remover', async () => {
    const { ui } = mount()
    await agentsRead(ui)
    const row = rowOf(ui, CON.user.displayName)
    expect(row.querySelector('.admin-people__flag')?.textContent).toBe(copy.admin.orphan)
    expect(within(row).getByText(copy.admin.orphanMeta)).toBeTruthy()
    openMenu(ui, CON.user.displayName)
    expect(menuItems(ui)).toEqual([copy.admin.transfer, copy.agent.remove])
    expect(ui.getByRole('menu').querySelectorAll('[role="separator"]')).toHaveLength(1)
    openMenu(ui, CON.user.displayName)
    openMenu(ui, REL.user.displayName)
    expect(menuItems(ui)).toEqual([copy.agent.edit, copy.admin.transfer, copy.agent.remove])
    expect(within(rowOf(ui, REL.user.displayName)).queryByText(copy.admin.orphan)).toBeNull()
    expect(findProtocolLeaksInText(ui.container.innerHTML)).toEqual([])
  })

  it('before the read lands, and when it fails, no mark and no "Transferir" (nothing guessed)', async () => {
    let fail: (e: unknown) => void = () => {}
    const { ui } = mount({ onGetOrgAgents: vi.fn(() => new Promise<OrgAgent[]>((_, reject) => (fail = reject))) })
    expect(within(rowOf(ui, CON.user.displayName)).queryByText(copy.admin.orphan)).toBeNull()
    openMenu(ui, CON.user.displayName)
    expect(menuItems(ui)).toEqual([copy.agent.edit, copy.agent.remove])
    fail(new PeopleUnavailableError())
    await new Promise((r) => setTimeout(r, 0))
    expect(within(rowOf(ui, CON.user.displayName)).queryByText(copy.admin.orphan)).toBeNull()
    expect(menuItems(ui)).toEqual([copy.agent.edit, copy.agent.remove])
  })
})

describe('the remove confirm with agents (§8.3 item 1, G1\')', () => {
  it('a person without agents keeps today\'s confirm, with no radios and no choice in the call', async () => {
    const { ui, onRemovePerson } = mount()
    await removeConfirm(ui, BRUNA)
    expect(within(dialog(ui)).queryByRole('radiogroup')).toBeNull()
    fireEvent.click(action(ui, copy.people.remove))
    await waitFor(() => expect(onRemovePerson).toHaveBeenCalledWith(BRUNA.user.id))
  })

  it('one agent: the singular question, the list and hints; "Remover junto" (default) removes with the agents', async () => {
    const { ui, onRemovePerson, onGetOrgAgents } = mount()
    await removeConfirm(ui, PAULA)
    const d = dialog(ui)
    expect(within(d).getByText(fill(copy.admin.agentsQuestionOne, { first: 'Paula' }))).toBeTruthy()
    const list = within(d).getByRole('list', { name: fill(copy.admin.agentsOf, { name: PAULA.user.displayName }) })
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([REL.user.displayName])
    expect(within(d).getByRole('radiogroup')).toBeTruthy()
    expect((radio(ui, copy.admin.removeAlong) as HTMLInputElement).checked).toBe(true)
    expect(within(d).getByText(copy.admin.removeAlongHintOne)).toBeTruthy()
    expect(within(d).getByText(copy.admin.transferAlongHintOne)).toBeTruthy()
    fireEvent.click(action(ui, copy.people.remove))
    await waitFor(() => expect(onRemovePerson).toHaveBeenCalledWith(PAULA.user.id, { kind: 'remove' }))
    await waitFor(() => expect(ui.queryByRole('alertdialog')).toBeNull())
    expect(onGetOrgAgents).toHaveBeenCalledTimes(2)
  })

  it('two agents: the plural question and hints', async () => {
    const two = orgAgents().map((a) => (a.agent === R3.user.id || a.agent === R4.user.id ? { ...a, operator: HELENA.user.id } : a))
    const { ui } = mount({ onGetOrgAgents: vi.fn(async () => two) })
    await removeConfirm(ui, RAFAEL)
    expect(within(dialog(ui)).getByText(fill(copy.admin.agentsQuestionMany, { n: 2, first: 'Rafael' }))).toBeTruthy()
    expect(within(dialog(ui)).getByText(copy.admin.removeAlongHintMany)).toBeTruthy()
    expect(within(dialog(ui)).getAllByRole('listitem')).toHaveLength(2)
  })

  it('four agents: three names, then "e mais 1"', async () => {
    const { ui } = mount()
    await removeConfirm(ui, RAFAEL)
    const items = within(dialog(ui)).getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual([R1.user.displayName, R2.user.displayName, R3.user.displayName, fill(copy.admin.andMore, { n: 1 })])
  })

  it('destino: transferirSemPessoa → "Remover e transferir", aria-disabled, nothing called', async () => {
    const { ui, onRemovePerson } = mount()
    await removeConfirm(ui, RAFAEL)
    fireEvent.click(radio(ui, copy.admin.transferAlong))
    const commit = action(ui, copy.admin.removeAndTransfer)
    expect(commit.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(commit)
    expect(onRemovePerson).not.toHaveBeenCalled()
    // Back to "Remover junto": the action is "Remover" again and the picker leaves.
    fireEvent.click(radio(ui, copy.admin.removeAlong))
    expect(action(ui, copy.people.remove).getAttribute('aria-disabled')).toBeNull()
    expect(within(dialog(ui)).queryByRole('combobox')).toBeNull()
  })

  it('destino: transferirSeletor → the known set, without the one leaving, guests, pending and agents', async () => {
    const { ui } = mount()
    await removeConfirm(ui, RAFAEL)
    fireEvent.click(radio(ui, copy.admin.transferAlong))
    expect(combobox(ui).getAttribute('placeholder')).toBe(copy.admin.transferPlaceholder)
    fireEvent.focus(combobox(ui))
    expect(combobox(ui).getAttribute('aria-expanded')).toBe('true')
    expect(optionNames(ui)).toEqual(['Bruna Lima', 'Helena Dias', 'Marina Alves', 'Paula Reis'])
    fireEvent.change(combobox(ui), { target: { value: 'hel' } })
    expect(optionNames(ui)).toEqual(['Helena Dias'])
  })

  it('destino: transferirEscolhido → the summed previews (Q2: disabled until they land), then remove and transfer', async () => {
    const answers: Array<(c: AgentTransferCounts) => void> = []
    const onPreviewAgentTransfer = vi.fn(() => new Promise<AgentTransferCounts>((resolve) => answers.push(resolve)))
    const { ui, onRemovePerson } = mount({ onPreviewAgentTransfer })
    await removeConfirm(ui, RAFAEL)
    fireEvent.click(radio(ui, copy.admin.transferAlong))
    choose(ui, 'Helena Dias')
    expect(onPreviewAgentTransfer).toHaveBeenCalledTimes(4)
    expect(onPreviewAgentTransfer.mock.calls.map((c) => (c as unknown[])[1])).toEqual(Array(4).fill(HELENA.user.id))
    expect(action(ui, copy.admin.removeAndTransfer).getAttribute('aria-disabled')).toBe('true')
    answers.forEach((resolve, i) => resolve({ stays: i + 1, leaves: 1 }))
    const counts = fill(copy.admin.transferCountsMany, { n: 10, name: 'Helena Dias', m: 4 })
    await waitFor(() => expect(within(dialog(ui)).getByText(counts)).toBeTruthy())
    expect(within(dialog(ui)).getByText(fill(copy.admin.transferNoteMany, { name: 'Helena Dias' }))).toBeTruthy()
    expect(action(ui, copy.admin.removeAndTransfer).getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(action(ui, copy.admin.removeAndTransfer))
    await waitFor(() => expect(onRemovePerson).toHaveBeenCalledWith(RAFAEL.user.id, { kind: 'transfer', to: HELENA.user.id }))
  })

  it('P4: one preview fails → no lines, the error under the picker, the action disabled; picking again repeats', async () => {
    let calls = 0
    const onPreviewAgentTransfer = vi.fn(async (): Promise<AgentTransferCounts> => {
      calls += 1
      if (calls === 2) throw new PeopleUnavailableError()
      return { stays: 1, leaves: 1 }
    })
    const { ui } = mount({ onPreviewAgentTransfer })
    await removeConfirm(ui, RAFAEL)
    fireEvent.click(radio(ui, copy.admin.transferAlong))
    choose(ui, 'Helena Dias')
    const picker = dialog(ui).querySelector('.operator-picker')!
    await waitFor(() => expect(within(picker as HTMLElement).getByRole('alert').textContent).toBe(copy.newConversation.failed))
    expect(within(dialog(ui)).queryByText(/conversas em que/)).toBeNull()
    expect(action(ui, copy.admin.removeAndTransfer).getAttribute('aria-disabled')).toBe('true')
    choose(ui, 'Helena Dias')
    await waitFor(() => expect(within(dialog(ui)).getByText(fill(copy.admin.transferCountsMany, { n: 4, name: 'Helena Dias', m: 4 }))).toBeTruthy())
    expect(within(dialog(ui)).queryByRole('alert')).toBeNull()
  })

  it('P5: OperatesAgentsError keeps the confirm open with the error and reads the agents again', async () => {
    const onRemovePerson = vi.fn(async () => {
      throw new OperatesAgentsError()
    })
    const { ui, onGetOrgAgents } = mount({ onRemovePerson })
    await removeConfirm(ui, PAULA)
    fireEvent.click(action(ui, copy.people.remove))
    await waitFor(() => expect(within(dialog(ui)).getByRole('alert').textContent).toBe(copy.newConversation.failed))
    expect(onGetOrgAgents).toHaveBeenCalledTimes(2)
    expect(action(ui, copy.people.remove)).toBeTruthy()
  })
})

describe('the transfer dialogs (§8.3 item 2, G3\', G2; P6)', () => {
  const openTransfer = async (ui: ReturnType<typeof render>, who: Person) => {
    await agentsRead(ui)
    openMenu(ui, who.user.displayName)
    fireEvent.click(within(ui.getByRole('menu')).getByRole('menuitem', { name: copy.admin.transfer }))
  }

  it('transferir: copy, the card, the picker without the current operator; disabled until the numbers land', async () => {
    const { ui, onTransferAgent } = mount()
    await openTransfer(ui, REL)
    const d = dialog(ui)
    expect(d.getAttribute('aria-label')).toBe(fill(copy.admin.transferTitle, { name: REL.user.displayName }))
    expect(within(d).getByText(copy.admin.transferBody)).toBeTruthy()
    expect(within(d).getByText(fill(copy.agent.operatedBy, { name: 'Paula Reis' }))).toBeTruthy()
    expect(action(ui, copy.admin.transfer).getAttribute('aria-disabled')).toBe('true')
    fireEvent.focus(combobox(ui))
    expect(optionNames(ui)).toEqual(['Bruna Lima', 'Helena Dias', 'Marina Alves', 'Rafael Souza'])
    choose(ui, 'Helena Dias')
    await waitFor(() => expect(within(d).getByText(fill(copy.admin.transferCountsOne, { n: 2, name: 'Helena Dias', m: 1 }))).toBeTruthy())
    expect(within(d).getByText(fill(copy.admin.transferNoteOne, { name: 'Helena Dias' }))).toBeTruthy()
    fireEvent.click(action(ui, copy.admin.transfer))
    await waitFor(() => expect(onTransferAgent).toHaveBeenCalledWith(REL.user.id, HELENA.user.id))
    await waitFor(() => expect(ui.queryByRole('alertdialog')).toBeNull())
  })

  it('transferirOrfao: the orphan body and "Sem operador" on the card; everyone of the known set is offered', async () => {
    const { ui } = mount()
    await openTransfer(ui, CON)
    expect(within(dialog(ui)).getByText(copy.admin.transferOrphanBody)).toBeTruthy()
    expect(within(dialog(ui)).getByText(copy.admin.orphan)).toBeTruthy()
    fireEvent.focus(combobox(ui))
    expect(optionNames(ui)).toEqual(['Bruna Lima', 'Helena Dias', 'Marina Alves', 'Paula Reis', 'Rafael Souza'])
  })

  it('Q2 + P4 in the transfer dialog: a failed preview hides the lines, shows the error, keeps it disabled', async () => {
    const onPreviewAgentTransfer = vi.fn(async (): Promise<AgentTransferCounts> => {
      throw new PeopleUnavailableError()
    })
    const { ui, onTransferAgent } = mount({ onPreviewAgentTransfer })
    await openTransfer(ui, REL)
    choose(ui, 'Helena Dias')
    await waitFor(() => expect(within(dialog(ui)).getByRole('alert').textContent).toBe(copy.newConversation.failed))
    fireEvent.click(action(ui, copy.admin.transfer))
    expect(onTransferAgent).not.toHaveBeenCalled()
    expect(action(ui, copy.admin.transfer).getAttribute('aria-disabled')).toBe('true')
  })

  it('R2: an operator without a readable name leaves the card with the agent\'s name alone (no "Sem operador")', async () => {
    const NAMELESS = agent('Sem nome legível', 7)
    const rows = [...orgAgents(), { agent: NAMELESS.user.id, operator: PAULA.user.id, conversations: 1, orphan: false }]
    const { ui } = mount({ people: [...everyone, NAMELESS], onGetOrgAgents: vi.fn(async () => rows) })
    await openTransfer(ui, NAMELESS)
    const card = dialog(ui).querySelector('.org-admin__agents--card') as HTMLElement
    expect(card.textContent).toBe(NAMELESS.user.displayName)
    expect(within(card).queryByText(copy.admin.orphan)).toBeNull()
  })

  it('R1: the arrows keep the active option in view inside the list, past its visible height', async () => {
    const many = Array.from({ length: 12 }, (_, i) => member(`Pessoa ${String.fromCharCode(65 + i)}${i}`))
    const { ui } = mount({ people: [...everyone, ...many] })
    await openTransfer(ui, REL)
    fireEvent.focus(combobox(ui))
    const list = ui.getByRole('listbox', { name: copy.admin.transferPeople })
    const options = within(list).getAllByRole('option')
    expect(options.length).toBeGreaterThan(8)
    // jsdom has no layout: a 240 list of 50 rows.
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 240 })
    options.forEach((o, i) => {
      Object.defineProperty(o, 'offsetTop', { configurable: true, value: i * 50 })
      Object.defineProperty(o, 'offsetHeight', { configurable: true, value: 50 })
    })
    for (let i = 0; i < 6; i++) fireEvent.keyDown(combobox(ui), { key: 'ArrowDown' })
    expect(combobox(ui).getAttribute('aria-activedescendant')).toBe(options[6]!.id)
    expect(options[6]!.getAttribute('aria-selected')).toBe('true')
    expect(list.scrollTop).toBe(6 * 50 + 50 - 240)
    for (let i = 0; i < 6; i++) fireEvent.keyDown(combobox(ui), { key: 'ArrowUp' })
    expect(list.scrollTop).toBe(0)
  })

  it('P6: a failed transfer keeps the dialog open with the error; repeating works and closes it', async () => {
    let first = true
    const onTransferAgent = vi.fn(async (): Promise<AgentTransferCounts> => {
      if (first) {
        first = false
        throw new PeopleUnavailableError()
      }
      return { stays: 2, leaves: 1 }
    })
    const { ui, onGetOrgAgents } = mount({ onTransferAgent })
    await openTransfer(ui, REL)
    choose(ui, 'Helena Dias')
    await waitFor(() => expect(action(ui, copy.admin.transfer).getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(action(ui, copy.admin.transfer))
    await waitFor(() => expect(within(dialog(ui)).getByRole('alert').textContent).toBe(copy.newConversation.failed))
    fireEvent.click(action(ui, copy.admin.transfer))
    await waitFor(() => expect(ui.queryByRole('alertdialog')).toBeNull())
    expect(onTransferAgent).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(onGetOrgAgents).toHaveBeenCalledTimes(2))
  })
})
