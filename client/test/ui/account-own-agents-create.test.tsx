// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { AccountSettings } from '../../src/ui/components/AccountSettings'
import type { OwnAgentLine, OwnAgentsRow } from '../../src/ui/useOwnAgents'
import { AgentPolicyError, NameInUseError, PeopleUnavailableError } from '../../src/acl'
import type { AgentPolicy, NewAgent, User, UserId } from '../../src/acl'
import { applyLocale } from '../../src/ui/i18n'
import { en } from '../../src/ui/i18n/en'
import { copy, fill } from '../support/copy'
import { fakeDevice } from '../support/device-fake'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'

// "Seus agentes" complete (account-access.md §18.3 items 5 to 8, §18.5 item 2; ADR-120 Proposto dec. 1 and 2;
// PLANO-ADMIN §8.17 S1, S3, S4, S6, S10): who may create (the admin always, anyone else with the policy at `members`),
// the row's summary with and without agents, the sub-screen in its four states, the change that comes by the sync, and
// the member's create with no operator field.

const uid = (s: string) => s as unknown as UserId
const agent = (id: string, name: string): User => ({
  id: uid(`@${id}:tayet.local`),
  displayName: name,
  kind: 'agent',
  agentColor: 'argila',
  operatorName: 'Marina Alves',
})
const REPORT = agent('a-aaaaaaaa2345', 'Relatório diário')
const SUPPORT = agent('a-bbbbbbbb2345', 'Resumo do suporte')
const one: OwnAgentLine[] = [{ user: REPORT, conversations: 6, needsCredential: false }]
const two: OwnAgentLine[] = [...one, { user: SUPPORT, conversations: 1, needsCredential: false }]

function row(agents: OwnAgentLine[]): OwnAgentsRow {
  return {
    agents,
    watch: vi.fn(() => () => {}),
    reload: vi.fn(),
    onReissue: vi.fn(async () => ({ token: 'tok' })),
    onUpdate: vi.fn(async () => {}),
    onRemove: vi.fn(async () => {}),
    onLoadConversations: vi.fn(async () => []),
    onTakeOut: vi.fn(async () => {}),
  }
}

type Props = Partial<ComponentProps<typeof AccountSettings>>
function element(props: Props) {
  return (
    <AccountSettings
      open
      accesses={[]}
      displayName="Marina Alves"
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
      onClose={() => {}}
      {...props}
    />
  )
}
const account = (props: Props) => render(element(props))

const entry = (root: HTMLElement, label: string = copy.account.agents) =>
  [...root.querySelectorAll<HTMLButtonElement>('.account-list__row')].find(
    (b) => b.querySelector('.account-settings__access-entry-label')?.textContent === label,
  )
const summary = (root: HTMLElement, label?: string) => entry(root, label)!.querySelector('.account-settings__access-entry-text')!.lastElementChild!.textContent
const surface = (root: HTMLElement) =>
  root.ownerDocument.querySelector<HTMLElement>('.account-settings--agents')!
const addButton = (root: HTMLElement) =>
  [...surface(root).querySelectorAll('button')].find((b) => b.textContent === copy.account.agentsCreate)

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// The narrow window here has a coarse pointer: with a fine one it follows the wide window (PLANO-ADMIN §8.21 Z2;
// account-own-agent-narrow.test.tsx).
describe.each([
  ['wide', false],
  ['narrow, coarse pointer', true],
] as const)('the row in "Sua conta", %s', (_name, narrow) => {
  beforeEach(() => void (narrow && fakeDevice({ coarse: true })))
  it('S6: "1 agente" / "{n} agentes" with agents, whoever may create', () => {
    for (const agentPolicy of ['members', 'admins'] as const) {
      const { container } = account({ agents: row(one), agentPolicy, narrow })
      expect(summary(container)).toBe(fill(copy.account.agentsCount.one, { n: 1 }))
      cleanup()
      const many = account({ agents: row(two), agentPolicy, narrow })
      expect(summary(many.container)).toBe(fill(copy.account.agentsCount.other, { n: 2 }))
      cleanup()
    }
  })

  it('S10: no agents and creating on, the invitation (the computer on the narrow window)', () => {
    const { container } = account({ agents: row([]), agentPolicy: 'members', narrow })
    expect(summary(container)).toBe(narrow ? copy.account.agentsInviteOnComputer : copy.account.agentsInvite)
    expect(entry(container)!.querySelector('.account-agents__flag')).toBeNull()
  })

  it('§18.3 item 8: no agents and creating off, no row', () => {
    expect(entry(account({ agents: row([]), agentPolicy: 'admins', narrow }).container)).toBeUndefined()
  })

  it('S1: the admin with the policy at `admins` still sees the invitation', () => {
    const { container } = account({ agents: row([]), agentPolicy: 'admins', orgAdmin: true, narrow })
    expect(summary(container)).toBe(narrow ? copy.account.agentsInviteOnComputer : copy.account.agentsInvite)
  })
})

describe('the sub-screen, wide', () => {
  const open = (props: Props) => {
    const view = account({ onCreateAgent: vi.fn(), ...props })
    fireEvent.click(entry(view.container)!)
    return view
  }

  it('list: the agents and "+ Criar agente" under them; no sentence of creating off', () => {
    const { container } = open({ agents: row(two), agentPolicy: 'members' })
    const list = surface(container).querySelector('[role="list"]')!
    expect(list.nextElementSibling).toBe(addButton(container))
    expect(surface(container).textContent).not.toContain(copy.account.agentsCreationOff)
    expect(surface(container).querySelector('.account-agents__text')).toBeNull()
  })

  it('empty: the text of §18.3 item 6 and "+ Criar agente"', () => {
    const { container } = open({ agents: row([]), agentPolicy: 'members' })
    expect(surface(container).querySelector('[role="list"]')).toBeNull()
    const text = surface(container).querySelector('.account-agents__text')!
    expect(text.textContent).toBe(copy.account.agentsEmpty)
    expect(text.nextElementSibling).toBe(addButton(container))
  })

  it('off, with agents: the list and the sentence of §18.3 item 7, no "+ Criar agente"', () => {
    const { container } = open({ agents: row(two), agentPolicy: 'admins' })
    expect(surface(container).querySelector('[role="list"]')).not.toBeNull()
    expect(addButton(container)).toBeUndefined()
    expect(surface(container).querySelector('.account-agents__text--off')!.textContent).toBe(copy.account.agentsCreationOff)
  })

  it('S1: the admin with the policy off sees "+ Criar agente" and never the sentence', () => {
    const { container } = open({ agents: row(two), agentPolicy: 'admins', orgAdmin: true })
    expect(addButton(container)).toBeTruthy()
    expect(surface(container).textContent).not.toContain(copy.account.agentsCreationOff)
  })

  it('the policy changing by the sync shows or hides "+ Criar agente" with the sub-screen open', () => {
    const props: Props = { agents: row(two), agentPolicy: 'members', onCreateAgent: vi.fn() }
    const view = account(props)
    fireEvent.click(entry(view.container)!)
    expect(addButton(view.container)).toBeTruthy()
    view.rerender(element({ ...props, agentPolicy: 'admins' }))
    expect(addButton(view.container)).toBeUndefined()
    expect(surface(view.container).textContent).toContain(copy.account.agentsCreationOff)
    view.rerender(element({ ...props, agentPolicy: 'members' }))
    expect(addButton(view.container)).toBeTruthy()
    expect(surface(view.container).textContent).not.toContain(copy.account.agentsCreationOff)
  })

  it('P1: no protocol shape in any state', () => {
    for (const agentPolicy of ['members', 'admins'] as const) {
      for (const agents of [two, []]) {
        const { container } = open({ agents: row(agents), agentPolicy, orgAdmin: agents.length === 0 })
        expect(findProtocolLeaksInText(surface(container).innerHTML)).toEqual([])
        cleanup()
      }
    }
  })
})

describe('the sub-screen, narrow, coarse pointer', () => {
  beforeEach(() => void fakeDevice({ coarse: true }))
  const open = (props: Props) => {
    const view = account({ narrow: true, onCreateAgent: vi.fn(), ...props })
    fireEvent.click(entry(view.container)!)
    return view
  }
  const createLine = (root: HTMLElement) => surface(root).querySelector<HTMLElement>('.account-settings__desktop-only')

  it('"Criar agente" with "Disponível no computador", with no action, in place of "+ Criar agente"', () => {
    const { container } = open({ agents: row(two), agentPolicy: 'members' })
    expect(addButton(container)).toBeUndefined()
    const line = createLine(container)!
    expect(line.textContent).toBe(`${copy.agent.create}${copy.dataExport.desktopOnly}`)
    expect(line.closest('button')).toBeNull()
    expect(line.querySelector('button')).toBeNull()
  })

  it('empty and off: the same texts as the wide window', () => {
    const empty = open({ agents: row([]), agentPolicy: 'members' })
    expect(surface(empty.container).querySelector('.account-agents__text')!.textContent).toBe(copy.account.agentsEmpty)
    expect(createLine(empty.container)).not.toBeNull()
    cleanup()
    const off = open({ agents: row(two), agentPolicy: 'admins' })
    expect(createLine(off.container)).toBeNull()
    expect(surface(off.container).querySelector('.account-agents__text--off')!.textContent).toBe(copy.account.agentsCreationOff)
  })
})

describe('the member creates (S3, S4)', () => {
  const dialog = () => document.querySelector<HTMLElement>('.agent-dialog')!
  const submit = () => within(dialog()).getByRole('button', { name: copy.agent.create })
  function start(onCreateAgent: (name: string, color: never) => Promise<NewAgent>, agentPolicy: AgentPolicy = 'members') {
    const agents = row(two)
    const view = account({ agents, agentPolicy, onCreateAgent: vi.fn(onCreateAgent) as never })
    fireEvent.click(entry(view.container)!)
    fireEvent.click(addButton(view.container)!)
    fireEvent.change(within(dialog()).getByRole('textbox', { name: copy.agent.fieldName }), { target: { value: 'Triagem' } })
    return { view, agents }
  }

  it('S3: "+ Criar agente" opens the create step with no operator field; the credential shows; "Concluir" reads the list again', async () => {
    const onCreate = vi.fn(async () => ({ userId: uid('@a-new:tayet.local'), token: 'tok-created' }))
    const { view, agents } = start(onCreate)
    expect(within(dialog()).getByRole('heading').textContent).toBe(copy.agent.createTitle)
    expect(within(dialog()).queryByText(copy.agent.fieldOperator)).toBeNull()
    expect(dialog().querySelector('.agent-dialog__intro')!.textContent).toBe(copy.agent.intro)
    fireEvent.click(submit())
    await waitFor(() => expect(dialog().querySelector('[data-agent-credential]')).not.toBeNull())
    // Who creates operates: no operator travels.
    expect(onCreate).toHaveBeenCalledWith('Triagem', 'areia')
    expect(onCreate.mock.calls[0]).toHaveLength(2)
    expect(within(dialog()).getByRole('heading').textContent).toBe(copy.agent.createdTitle)
    expect(dialog().textContent).toContain(fill(copy.agent.operatedBy, { name: 'Marina Alves' }))
    expect(dialog().querySelector('[data-agent-credential]')!.textContent).toBe('tok-created')
    fireEvent.click(within(dialog()).getByRole('button', { name: copy.agent.done }))
    expect(agents.reload).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.agent-dialog')).toBeNull()
    expect(surface(view.container)).not.toBeNull()
  })

  it('cancel goes back to "Seus agentes"', () => {
    const { view } = start(async () => ({ userId: uid('@x:t'), token: 't' }))
    fireEvent.click(within(dialog()).getByRole('button', { name: copy.agent.cancel }))
    expect(document.querySelector('.agent-dialog')).toBeNull()
    expect(surface(view.container)).not.toBeNull()
  })

  it('S4: the policy refuses — the dialog stays open with the error under the form, and "Criar agente" repeats', async () => {
    let refuse = true
    const onCreate = vi.fn(async (): Promise<NewAgent> => {
      if (refuse) throw new AgentPolicyError()
      return { userId: uid('@a-new:tayet.local'), token: 'tok-2' }
    })
    start(onCreate)
    fireEvent.click(submit())
    const alert = await within(dialog()).findByRole('alert')
    expect(alert.textContent).toBe(copy.agent.policyOff)
    expect(alert.closest('form')).not.toBeNull()
    expect(submit().hasAttribute('disabled')).toBe(false)
    expect(within(dialog()).queryByText(copy.agent.failed)).toBeNull()
    refuse = false
    fireEvent.click(submit())
    await waitFor(() => expect(dialog().querySelector('[data-agent-credential]')).not.toBeNull())
    expect(onCreate).toHaveBeenCalledTimes(2)
  })

  it('S4 while the sync turned the policy off: the dialog stays open', async () => {
    const props: Props = { agents: row(two), agentPolicy: 'members', onCreateAgent: vi.fn(async () => Promise.reject(new AgentPolicyError())) }
    const view = account(props)
    fireEvent.click(entry(view.container)!)
    fireEvent.click(addButton(view.container)!)
    view.rerender(element({ ...props, agentPolicy: 'admins' }))
    expect(document.querySelector('.agent-dialog')).not.toBeNull()
    fireEvent.change(within(dialog()).getByRole('textbox', { name: copy.agent.fieldName }), { target: { value: 'X' } })
    await act(async () => fireEvent.click(submit()))
    expect(within(dialog()).getByRole('alert').textContent).toBe(copy.agent.policyOff)
  })

  it('name in use and a network failure stay as today; any other error is the generic failure', async () => {
    const nameTaken = start(async () => Promise.reject(new NameInUseError()))
    fireEvent.click(submit())
    await waitFor(() => expect(dialog().textContent).toContain(copy.agent.nameInUse))
    expect(dialog().textContent).not.toContain(copy.agent.policyOff)
    nameTaken.view.unmount()
    for (const error of [new PeopleUnavailableError(), new Error('boom')]) {
      const failing = start(async () => Promise.reject(error))
      fireEvent.click(submit())
      const alert = await within(dialog()).findByRole('alert')
      expect(alert.textContent).toBe(copy.agent.failed)
      failing.view.unmount()
    }
  })
})

describe('English', () => {
  it('the new texts', () => {
    applyLocale('en')
    const { container } = account({ agents: row([]), agentPolicy: 'members', onCreateAgent: vi.fn() })
    expect(summary(container, en.account.agents)).toBe(en.account.agentsInvite)
    fireEvent.click(entry(container, en.account.agents)!)
    expect(surface(container).querySelector('.account-agents__text')!.textContent).toBe(en.account.agentsEmpty)
    expect([...surface(container).querySelectorAll('button')].some((b) => b.textContent === en.account.agentsCreate)).toBe(true)
    // S9: the Admin's switch failure has a key of its own, with the text of before.
    expect(en.admin.policyFailed).toBe(en.newConversation.failed)
  })
})
