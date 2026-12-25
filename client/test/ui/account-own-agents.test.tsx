// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, renderHook, waitFor, within } from '@testing-library/react'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { AccountSettings } from '../../src/ui/components/AccountSettings'
import { linesOf, useOwnAgents, type OwnAgentLine, type OwnAgentsRow } from '../../src/ui/useOwnAgents'
import type { Acl, DomainEvent, OwnAgent, User, UserId } from '../../src/acl'
import { copy, fill } from '../support/copy'
import { fakeDevice } from '../support/device-fake'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'

// "Seus agentes" in "Sua conta" (account-access.md §18.3 to §18.5; ADR-120 Proposto dec. 7 and 11; PLANO-ADMIN
// §8.13 L1, L2, L3, P9; §8.17 S10 supersedes P8): the row after "Acessos à sua conta", the sub-screen in format B,
// "Gerar credencial" and the step with the new credential. Creating: account-own-agents-create.test.tsx.

const uid = (s: string) => s as unknown as UserId
const agent = (id: string, name: string, color: User['agentColor'] = 'argila'): User => ({
  id: uid(`@${id}:tayet.local`),
  displayName: name,
  kind: 'agent',
  agentColor: color,
  operatorName: 'Marina Alves',
})
const REPORT = agent('a-aaaaaaaa2345', 'Relatório diário')
const SUPPORT = agent('a-bbbbbbbb2345', 'Resumo do suporte', 'ardosia')
const TRIAGE = agent('a-cccccccc2345', 'Triagem de pedidos', 'salvia')

const counted: OwnAgentLine[] = [
  { user: REPORT, conversations: 6, needsCredential: false },
  { user: SUPPORT, conversations: 1, needsCredential: false },
]
const received: OwnAgentLine[] = [
  { user: REPORT, conversations: 6, needsCredential: false },
  { user: TRIAGE, conversations: 0, needsCredential: true },
  { user: SUPPORT, conversations: 0, needsCredential: true },
]

function row(agents: OwnAgentLine[], over: Partial<OwnAgentsRow> = {}): OwnAgentsRow {
  return {
    agents,
    watch: vi.fn(() => () => {}),
    reload: vi.fn(),
    onReissue: vi.fn(async () => ({ token: 'tok-new' })),
    onUpdate: vi.fn(async () => {}),
    onRemove: vi.fn(async () => {}),
    onLoadConversations: vi.fn(async () => []),
    onTakeOut: vi.fn(async () => {}),
    ...over,
  }
}

function account(agents: OwnAgentsRow | undefined, props: Partial<ComponentProps<typeof AccountSettings>> = {}) {
  return render(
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
      onClose={() => {}}
      {...props}
    />,
  )
}

const entry = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLButtonElement>('.account-list__row')].find((b) => b.textContent?.includes(copy.account.agents))
const subScreen = (root: HTMLElement) => root.ownerDocument.querySelector<HTMLElement>(`[aria-label="${copy.account.agents}"][role="list"]`)
const agentRows = (root: HTMLElement) => [...subScreen(root)!.querySelectorAll<HTMLElement>(':scope > [role="listitem"]')]

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// The narrow window here has a coarse pointer: with a fine one it follows the wide window (PLANO-ADMIN §8.21 Z1, Z2;
// account-own-agent-narrow.test.tsx).
describe.each([
  ['wide', false],
  ['narrow, coarse pointer', true],
] as const)('"Seus agentes", %s', (_name, narrow) => {
  beforeEach(() => void (narrow && fakeDevice({ coarse: true })))
  it('§18.3 item 8: no agents (or no row at all) and creating off, no "Seus agentes"', () => {
    expect(entry(account(row([]), { narrow }).container)).toBeUndefined()
    cleanup()
    expect(entry(account(undefined, { narrow }).container)).toBeUndefined()
  })

  it('§18.1 item 3: the row right after "Acessos à sua conta" in the "Sua conta" list, with the summary and the chevron', () => {
    const { container } = account(row(counted), { narrow })
    const item = entry(container)!.parentElement!
    expect(item.getAttribute('role')).toBe('listitem')
    expect(item.previousElementSibling?.textContent).toContain(copy.account.accessTitle)
    expect(item.previousElementSibling?.previousElementSibling).toBeNull()
    const button = entry(container)!
    expect(button.querySelector('.account-settings__access-entry-label')!.textContent).toBe(copy.account.agents)
    expect(button.querySelector('.account-settings__access-entry-summary')!.textContent).toBe(fill(copy.account.agentsCount.other, { n: 2 }))
    expect(button.querySelector('.account-settings__access-entry-chevron')).not.toBeNull()
  })

  it('§18.3 item 4: with agents that need a credential, the summary counts them with the mark', () => {
    const { container } = account(row(received), { narrow })
    const flag = entry(container)!.querySelector('.account-agents__flag')!
    expect(flag.textContent).toBe(`${fill(copy.account.agentsCount.other, { n: 3 })} · ${fill(copy.account.agentsNeedCredential.other, { n: 2 })}`)
    cleanup()
    const one = account(row([received[1]!]), { narrow })
    expect(entry(one.container)!.querySelector('.account-agents__flag')!.textContent).toBe(
      `${fill(copy.account.agentsCount.one, { n: 1 })} · ${fill(copy.account.agentsNeedCredential.one, { n: 1 })}`,
    )
  })

  // X4 (PLANO-ADMIN §8.19) supersedes L2 on the wide window, and Z1 (§8.21) on the narrow one: the row of an agent with a
  // credential is a button with the chevron, which opens the edit (account-own-agent-edit.test.tsx) or, on the narrow
  // window with a coarse pointer, the `agente` screen (account-own-agent-narrow.test.tsx).
  it('the row opens the sub-screen with the sub-screens header; an agent with a credential is a button with the chevron in both widths', () => {
    const { container } = account(row(counted), { narrow, agentPolicy: 'members', onCreateAgent: vi.fn() })
    fireEvent.click(entry(container)!)
    const list = subScreen(container)!
    const surface = list.closest<HTMLElement>(narrow ? '.account-screen' : '[role="dialog"]')!
    expect(surface.getAttribute('aria-label') ?? surface.querySelector('h2')?.textContent).toContain(copy.account.agents)
    expect(within(surface).getByRole('button', { name: copy.dialog.back })).toBeTruthy()
    const [report, support] = agentRows(container)
    expect(report!.textContent).toContain('Relatório diário')
    expect(report!.textContent).toContain(fill(copy.account.agentConversations.other, { n: 6 }))
    expect(support!.textContent).toContain(fill(copy.account.agentConversations.one, { n: 1 }))
    for (const r of agentRows(container)) {
      expect(r.querySelector('button.account-list__row')).not.toBeNull()
      expect(r.querySelector('.account-settings__access-entry-chevron')).not.toBeNull()
      expect(r.querySelector('[data-agent-avatar]')).not.toBeNull()
    }
    // §18.3 item 5, §18.5 item 2: who may create sees the way to, and never the sentence of creating off.
    expect(surface.textContent).toContain(narrow ? copy.agent.create : copy.account.agentsCreate)
    expect(surface.textContent).not.toContain('desligou')
    expect(findProtocolLeaksInText(surface.innerHTML)).toEqual([])
  })

  it('L2: the received agent carries the mark; "Gerar credencial" on the wide window, the computer on the narrow one', () => {
    const { container } = account(row(received), { narrow })
    fireEvent.click(entry(container)!)
    const triage = agentRows(container)[1]!
    expect(triage.querySelector('.account-agents__flag')!.textContent).toBe(copy.account.agentNeedsCredential)
    expect(triage.textContent).not.toContain(fill(copy.account.agentConversations.other, { n: 0 }))
    if (narrow) {
      expect(triage.querySelector('button')).toBeNull()
      expect(triage.textContent).toContain(copy.account.agentGenerateOnComputer)
    } else {
      expect(within(triage).getByRole('button').textContent).toBe(copy.account.agentGenerate)
      expect(triage.textContent).not.toContain(copy.account.agentGenerateOnComputer)
    }
  })

  it('a read of the service that failed: the agents of the organization channel, with neither count nor mark', () => {
    const { container } = account(row(linesOf([REPORT, SUPPORT], undefined)), { narrow })
    expect(entry(container)!.querySelector('.account-settings__access-entry-summary')!.textContent).toBe(fill(copy.account.agentsCount.other, { n: 2 }))
    fireEvent.click(entry(container)!)
    for (const r of agentRows(container)) {
      expect(r.textContent).not.toMatch(/conversa/)
      expect(r.querySelector('.account-agents__flag')).toBeNull()
    }
  })
})

describe('P9 and L3: "Gerar credencial" (wide)', () => {
  it('busy on the row; on success the step "Credencial nova" with the intro of L3; "Concluir" goes back to the list, read again', async () => {
    let resolve!: (v: { token: string }) => void
    const agents = row(received, { onReissue: vi.fn(() => new Promise<{ token: string }>((r) => (resolve = r))) })
    const { container } = account(agents)
    fireEvent.click(entry(container)!)
    const button = within(agentRows(container)[1]!).getByRole('button')
    fireEvent.click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(button)
    expect(agents.onReissue).toHaveBeenCalledTimes(1)
    expect(agents.onReissue).toHaveBeenCalledWith(TRIAGE.id)
    await act(async () => resolve({ token: 'tok-new' }))
    const dialog = document.querySelector<HTMLElement>('.agent-dialog')!
    expect(within(dialog).getByRole('heading').textContent).toBe(copy.agent.generatedTitle)
    expect(dialog.querySelector('.agent-dialog__intro')!.textContent).toBe(copy.agent.generatedIntro)
    expect(dialog.querySelector('[data-agent-credential]')!.textContent).toBe('tok-new')
    expect(dialog.textContent).toContain('Triagem de pedidos')
    expect(subScreen(container)).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: copy.agent.done }))
    expect(agents.reload).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.agent-dialog')).toBeNull()
    expect(subScreen(container)).not.toBeNull()
  })

  it('on failure the row comes back with the reissue error under it (role="alert"), and the button repeats', async () => {
    const onReissue = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ token: 'tok-2' })
    const { container } = account(row(received, { onReissue }))
    fireEvent.click(entry(container)!)
    fireEvent.click(within(agentRows(container)[1]!).getByRole('button'))
    const alert = await within(agentRows(container)[1]!).findByRole('alert')
    expect(alert.textContent).toBe(copy.agent.failed)
    const again = within(agentRows(container)[1]!).getByRole('button')
    expect(again.getAttribute('aria-busy')).toBeNull()
    fireEvent.click(again)
    await waitFor(() => expect(document.querySelector('.agent-dialog')).not.toBeNull())
    expect(onReissue).toHaveBeenCalledTimes(2)
  })
})

describe('T1: while "Gerar credencial" runs, "Sua conta" holds (PLANO-ADMIN §8.14 round 2)', () => {
  const surface = () => document.querySelector<HTMLElement>('.account-settings-dialog--agents')!
  const pending = () => {
    let resolve!: (v: { token: string }) => void
    let reject!: (e: Error) => void
    const onReissue = vi.fn(() => new Promise<{ token: string }>((res, rej) => ((resolve = res), (reject = rej))))
    return { onReissue, resolve: (t: string) => resolve({ token: t }), reject: () => reject(new Error('down')) }
  }
  const tryEveryWayOut = () => {
    fireEvent.click(within(surface()).getByRole('button', { name: copy.dialog.close }))
    fireEvent.keyDown(surface(), { key: 'Escape' })
    fireEvent.click(within(surface()).getByRole('button', { name: copy.dialog.back }))
  }

  it('the ✕, Esc and ‹ neither close nor leave the sub-screen; on success the step "Credencial nova" shows the token', async () => {
    const req = pending()
    const onClose = vi.fn()
    const { container } = account(row(received, { onReissue: req.onReissue }), { onClose })
    fireEvent.click(entry(container)!)
    fireEvent.click(within(agentRows(container)[1]!).getByRole('button'))
    tryEveryWayOut()
    expect(onClose).not.toHaveBeenCalled()
    expect(subScreen(container)).not.toBeNull()
    expect(within(agentRows(container)[1]!).getByRole('button').getAttribute('aria-busy')).toBe('true')
    await act(async () => req.resolve('tok-held'))
    const dialog = document.querySelector<HTMLElement>('.agent-dialog')!
    expect(within(dialog).getByRole('heading').textContent).toBe(copy.agent.generatedTitle)
    expect(dialog.querySelector('[data-agent-credential]')!.textContent).toBe('tok-held')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('on failure the row comes back with the error, and the ✕ closes "Sua conta" again', async () => {
    const req = pending()
    const onClose = vi.fn()
    const { container } = account(row(received, { onReissue: req.onReissue }), { onClose })
    fireEvent.click(entry(container)!)
    fireEvent.click(within(agentRows(container)[1]!).getByRole('button'))
    tryEveryWayOut()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => req.reject())
    expect(within(agentRows(container)[1]!).getByRole('alert').textContent).toBe(copy.agent.failed)
    fireEvent.click(within(surface()).getByRole('button', { name: copy.dialog.close }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('after a failure, Esc and ‹ work again: ‹ goes back to "Sua conta"', async () => {
    const req = pending()
    const onClose = vi.fn()
    const { container } = account(row(received, { onReissue: req.onReissue }), { onClose })
    fireEvent.click(entry(container)!)
    fireEvent.click(within(agentRows(container)[1]!).getByRole('button'))
    await act(async () => req.reject())
    fireEvent.click(within(surface()).getByRole('button', { name: copy.dialog.back }))
    expect(subScreen(container)).toBeNull()
    expect(entry(container)).toBeDefined()
    fireEvent.click(entry(container)!)
    fireEvent.keyDown(surface(), { key: 'Escape' })
    expect(subScreen(container)).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(container.querySelector('.account-settings-dialog--main'))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('the reads (useOwnAgents)', () => {
  it('the watch runs while "Sua conta" is open', () => {
    const unwatch = vi.fn()
    const agents = row(counted, { watch: vi.fn(() => unwatch) })
    const view = account(agents)
    expect(agents.watch).toHaveBeenCalledTimes(1)
    view.rerender(
      <AccountSettings
        open={false}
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
        onClose={() => {}}
      />,
    )
    expect(unwatch).toHaveBeenCalledTimes(1)
  })

  // Defined once, outside the hook's callback: a fake rebuilt on every render loops the effects.
  const listeners = new Set<(e: DomainEvent) => void>()
  let ownRead: () => Promise<OwnAgent[]> = async () => []
  const fakeAcl = {
    listOwnAgents: () => [REPORT, TRIAGE],
    getOwnAgents: vi.fn(() => ownRead()),
    reissueAgent: vi.fn(async () => ({ token: 't' })),
    subscribe: (fn: (e: DomainEvent) => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  } as unknown as Acl

  it('merges the service read into the names of the organization channel, again on people.changed; a failed read leaves neither count nor mark', async () => {
    ownRead = async () => [
      { agent: REPORT.id, conversations: 6, needsCredential: false },
      { agent: TRIAGE.id, conversations: 0, needsCredential: true },
    ]
    const { result } = renderHook(() => useOwnAgents(fakeAcl))
    let unwatch!: () => void
    act(() => {
      unwatch = result.current.watch()
    })
    await waitFor(() => expect(result.current.agents[1]?.needsCredential).toBe(true))
    expect(result.current.agents.map((a) => [a.user.displayName, a.conversations])).toEqual([
      ['Relatório diário', 6],
      ['Triagem de pedidos', 0],
    ])
    ownRead = async () => {
      throw new Error('down')
    }
    await act(async () => {
      for (const fn of listeners) fn({ t: 'people.changed' })
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.agents[1]?.needsCredential).toBe(false))
    expect(result.current.agents.map((a) => a.conversations)).toEqual([undefined, undefined])
    act(() => unwatch())
    expect(listeners.size).toBe(0)
  })
})
