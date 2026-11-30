// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { AccountSettings } from '../../src/ui/components/AccountSettings'
import { conversationLabel, takeOutTitle } from '../../src/ui/components/AgentDialog'
import { StackProvider, type HistoryEnv, type StackHistoryState } from '../../src/ui/stack'
import { useNarrowWindow } from '../../src/ui/narrow'
import type { OwnAgentLine, OwnAgentsRow } from '../../src/ui/useOwnAgents'
import { AgentBusyError, NotOperatorError, PeopleUnavailableError, type AgentConversation, type ChannelId, type User, type UserId } from '../../src/acl'
import { applyLocale, t } from '../../src/ui/i18n'
import { en } from '../../src/ui/i18n/en'
import { copy, fill } from '../support/copy'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'
import { fakeDevice } from '../support/device-fake'

// "Seus agentes" on the narrow window (account-access.md §18.5 items 2 to 5; ADR-120 Proposto; PLANO-ADMIN §8.21 Z1 to
// Z5, Z7): with a coarse pointer the row opens the `agente` screen, with its conversations, "Tirar" and "Remover agente",
// and the sheets over it; with a fine pointer the narrow window opens the wide dialogs over the stack. Fixtures with
// protocol-shaped ids on purpose: they never reach the DOM.

function fakeHistory() {
  const entries: unknown[] = [null]
  let index = 0
  const listeners = new Set<(s: unknown) => void>()
  const queued: number[] = []
  const env: HistoryEnv = {
    state: () => entries[index],
    push: (s: StackHistoryState) => {
      entries.splice(index + 1)
      entries.push(s)
      index = entries.length - 1
    },
    go: (d) => void queued.push(d),
    back: () => void queued.push(-1),
    replace: (s: StackHistoryState) => {
      entries[index] = s
    },
    onPop: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
  }
  const land = () =>
    act(() => {
      while (queued.length) {
        index = Math.max(0, index + queued.shift()!)
        for (const fn of [...listeners]) fn(entries[index])
      }
    })
  return {
    env,
    land,
    depth: () => index,
    // The system's back.
    back: () => {
      queued.push(-1)
      land()
    },
  }
}

const uid = (s: string) => s as unknown as UserId
const cid = (s: string) => s as unknown as ChannelId
const ME = uid('@u-meeeeeeeeeee:tayet.local')
const agent = (id: string, name: string, color: User['agentColor'] = 'argila'): User => ({
  id: uid(`@${id}:tayet.local`),
  displayName: name,
  kind: 'agent',
  agentColor: color,
  operatorName: 'Marina Alves',
})
const REPORT = agent('a-aaaaaaaa2345', 'Relatório diário')
const TRIAGE = agent('a-cccccccc2345', 'Triagem de pedidos', 'salvia')
const named = (id: string, name: string): AgentConversation => ({ id: cid(`!${id}:tayet.local`), kind: 'channel', name })
const DM_ME: AgentConversation = { id: cid('!dm:tayet.local'), kind: 'direct', members: [{ user: ME, name: 'Marina Alves', self: true }] }
const THREE = [named('a', 'Equipe Produto'), named('b', 'Fechamento do mês'), DM_ME]
const LINES: OwnAgentLine[] = [
  { user: REPORT, conversations: 3, needsCredential: false },
  { user: TRIAGE, conversations: 0, needsCredential: true },
]

function agentsRow(over: Partial<OwnAgentsRow> = {}): OwnAgentsRow {
  return {
    agents: LINES,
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

// A request the test settles.
function pending<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mount(agents: OwnAgentsRow, opts: { coarse?: boolean } = {}) {
  const device = fakeDevice({ narrow: true, coarse: opts.coarse ?? true })
  const h = fakeHistory()
  const onCreateAgent = vi.fn(async () => ({ token: 'tok-created' }) as never)
  function Shell() {
    const narrow = useNarrowWindow()
    return (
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
        agentPolicy="members"
        onCreateAgent={onCreateAgent}
        displayName="Marina"
        narrow={narrow}
        onClose={() => {}}
      />
    )
  }
  const ui = render(
    <StackProvider env={h.env}>
      <Shell />
    </StackProvider>,
  )
  const entry = [...document.querySelectorAll<HTMLButtonElement>('.account-list__row')].find((b) =>
    b.textContent?.includes(t('account.agents')),
  )!
  fireEvent.click(entry)
  return { ui, h, device, onCreateAgent }
}

const screenOf = (title: string) => document.querySelector<HTMLElement>(`.account-screen[aria-label="${title}"]`)
const agentScreen = () => screenOf(t('agent.label'))
const agentsScreen = () => screenOf(copy.account.agents)
const agentItems = () => [
  ...document.querySelectorAll<HTMLElement>(`[aria-label="${t('account.agents')}"][role="list"] > [role="listitem"]`),
]
const openReport = () => fireEvent.click(agentItems()[0]!.querySelector('button.account-list__row')!)
const rows = () => [...(agentScreen()?.querySelectorAll<HTMLElement>('.own-agent__conversation') ?? [])]
const takeOuts = () => rows().map((r) => within(r).getByRole('button', { name: copy.agent.takeOutConfirm }))
const sheet = () => document.querySelector<HTMLElement>('.ui-sheet[role="alertdialog"]')
const backOf = (screen: HTMLElement | null) => screen!.querySelector<HTMLButtonElement>('.ui-screen-header__back')!
const removeButton = () => within(agentScreen()!).getByRole('button', { name: copy.agent.removeAgent })
const formDialog = () => document.querySelector<HTMLElement>('.ui-dialog[role="dialog"]')

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Z1, Z3: the `agente` screen, narrow window with a coarse pointer', () => {
  it('the row of an agent with a credential opens the screen, one more entry of the stack; the received one opens nothing', async () => {
    const { h } = mount(agentsRow())
    expect(h.depth()).toBe(2)
    const [report, triage] = agentItems()
    expect(report!.querySelector('button.account-list__row .account-settings__access-entry-chevron svg')).not.toBeNull()
    expect(triage!.querySelector('button')).toBeNull()
    expect(triage!.textContent).toContain(copy.account.agentGenerateOnComputer)
    openReport()
    expect(h.depth()).toBe(3)
    expect(agentScreen()).not.toBeNull()
    expect(agentsScreen()!.hasAttribute('inert')).toBe(true)
    expect(document.activeElement).toBe(backOf(agentScreen()))
    await waitFor(() => expect(rows()).toHaveLength(3))
  })

  it('§18.5 item 3: who, the conversations with "Tirar", the divider, the computer line and "Remover agente", in that order', async () => {
    const agents = agentsRow()
    mount(agents)
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(agents.onLoadConversations).toHaveBeenCalledWith(REPORT.id)
    const body = agentScreen()!.querySelector('.account-settings--agent')!
    expect([...body.children].map((el) => (el.tagName === 'HR' ? '—' : el.className.split(' ')[0]))).toEqual([
      'own-agent__who',
      'account-settings__group',
      '—',
      'account-settings__desktop-only',
      'ui-button',
    ])
    const who = body.querySelector('.own-agent__who')!
    expect(who.querySelector('[data-agent-avatar][data-agent-color="argila"] [data-size="cotidiano"]')).not.toBeNull()
    expect(who.textContent).toBe(`Relatório diário${copy.agent.youOperate}`)
    expect(body.querySelector('.account-settings__section-title')!.textContent).toBe(copy.agent.conversations)
    expect(rows().map((r) => r.querySelector('.own-agent__conversation-name')!.textContent)).toEqual(THREE.map(conversationLabel))
    expect(rows()[2]!.textContent).toContain(copy.agent.directWithYou)
    for (const button of takeOuts()) expect(button.getAttribute('aria-describedby')).toBeTruthy()
    const line = body.querySelector('.account-settings__desktop-only')!
    expect(line.textContent).toBe(`${copy.agent.nameColorCredential}${copy.dataExport.desktopOnly}`)
    expect(line.querySelector('button')).toBeNull()
    expect(removeButton().getAttribute('data-variant')).toBe('secondary')
    expect(findProtocolLeaksInText(agentScreen()!.innerHTML)).toEqual([])
  })

  it('the list has no ceiling', async () => {
    const many = Array.from({ length: 9 }, (_, i) => named(`c${i}`, `Conversa ${i}`))
    mount(agentsRow({ onLoadConversations: vi.fn(async () => many) }))
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(9))
  })

  it('reading, failure with "Tentar de novo", and empty, in place of the list (§22.3)', async () => {
    const first = pending<AgentConversation[]>()
    const load = vi.fn().mockReturnValueOnce(first.promise).mockRejectedValueOnce(new PeopleUnavailableError()).mockResolvedValueOnce([])
    mount(agentsRow({ onLoadConversations: load }))
    openReport()
    expect(within(agentScreen()!).getByRole('status').textContent).toBe(copy.channel.loading)
    await act(async () => first.reject(new PeopleUnavailableError()))
    expect(within(agentScreen()!).getByRole('alert').textContent).toBe(copy.agent.conversationsFailed)
    await act(async () => fireEvent.click(within(agentScreen()!).getByRole('button', { name: copy.timeline.retry })))
    expect(within(agentScreen()!).getByRole('alert').textContent).toBe(copy.agent.conversationsFailed)
    await act(async () => fireEvent.click(within(agentScreen()!).getByRole('button', { name: copy.timeline.retry })))
    expect(agentScreen()!.textContent).toContain(copy.agent.conversationsEmpty)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('the system back walks from the screen to "Seus agentes"; the header back does the same', async () => {
    const { h } = mount(agentsRow())
    openReport()
    h.back()
    expect(agentScreen()).toBeNull()
    expect(h.depth()).toBe(2)
    openReport()
    fireEvent.click(backOf(agentScreen()))
    h.land()
    expect(agentScreen()).toBeNull()
    expect(h.depth()).toBe(2)
  })

  it('in English, the new keys', async () => {
    applyLocale('en')
    mount(agentsRow())
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(agentScreen()!.textContent).toContain(en.agent.youOperate)
    expect(agentScreen()!.textContent).toContain(en.agent.nameColorCredential)
  })
})

describe('Z4, Z7: the `tirar` sheet', () => {
  async function toSheet(agents = agentsRow(), row = 0) {
    const v = mount(agents)
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(takeOuts()[row]!)
    return v
  }

  it('opens as one more entry of the stack, with the title of the conversation, the body and the first focus on Cancelar', async () => {
    const { h } = await toSheet(agentsRow(), 2)
    expect(h.depth()).toBe(4)
    const s = sheet()!
    expect(s.getAttribute('aria-label')).toBe(takeOutTitle('Relatório diário', DM_ME))
    expect(s.querySelector('h2')!.textContent).toBe(fill(copy.agent.takeOutDirectYouTitle, { agent: 'Relatório diário' }))
    expect(s.querySelector('.agent-dialog__dot--primary')).not.toBeNull()
    expect(s.textContent).toContain(copy.agent.takeOutBody)
    expect(document.activeElement).toBe(within(s).getByRole('button', { name: copy.agent.cancel }))
    // Cancelar goes back to the screen, with the focus on the row's "Tirar".
    fireEvent.click(within(s).getByRole('button', { name: copy.agent.cancel }))
    h.land()
    expect(sheet()).toBeNull()
    expect(h.depth()).toBe(3)
    expect(document.activeElement).toBe(takeOuts()[2])
  })

  it('the system back closes only the sheet', async () => {
    const { h } = await toSheet()
    h.back()
    expect(sheet()).toBeNull()
    expect(agentScreen()).not.toBeNull()
    expect(h.depth()).toBe(3)
  })

  it('while it runs nothing closes it; on success the row leaves, both lists are read again and the focus goes to the next row', async () => {
    const exit = pending()
    const load = vi.fn().mockResolvedValueOnce(THREE).mockResolvedValue(THREE.slice(1))
    const agents = agentsRow({ onTakeOut: vi.fn(() => exit.promise), onLoadConversations: load })
    const { h } = await toSheet(agents, 0)
    const s = sheet()!
    fireEvent.click(within(s).getByRole('button', { name: copy.agent.takeOutConfirm }))
    expect(agents.onTakeOut).toHaveBeenCalledWith(REPORT.id, THREE[0]!.id)
    expect(within(s).getByRole('button', { name: copy.agent.takeOutConfirm }).getAttribute('aria-busy')).toBe('true')
    fireEvent.click(within(s).getByRole('button', { name: copy.agent.cancel }))
    fireEvent.keyDown(s, { key: 'Escape' })
    fireEvent.click(document.querySelector('.ui-sheet__scrim')!)
    h.back()
    fireEvent.click(backOf(agentScreen()))
    h.land()
    expect(sheet()).not.toBeNull()
    expect(h.depth()).toBe(4)
    await act(async () => exit.resolve())
    expect(sheet()).toBeNull()
    h.land()
    expect(h.depth()).toBe(3)
    expect(rows().map((r) => r.textContent)).not.toContain(expect.stringContaining('Equipe Produto'))
    expect(rows()).toHaveLength(2)
    expect(agents.reload).toHaveBeenCalledTimes(1)
    expect(agents.onLoadConversations).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(takeOuts()[0]))
  })

  it('the last row taken out puts the focus on the screen\'s back', async () => {
    const one = [named('a', 'Equipe Produto')]
    const load = vi.fn().mockResolvedValueOnce(one).mockResolvedValue([])
    const v = mount(agentsRow({ onLoadConversations: load }))
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(takeOuts()[0]!)
    await act(async () => fireEvent.click(within(sheet()!).getByRole('button', { name: copy.agent.takeOutConfirm })))
    v.h.land()
    expect(agentScreen()!.textContent).toContain(copy.agent.conversationsEmpty)
    await waitFor(() => expect(document.activeElement).toBe(backOf(agentScreen())))
  })

  it('the agent still leaving other conversations: the sheet stays open with agent.busy, and "Tirar" repeats', async () => {
    const take = vi.fn().mockRejectedValueOnce(new AgentBusyError()).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(undefined)
    await toSheet(agentsRow({ onTakeOut: take }))
    const confirm = () => within(sheet()!).getByRole('button', { name: copy.agent.takeOutConfirm })
    // aria-disabled while it runs, not disabled: the focus stays on "Tirar".
    confirm().focus()
    await act(async () => fireEvent.click(confirm()))
    expect(within(sheet()!).getByRole('alert').textContent).toBe(copy.agent.busy)
    expect(document.activeElement).toBe(confirm())
    await act(async () => fireEvent.click(confirm()))
    expect(within(sheet()!).getByRole('alert').textContent).toBe(copy.agent.failed)
    await act(async () => fireEvent.click(confirm()))
    expect(sheet()).toBeNull()
    expect(take).toHaveBeenCalledTimes(3)
  })

  it('X6: a session that no longer operates the agent goes back to "Seus agentes", read again', async () => {
    const agents = agentsRow({ onTakeOut: vi.fn(async () => Promise.reject(new NotOperatorError())) })
    const { h } = await toSheet(agents)
    await act(async () => fireEvent.click(within(sheet()!).getByRole('button', { name: copy.agent.takeOutConfirm })))
    h.land()
    expect(sheet()).toBeNull()
    expect(agentScreen()).toBeNull()
    expect(agentsScreen()!.hasAttribute('inert')).toBe(false)
    expect(h.depth()).toBe(2)
    expect(agents.reload).toHaveBeenCalledTimes(1)
  })
})

describe('Z4: the `remover` sheet', () => {
  async function toRemove(agents = agentsRow()) {
    const v = mount(agents)
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(removeButton())
    return v
  }

  it('the copy of §18.5 item 4; Cancelar goes back to the screen', async () => {
    const { h } = await toRemove()
    expect(h.depth()).toBe(4)
    const s = sheet()!
    expect(s.querySelector('h2')!.textContent).toBe(fill(copy.agent.removeTitle, { name: 'Relatório diário' }))
    expect(s.querySelector('.account-settings__confirm-dot:not(.agent-dialog__dot--primary)')).not.toBeNull()
    expect(s.textContent).toContain(fill(copy.agent.removeBody, { name: 'Relatório diário' }))
    expect(within(s).getByRole('button', { name: copy.agent.remove }).getAttribute('data-variant')).toBe('danger-fill')
    fireEvent.click(within(s).getByRole('button', { name: copy.agent.cancel }))
    h.land()
    expect(sheet()).toBeNull()
    expect(agentScreen()).not.toBeNull()
    expect(h.depth()).toBe(3)
    expect(document.activeElement).toBe(removeButton())
  })

  it('removed: the stack goes back to "Seus agentes", read again', async () => {
    const agents = agentsRow()
    const { h } = await toRemove(agents)
    await act(async () => fireEvent.click(within(sheet()!).getByRole('button', { name: copy.agent.remove })))
    h.land()
    expect(agents.onRemove).toHaveBeenCalledWith(REPORT.id)
    expect(agentScreen()).toBeNull()
    expect(h.depth()).toBe(2)
    expect(agents.reload).toHaveBeenCalledTimes(1)
  })

  it('a failure keeps the sheet with agent.failed and "Remover" repeats; X6 goes back to "Seus agentes"', async () => {
    const remove = vi.fn().mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new NotOperatorError())
    const agents = agentsRow({ onRemove: remove })
    const { h } = await toRemove(agents)
    await act(async () => fireEvent.click(within(sheet()!).getByRole('button', { name: copy.agent.remove })))
    expect(within(sheet()!).getByRole('alert').textContent).toBe(copy.agent.failed)
    await act(async () => fireEvent.click(within(sheet()!).getByRole('button', { name: copy.agent.remove })))
    h.land()
    expect(agentScreen()).toBeNull()
    expect(h.depth()).toBe(2)
    expect(agents.reload).toHaveBeenCalledTimes(1)
  })

  it('X6 on the read: back to "Seus agentes"', async () => {
    const agents = agentsRow({ onLoadConversations: vi.fn(async () => Promise.reject(new NotOperatorError())) })
    const { h } = mount(agents)
    await act(async () => openReport())
    h.land()
    expect(agentScreen()).toBeNull()
    expect(h.depth()).toBe(2)
    expect(agents.reload).toHaveBeenCalledTimes(1)
  })
})

describe('Z1, Z2: the narrow window with a fine pointer opens the wide dialogs over the stack', () => {
  it('the row opens the edit; closing it goes back to "Seus agentes", read again', async () => {
    const agents = agentsRow()
    const { h } = mount(agents, { coarse: false })
    expect(agentItems()[0]!.querySelector('.account-settings__access-entry-chevron svg')).not.toBeNull()
    openReport()
    expect(agentScreen()).toBeNull()
    const dialog = formDialog()!
    expect(within(dialog).getByRole('heading', { name: copy.agent.editTitle })).toBeTruthy()
    expect(h.depth()).toBe(3)
    await waitFor(() => expect(dialog.querySelectorAll('.agent-dialog__conversation')).toHaveLength(3))
    fireEvent.click(within(dialog).getByRole('button', { name: copy.agent.cancel }))
    h.land()
    expect(formDialog()).toBeNull()
    expect(h.depth()).toBe(2)
    expect(agents.reload).toHaveBeenCalledTimes(1)
  })

  it('"+ Criar agente" and "Gerar credencial" as on the wide window', async () => {
    const agents = agentsRow()
    const { h } = mount(agents, { coarse: false })
    const screen = agentsScreen()!
    expect(screen.querySelector('.account-settings__desktop-only')).toBeNull()
    expect(screen.textContent).not.toContain(copy.account.agentGenerateOnComputer)
    expect(within(agentItems()[1]!).getByRole('button', { name: copy.account.agentGenerate })).toBeTruthy()
    fireEvent.click(within(screen).getByRole('button', { name: copy.account.agentsCreate }))
    expect(within(formDialog()!).getByRole('heading', { name: copy.agent.createTitle })).toBeTruthy()
    expect(h.depth()).toBe(3)
  })
})

describe('Z5: a change of width or of pointer with the screen open', () => {
  async function onScreen(agents = agentsRow()) {
    const v = mount(agents)
    openReport()
    await waitFor(() => expect(rows()).toHaveLength(3))
    return v
  }

  it('the pointer turning fine makes the screen the edit of the same agent', async () => {
    const { device, h } = await onScreen()
    device.setCoarse(false)
    h.land()
    expect(agentScreen()).toBeNull()
    expect((formDialog()!.querySelector('#agent-name') as HTMLInputElement).value).toBe('Relatório diário')
    expect(h.depth()).toBe(3)
  })

  it('the window widening with an idle sheet: the sheet closes and the edit opens', async () => {
    const { device, h } = await onScreen()
    fireEvent.click(takeOuts()[0]!)
    expect(h.depth()).toBe(4)
    device.setNarrow(false)
    h.land()
    expect(sheet()).toBeNull()
    expect(agentScreen()).toBeNull()
    expect(within(formDialog()!).getByRole('heading', { name: copy.agent.editTitle })).toBeTruthy()
    expect(h.depth()).toBe(0)
  })

  it('with the verb running nothing changes until it settles', async () => {
    const exit = pending()
    const { device, h } = await onScreen(agentsRow({ onTakeOut: vi.fn(() => exit.promise) }))
    fireEvent.click(takeOuts()[0]!)
    fireEvent.click(within(sheet()!).getByRole('button', { name: copy.agent.takeOutConfirm }))
    device.setCoarse(false)
    h.land()
    expect(sheet()).not.toBeNull()
    expect(formDialog()).toBeNull()
    expect(h.depth()).toBe(4)
    await act(async () => exit.resolve())
    h.land()
    expect(sheet()).toBeNull()
    expect(agentScreen()).toBeNull()
    expect(within(formDialog()!).getByRole('heading', { name: copy.agent.editTitle })).toBeTruthy()
    expect(h.depth()).toBe(3)
  })

  it('H2: the edit open when the pointer turns coarse stays a dialog until it closes', async () => {
    const { device, h } = mount(agentsRow(), { coarse: false })
    openReport()
    const dialog = formDialog()!
    device.setCoarse(true)
    h.land()
    expect(formDialog()).toBe(dialog)
    expect(agentScreen()).toBeNull()
    expect(h.depth()).toBe(3)
  })
})
