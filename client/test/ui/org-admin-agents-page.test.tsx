// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import { OrgAdmin } from '../../src/ui/components/OrgAdmin'
import { AgentDialog } from '../../src/ui/components/AgentDialog'
import { NameInUseError, NotMemberError, PeopleUnavailableError } from '../../src/acl'
import type { AgentColor, AgentPolicy, NewAgent, OrgAccess, OrgAgent, Person, UserId } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'

// The Admin's "Agentes" and the create's Operator field, subslice 2b-2 (organization-admin.md §8.3 items 5 and 6;
// account-access.md §18.4 item 4; ADR-120 Proposto; PLANO-ADMIN §8.16, B5–B7 and N4–N7): the navigation, the policy
// switch in its three outcomes, the list (full, empty under each policy, without the org read), "(você)", the
// orphan, the empty operator cell, the two menus, and the Operator field with N4 and N5.

const uid = (s: string): UserId => s as unknown as UserId
const member = (name: string, over: Partial<Pick<Person, 'pending' | 'self'>> & { guest?: boolean } = {}): Person => ({
  user: { id: uid(`@u-${name.split(' ')[0]!.toLowerCase().padEnd(12, 'x')}:tayet.local`), displayName: name, kind: over.guest ? 'guest' : 'member' },
  email: `${name.split(' ')[0]!.toLowerCase()}@vega.com`,
  pending: over.pending ?? false,
  self: over.self ?? false,
})
const agent = (name: string, n: number, color: AgentColor = 'malva', operatorName?: string): Person => ({
  user: { id: uid(`@a-agent${n}xxxxxx:tayet.local`), displayName: name, kind: 'agent', agentColor: color, operatorName },
  pending: false,
  self: false,
})

const MARINA = member('Marina Alves', { self: true })
const PAULA = member('Paula Reis')
const RAFAEL = member('Rafael Souza')
const HELENA = member('Helena Dias')
const LUCIA = member('Lúcia Ferraz', { pending: true })
const VERA = member('Vera Campos', { guest: true })
const TRI = agent('Triagem de pedidos', 1, 'salvia', 'Paula Reis')
const REL = agent('Relatório diário', 2, 'argila', 'Marina Alves')
const CON = agent('Conciliação bancária', 3, 'ocre')
const COB = agent('Cobrança', 4, 'areia', 'Rafael Souza')
const GHOST = agent('Agenda da equipe', 5, 'ardosia')
const people = [MARINA, PAULA, RAFAEL, HELENA, LUCIA, VERA, TRI, REL, CON, COB, GHOST]
// GHOST's operator is someone the list does not hold (a name that does not resolve: N7).
const orgAgents = (): OrgAgent[] => [
  { agent: TRI.user.id, operator: PAULA.user.id, conversations: 2, orphan: false },
  { agent: REL.user.id, operator: MARINA.user.id, conversations: 6, orphan: false },
  { agent: CON.user.id, conversations: 1, orphan: true },
  { agent: COB.user.id, operator: RAFAEL.user.id, conversations: 1, orphan: false },
  { agent: GHOST.user.id, operator: uid('@u-goneeeeeeeee:tayet.local'), conversations: 3, orphan: false },
]
const access = (): OrgAccess => ({ admins: [MARINA.user.id], withoutAccess: [] })

// The shell with the policy held as the ACL would: setAgentPolicy reports the value on the 200.
function mount(props: Partial<ComponentProps<typeof OrgAdmin>> & { write?: (p: AgentPolicy) => Promise<void>; start?: AgentPolicy } = {}) {
  const { write = async () => {}, start = 'members', ...rest } = props
  const onGetOrgAgents = vi.fn(async () => orgAgents())
  const onCreateAgent = vi.fn(async (): Promise<NewAgent> => ({ userId: TRI.user.id, token: 'tok' }))
  const writes: AgentPolicy[] = []
  function Shell() {
    const [policy, setPolicy] = useState<AgentPolicy>(start)
    return (
      <OrgAdmin
        people={people}
        inviteChannels={[]}
        displayName="Marina Alves"
        onBack={() => {}}
        onGetOrgAccess={async () => access()}
        onSetOrgAdmin={async () => {}}
        onInvitePerson={async () => ({ user: PAULA.user, failedChannels: [] })}
        onRemovePerson={async () => {}}
        onGetOrgAgents={onGetOrgAgents}
        onPreviewAgentTransfer={async () => ({ stays: 1, leaves: 0 })}
        onTransferAgent={async () => ({ stays: 1, leaves: 0 })}
        onCreateAgent={onCreateAgent}
        onUpdateAgent={async () => {}}
        onReissueAgent={async () => ({ token: 'x' })}
        onRemoveAgent={async () => {}}
        agentPolicy={policy}
        onSetAgentPolicy={async (p) => {
          writes.push(p)
          await write(p)
          setPolicy(p)
        }}
        {...rest}
      />
    )
  }
  const ui = render(<Shell />)
  const nav = ui.getByRole('navigation', { name: copy.admin.nav })
  fireEvent.click(within(nav).getByRole('button', { name: copy.admin.agents }))
  return { ui, onGetOrgAgents, onCreateAgent, writes }
}

afterEach(cleanup)

const table = (ui: ReturnType<typeof render>) => ui.getByRole('table', { name: copy.admin.agents })
const rows = (ui: ReturnType<typeof render>) => within(table(ui)).getAllByRole('row').slice(1)
const cells = (ui: ReturnType<typeof render>, name: string) => {
  const row = rows(ui).find((r) => r.querySelector('.admin-people__name')?.textContent === name)!
  return within(row).getAllByRole('cell').map((c) => c.textContent)
}
const switchOf = (ui: ReturnType<typeof render>) => ui.getByRole('switch', { name: copy.admin.policyLabel })
const read = async (ui: ReturnType<typeof render>) => waitFor(() => expect(cells(ui, CON.user.displayName)[1]).toBe(copy.admin.orphan))
const menuItems = (ui: ReturnType<typeof render>) =>
  within(ui.getByRole('menu')).getAllByRole('menuitem').map((i) => i.firstElementChild?.textContent)

describe('the navigation and the header (§8.3 items 5 and 6)', () => {
  it('"Agentes" after "Pessoas", current; the title, the subtitle and "Adicionar agente" as the main button', async () => {
    const { ui } = mount()
    const nav = ui.getByRole('navigation', { name: copy.admin.nav })
    const items = within(nav).getAllByRole('button')
    expect(items.map((b) => b.textContent)).toEqual([copy.admin.overview, copy.people.title, copy.admin.agents])
    expect(items.map((b) => b.getAttribute('aria-current'))).toEqual([null, null, 'page'])
    expect(ui.getByRole('heading', { level: 2 }).textContent).toBe(copy.admin.agents)
    expect(ui.getByText(copy.admin.agentsSubtitle)).toBeTruthy()
    expect(ui.getByRole('button', { name: copy.agent.add }).getAttribute('data-variant')).toBe('fill')
    await read(ui)
    expect(findProtocolLeaksInText(ui.container.innerHTML)).toEqual([])
  })

  it('"Adicionar agente" stays on Pessoas too (B6)', () => {
    const { ui } = mount()
    fireEvent.click(within(ui.getByRole('navigation', { name: copy.admin.nav })).getByRole('button', { name: copy.people.title }))
    expect(ui.getByRole('button', { name: copy.agent.add })).toBeTruthy()
  })
})

describe('the policy switch (B5, N6)', () => {
  it('reads the policy: on with members, off with admins, with the card text of each', () => {
    const on = mount()
    expect(switchOf(on.ui).getAttribute('aria-checked')).toBe('true')
    expect(on.ui.getByText(copy.admin.policyOn)).toBeTruthy()
    cleanup()
    const off = mount({ start: 'admins' })
    expect(switchOf(off.ui).getAttribute('aria-checked')).toBe('false')
    expect(off.ui.getByText(copy.admin.policyOff)).toBeTruthy()
  })

  it('a 200: busy while it runs (a second click does nothing), then it moves and the text follows', async () => {
    let release = (): void => {}
    const { ui, writes } = mount({ write: () => new Promise<void>((r) => (release = r)) })
    fireEvent.click(switchOf(ui))
    expect(switchOf(ui).getAttribute('aria-busy')).toBe('true')
    expect(switchOf(ui).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(switchOf(ui))
    expect(writes).toEqual(['admins'])
    await act(async () => release())
    expect(switchOf(ui).getAttribute('aria-checked')).toBe('false')
    expect(switchOf(ui).hasAttribute('aria-busy')).toBe(false)
    expect(ui.getByText(copy.admin.policyOff)).toBeTruthy()
    fireEvent.click(switchOf(ui))
    await act(async () => release())
    expect(switchOf(ui).getAttribute('aria-checked')).toBe('true')
    expect(writes).toEqual(['admins', 'members'])
  })

  it('a failure: it stays where it was, the error under the card, and the next click repeats and clears it', async () => {
    let fail = true
    const { ui, writes } = mount({
      write: async () => {
        if (fail) throw new PeopleUnavailableError()
      },
    })
    fireEvent.click(switchOf(ui))
    const alert = await ui.findByRole('alert')
    // S9 (PLANO-ADMIN §8.17): a key of its own, with the same text.
    expect(alert.textContent).toBe(copy.admin.policyFailed)
    expect(copy.admin.policyFailed).toBe(copy.newConversation.failed)
    expect(switchOf(ui).getAttribute('aria-checked')).toBe('true')
    expect(switchOf(ui).hasAttribute('aria-busy')).toBe(false)
    fail = false
    fireEvent.click(switchOf(ui))
    await waitFor(() => expect(switchOf(ui).getAttribute('aria-checked')).toBe('false'))
    expect(ui.queryByRole('alert')).toBeNull()
    expect(writes).toEqual(['admins', 'admins'])
  })
})

describe('the list (B6, B7, N7)', () => {
  it('the agents of the list in name order, with the operator, "(você)", the orphan mark, the empty cell and the conversations', async () => {
    const { ui } = mount()
    await read(ui)
    expect(rows(ui).map((r) => r.querySelector('.admin-people__name')?.textContent)).toEqual([
      'Agenda da equipe',
      'Cobrança',
      'Conciliação bancária',
      'Relatório diário',
      'Triagem de pedidos',
    ])
    const headers = within(table(ui)).getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual([copy.admin.colAgent, copy.admin.colOperator, copy.admin.colConversations, copy.admin.colActions])
    expect(cells(ui, 'Relatório diário').slice(1, 3)).toEqual([
      fill(copy.admin.self, { name: 'Marina Alves' }),
      fill(copy.admin.inConversations.other, { n: 6 }),
    ])
    expect(cells(ui, 'Cobrança').slice(1, 3)).toEqual(['Rafael Souza', fill(copy.admin.inConversations.one, { n: 1 })])
    expect(cells(ui, 'Conciliação bancária')[1]).toBe(copy.admin.orphan)
    expect(cells(ui, 'Agenda da equipe').slice(1, 3)).toEqual(['', fill(copy.admin.inConversations.other, { n: 3 })])
  })

  it('the org read failing: the agents without "em {n} conversas" and without the mark (B7)', async () => {
    const onGetOrgAgents = vi.fn(async (): Promise<OrgAgent[]> => {
      throw new PeopleUnavailableError()
    })
    const { ui } = mount({ onGetOrgAgents })
    await waitFor(() => expect(onGetOrgAgents).toHaveBeenCalled())
    expect(rows(ui)).toHaveLength(5)
    expect(cells(ui, 'Conciliação bancária').slice(1, 3)).toEqual(['', ''])
    expect(cells(ui, 'Cobrança').slice(1, 3)).toEqual(['Rafael Souza', ''])
    expect(ui.queryByText(copy.admin.orphan)).toBeNull()
  })

  it.each([
    ['members', 'agentsEmptyOn'],
    ['admins', 'agentsEmptyOff'],
  ] as const)('empty with the policy %s: the two lines of the empty list', (start, key) => {
    const { ui } = mount({ start, people: [MARINA, PAULA] })
    expect(ui.queryByRole('table', { name: copy.admin.agents })).toBeNull()
    expect(ui.getByText(copy.admin.agentsEmpty)).toBeTruthy()
    expect(ui.getByText(copy.admin[key])).toBeTruthy()
  })

  it('the ⋯ of an agent with an operator and of the orphan: the menus of Pessoas, opening the same dialogs', async () => {
    const { ui } = mount()
    await read(ui)
    fireEvent.click(ui.getByRole('button', { name: fill(copy.admin.actionsFor, { name: 'Cobrança' }) }))
    expect(menuItems(ui)).toEqual([copy.agent.edit, copy.admin.transfer, copy.agent.remove])
    fireEvent.click(within(ui.getByRole('menu')).getByRole('menuitem', { name: copy.admin.transfer }))
    expect(within(ui.getByRole('alertdialog')).getByText(fill(copy.admin.transferTitle, { name: 'Cobrança' }))).toBeTruthy()
    fireEvent.click(within(ui.getByRole('alertdialog')).getByRole('button', { name: copy.account.cancel }))
    fireEvent.click(ui.getByRole('button', { name: fill(copy.admin.actionsFor, { name: 'Conciliação bancária' }) }))
    expect(menuItems(ui)).toEqual([copy.admin.transfer, copy.agent.remove])
    fireEvent.click(within(ui.getByRole('menu')).getByRole('menuitem', { name: copy.agent.remove }))
    expect(within(ui.getByRole('alertdialog')).getByText(fill(copy.agent.removeTitle, { name: 'Conciliação bancária' }))).toBeTruthy()
  })
})

describe('the Operator field of the Admin\'s create (§18.4 item 4; N4, N5)', () => {
  const field = (ui: ReturnType<typeof render>) => within(ui.getByRole('dialog')).getByRole('combobox', { name: copy.agent.fieldOperator })
  const open = (ui: ReturnType<typeof render>) => fireEvent.click(ui.getByRole('button', { name: copy.agent.add }))
  const pick = (ui: ReturnType<typeof render>, name: string) => {
    fireEvent.focus(field(ui))
    fireEvent.mouseDown(within(ui.getByRole('listbox', { name: copy.admin.transferPeople })).getByText(name))
  }
  const create = (ui: ReturnType<typeof render>) => {
    fireEvent.change(within(ui.getByRole('dialog')).getByLabelText(copy.agent.fieldName), { target: { value: 'Triagem de pedidos' } })
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: copy.agent.create }))
  }

  it('born in "Você ({nome})" with the avatar, after Cor; the set is members not pending, with name and email', () => {
    const { ui } = mount()
    open(ui)
    const dialog = ui.getByRole('dialog')
    const labels = [...dialog.querySelectorAll('.ui-field__label, .operator-picker__label')].map((l) => l.textContent)
    expect(labels).toEqual([copy.agent.fieldName, copy.agent.fieldColor, copy.agent.fieldOperator])
    expect((field(ui) as HTMLInputElement).value).toBe(fill(copy.agent.operatorSelf, { name: 'Marina Alves' }))
    expect(dialog.querySelector('.operator-picker__field .ui-avatar')).toBeTruthy()
    expect(within(dialog).getByText(copy.agent.intro)).toBeTruthy()
    fireEvent.focus(field(ui))
    const options = within(ui.getByRole('listbox', { name: copy.admin.transferPeople })).getAllByRole('option')
    expect(options.map((o) => o.querySelector('span span')?.textContent)).toEqual(['Helena Dias', 'Marina Alves', 'Paula Reis', 'Rafael Souza'])
    expect(within(options[0]!).getByText('helena@vega.com')).toBeTruthy()
  })

  it('itself: the create sends no operator and shows the credential', async () => {
    const { ui, onCreateAgent } = mount()
    open(ui)
    create(ui)
    await waitFor(() => expect(ui.getByText(copy.agent.createdTitle)).toBeTruthy())
    expect(onCreateAgent).toHaveBeenCalledWith('Triagem de pedidos', 'areia')
  })

  it('someone else: the help names them, the create carries them and the dialog closes with no credential', async () => {
    const onCreateAgent = vi.fn(async (): Promise<NewAgent> => ({ userId: TRI.user.id }))
    const { ui } = mount({ onCreateAgent })
    open(ui)
    pick(ui, 'Paula Reis')
    expect((field(ui) as HTMLInputElement).value).toBe('Paula Reis')
    expect(within(ui.getByRole('dialog')).getByText(fill(copy.agent.introOther, { name: 'Paula Reis' }))).toBeTruthy()
    create(ui)
    await waitFor(() => expect(ui.queryByRole('dialog')).toBeNull())
    expect(onCreateAgent).toHaveBeenCalledWith('Triagem de pedidos', 'areia', PAULA.user.id)
    expect(ui.queryByText(copy.agent.createdTitle)).toBeNull()
    expect(ui.container.querySelector('[data-agent-credential]')).toBeNull()
  })

  it('N5: refused as an operator, the dialog stays with the error under the field; another person clears it', async () => {
    const onCreateAgent = vi.fn(async (): Promise<NewAgent> => {
      throw new NotMemberError()
    })
    const { ui } = mount({ onCreateAgent })
    open(ui)
    pick(ui, 'Paula Reis')
    create(ui)
    const alert = await within(ui.getByRole('dialog')).findByRole('alert')
    expect(alert.textContent).toBe(copy.agent.operatorNotMember)
    expect(alert.closest('.agent-dialog__operator')).toBeTruthy()
    pick(ui, 'Helena Dias')
    expect(within(ui.getByRole('dialog')).queryByRole('alert')).toBeNull()
  })

  it('name in use and a network failure stay as before', async () => {
    let error: Error = new NameInUseError()
    const onCreateAgent = vi.fn(async (): Promise<NewAgent> => {
      throw error
    })
    const { ui } = mount({ onCreateAgent })
    open(ui)
    pick(ui, 'Paula Reis')
    create(ui)
    await waitFor(() => expect(within(ui.getByRole('dialog')).getByText(copy.agent.nameInUse)).toBeTruthy())
    error = new PeopleUnavailableError()
    fireEvent.change(within(ui.getByRole('dialog')).getByLabelText(copy.agent.fieldName), { target: { value: 'Outro' } })
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: copy.agent.create }))
    await waitFor(() => expect(within(ui.getByRole('dialog')).getByRole('alert').textContent).toBe(copy.agent.failed))
  })
})

describe('the create outside the Admin (account-access.md §11.2)', () => {
  it('no Operator field, and the credential as before', async () => {
    const onCreate = vi.fn(async (): Promise<NewAgent> => ({ userId: TRI.user.id, token: 'tok' }))
    const ui = render(
      <AgentDialog
        mode={{ kind: 'create' }}
        operatorName="Marina Alves"
        onCreate={onCreate}
        onUpdate={async () => {}}
        onReissue={async () => ({ token: 'x' })}
        onRemove={async () => {}}
        onClose={() => {}}
      />,
    )
    expect(ui.queryByRole('combobox')).toBeNull()
    expect(ui.queryByText(copy.agent.fieldOperator)).toBeNull()
    fireEvent.change(ui.getByLabelText(copy.agent.fieldName), { target: { value: 'R' } })
    fireEvent.click(ui.getByRole('button', { name: copy.agent.create }))
    await waitFor(() => expect(ui.getByText(copy.agent.createdTitle)).toBeTruthy())
    expect(onCreate).toHaveBeenCalledWith('R', 'areia')
  })
})
