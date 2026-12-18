import { test, expect, type Locator, type Page } from '@playwright/test'
import { mintOidcSession } from '../test/support/mint-oidc'
import { APP_URL, ESCROW_URL, escapeRegExp } from '../test/support/stack-env'
import { HOMESERVER, whoami } from '../test/support/synapse'
import { NARA, OTTO } from './fixtures/users'
import { accountSettings, closeAccount } from './support/account'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { AGENT_EXIT, AGENTS, MANAGE, OWN_AGENT_EDIT, OWN_AGENTS } from './support/labels'
import { signIn } from './support/login'
import { addMember, closePicker, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { channelRow, messages } from './support/workspace'

// The operator's edit on the wide window, subslice 2c-2 (PLANO-ADMIN §8.19 X1 to X9; account-access.md §18.4 items 1
// and 2, §22; ADR-120 Proposto dec. 10 and 15). nara, a member, creates her agent in "Seus agentes" and puts it in two
// public channels (the agent joins by raw fetch with the credential the UI showed, the molde of agent-forms.spec.ts),
// one of them with otto. The row of "Seus agentes" is a button that opens `editarSeu`, which lists both channels; nara
// takes the agent out of each by "Tirar desta conversa" and the confirm: the row goes, and the count of "Seus agentes"
// falls. The count is cached by the org for 10 minutes (S6) and the first read after the creation cached 0, so the
// fall shows on the second exit (the first drops the cache, X9). In the channel with otto, nara reads the line of her
// own exit and otto the line with nara's name. Then she renames and recolours the agent, reissues the credential (the
// old one stops working), and removes it: "Cancelar" goes back to the edit, "Remover" takes it out of the list. ravi, a
// member who does not operate the agent, gets the same 403 on both of the operator's routes (U1). The spec never
// writes the organization's policy (org-admin-agents.spec.ts is the only one that does); a creation refused by it is
// repeated, as the dialog allows (S4).
//
// Secrets: the credential is in the DOM while the dialog is open → no trace, video or screenshot.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

const suffix = Math.random().toString(36).slice(2, 7)
const AGENT = `Relator ${suffix}`
const RENAMED = `Relator semanal ${suffix}`
const SHARED = `relatorios-${suffix}`
const SOLO = `rascunhos-${suffix}`
const SEEN_MS = 60_000

const org = (method: string, path: string, token: string): Promise<Response> =>
  fetch(`${ESCROW_URL}${path}`, { method, headers: { Authorization: `Bearer ${token}` } })

// The agent, by raw fetch with the credential shown once. No id or token reaches a log line.
class Agent {
  constructor(private readonly token: string) {}
  async invitedRoom(name: string): Promise<string | undefined> {
    const filter = { room: { timeline: { limit: 1 } }, account_data: { not_types: [`nonce.${Math.random().toString(36).slice(2)}`] } }
    const res = await fetch(`${HOMESERVER}/_matrix/client/v3/sync?timeout=0&filter=${encodeURIComponent(JSON.stringify(filter))}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    })
    if (!res.ok) throw new Error(`agent sync -> ${res.status}`)
    const body = (await res.json()) as {
      rooms?: { invite?: Record<string, { invite_state?: { events?: Array<{ type: string; content?: { name?: string } }> } }> }
    }
    for (const [id, r] of Object.entries(body.rooms?.invite ?? {})) {
      if (r.invite_state?.events?.some((e) => e.type === 'm.room.name' && e.content?.name === name)) return id
    }
    return undefined
  }
  async join(roomId: string): Promise<void> {
    const res = await fetch(`${HOMESERVER}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    })
    if (!res.ok) throw new Error(`agent join -> ${res.status}`)
  }
}

async function poll<T>(get: () => Promise<T | undefined>, what: string): Promise<T> {
  let found: T | undefined
  await expect.poll(async () => (found = await get()) !== undefined, { message: what, timeout: SEEN_MS, intervals: [500] }).toBe(true)
  return found!
}

async function readCredential(dialog: Locator): Promise<string> {
  await expect(dialog.getByText(AGENTS.credentialOnce)).toBeVisible({ timeout: 30_000 })
  const credential = (await dialog.locator('[data-agent-credential]').textContent())?.trim() ?? ''
  expect(credential.length).toBeGreaterThan(20)
  return credential
}

const ownAgent = (page: Page, name: string): Locator =>
  page.getByRole('list', { name: OWN_AGENTS.entry }).getByRole('listitem').filter({ hasText: name })
const editDialog = (page: Page): Locator => page.getByRole('dialog', { name: AGENTS.editTitle })
const conversationRow = (dialog: Locator, name: string): Locator =>
  dialog.locator('.agent-dialog__conversation').filter({ has: dialog.page().getByText(name, { exact: true }) })
const exitLine = (page: Page, agentName: string): Locator => messages(page).locator('[data-agent-exit]').filter({ hasText: agentName })
const escape = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// otto reads nara's name, whatever name #all carries for her (the directory's, then the account's).
const operatorLine = (agentName: string): RegExp => {
  const [before, after] = AGENT_EXIT.operator(agentName, '\u0000').split('\u0000')
  return new RegExp(`^${escape(before!)}.*nara.*${escape(after!)}$`, 'i')
}

async function openOwnAgents(page: Page): Promise<void> {
  const account = await accountSettings(page)
  await account.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
  await expect(page.getByRole('dialog', { name: OWN_AGENTS.entry })).toBeVisible()
}

async function confirmTakeOut(confirm: Locator): Promise<void> {
  const button = confirm.getByRole('button', { name: OWN_AGENT_EDIT.takeOutConfirm, exact: true })
  const alert = confirm.getByRole('alert')

  for (const retry of [false, true]) {
    await button.click()
    let showedError = false
    await expect(async () => {
      showedError = await alert.isVisible()
      if (!showedError) expect(await confirm.count(), 'take-out confirm closes or shows an error').toBe(0)
    }).toPass({ timeout: 30_000 })
    if (!showedError) return

    await expect(alert).toHaveText(OWN_AGENT_EDIT.failed)
    expect(retry, 'take-out confirm failed after retry').toBe(false)
  }
}

async function addAgentTo(page: Page, agent: Agent, channel: string): Promise<void> {
  await openManage(page, channel, 'public')
  await page.getByRole('button', { name: MANAGE.addMember }).click()
  const candidate = page.getByRole('dialog', { name: MANAGE.addMember }).getByRole('button', { name: new RegExp(escape(AGENT)) })
  await expect(candidate).toBeVisible({ timeout: 30_000 })
  await candidate.click()
  await closePicker(page, candidate)
  const roomId = await poll(() => agent.invitedRoom(channel), 'the invite reaches the agent')
  await agent.join(roomId)
  const member = page.getByRole('region', { name: MANAGE.members }).getByRole('listitem').filter({ hasText: AGENT })
  await expect(member.getByText(MANAGE.awaiting)).toHaveCount(0, { timeout: SEEN_MS })
  await page.getByRole('button', { name: MANAGE.close }).click()
}

test("own agent edit: the operator lists the agent's conversations, takes it out, renames, reissues and removes it", async ({ browser }) => {
  test.setTimeout(480_000)
  await deleteSharedRooms('nara', 'otto')
  const ravi = (await mintOidcSession('ravi', 'ravipass123')).accessToken
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const consoleA = new ConsoleLedger('nara', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleB = new ConsoleLedger('otto', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  consoleA.allow([{
    url: `${APP_URL}/escrow/v1/agents/*/conversations/*`,
    pattern: new RegExp(`^${escapeRegExp(APP_URL)}/escrow/v1/agents/[^/?]+/conversations/[^/?]+$`),
    status: 502,
    max: 2,
    per: 'page',
    why: 'one recoverable leave failure per take-out confirm',
  }])
  try {
    const pageA = await ctxA.newPage()
    const pageB = await ctxB.newPage()
    consoleA.watch(pageA, 'A')
    consoleB.watch(pageB, 'B')

    await test.step('0. both sign in; nara creates two public channels and adds otto to one', async () => {
      await signIn(pageB, OTTO)
      await signIn(pageA, NARA)
      await createChannel(pageA, { name: SHARED, kind: 'public' })
      await openManage(pageA, SHARED, 'public')
      await addMember(pageA, 'otto')
      await pageA.getByRole('button', { name: MANAGE.close }).click()
      await expect(channelRow(pageB, SHARED)).toBeVisible({ timeout: SEEN_MS })
      await createChannel(pageA, { name: SOLO, kind: 'public' })
    })

    let agent!: Agent
    let credential = ''
    await test.step('1. nara creates her agent by "+ Criar agente"; the spec keeps the credential shown once', async () => {
      await openOwnAgents(pageA)
      await pageA.getByRole('button', { name: OWN_AGENTS.create, exact: true }).click()
      const dialog = pageA.getByRole('dialog', { name: AGENTS.createTitle })
      await dialog.getByLabel(AGENTS.fieldName).fill(AGENT)
      const created = pageA.getByRole('dialog', { name: AGENTS.createdTitle })
      // A creation refused by the policy (another spec may have it off for a moment) keeps the dialog open, and
      // "Criar agente" repeats (S4).
      await expect(async () => {
        if ((await created.count()) === 0) await dialog.getByRole('button', { name: AGENTS.create, exact: true }).click()
        await expect(created).toBeVisible({ timeout: 10_000 })
      }).toPass({ timeout: 120_000 })
      credential = await readCredential(created)
      agent = new Agent(credential)
      await created.getByRole('button', { name: AGENTS.done }).click()
      await expect(pageA.locator('[data-agent-credential]')).toHaveCount(0)
      await expect(ownAgent(pageA, AGENT)).toBeVisible({ timeout: SEEN_MS })
      await closeAccount(pageA)
    })

    const agentId = await whoami(credential)

    await test.step('2. nara adds the agent to both channels; it joins', async () => {
      await addAgentTo(pageA, agent, SHARED)
      await addAgentTo(pageA, agent, SOLO)
    })

    await test.step('3. U1: ravi, who does not operate the agent, gets the same 403 on both routes', async () => {
      const path = `/v1/agents/${encodeURIComponent(agentId)}/conversations`
      expect((await org('GET', path, ravi)).status).toBe(403)
      expect((await org('DELETE', `${path}/${encodeURIComponent('!nowhere:x')}`, ravi)).status).toBe(403)
    })

    await test.step('4. X4: the row opens editarSeu, which lists both channels', async () => {
      await openOwnAgents(pageA)
      const row = ownAgent(pageA, AGENT).getByRole('button')
      await expect(row.locator('.account-settings__access-entry-chevron')).toBeVisible()
      await row.click()
      const dialog = editDialog(pageA)
      await expect(dialog.getByLabel(AGENTS.fieldName)).toHaveValue(AGENT)
      await expect(conversationRow(dialog, SHARED)).toBeVisible({ timeout: 30_000 })
      await expect(conversationRow(dialog, SOLO)).toBeVisible()
      await expect(dialog.getByRole('button', { name: OWN_AGENT_EDIT.removeAgent })).toBeVisible()
      await expectNoProtocolLeak(pageA)
    })

    await test.step('5. X5: out of the channel without otto — the row goes; the cached count is dropped', async () => {
      const dialog = editDialog(pageA)
      await conversationRow(dialog, SOLO).getByRole('button', { name: OWN_AGENT_EDIT.takeOut }).click()
      const confirm = pageA.getByRole('alertdialog', { name: OWN_AGENT_EDIT.takeOutTitle(AGENT, SOLO) })
      await confirmTakeOut(confirm)
      await expect(conversationRow(dialog, SOLO)).toHaveCount(0)
      await expect(conversationRow(dialog, SHARED)).toBeVisible()
      await dialog.getByRole('button', { name: OWN_AGENT_EDIT.cancel, exact: true }).click()
      await expect(ownAgent(pageA, AGENT)).toContainText(OWN_AGENT_EDIT.count(1), { timeout: 30_000 })
    })

    await test.step('6. X5: out of the channel with otto — the list is empty, the count falls; both read the line', async () => {
      await ownAgent(pageA, AGENT).getByRole('button').click()
      const dialog = editDialog(pageA)
      await conversationRow(dialog, SHARED).getByRole('button', { name: OWN_AGENT_EDIT.takeOut }).click()
      const confirm = pageA.getByRole('alertdialog', { name: OWN_AGENT_EDIT.takeOutTitle(AGENT, SHARED) })
      await confirmTakeOut(confirm)
      await expect(dialog.getByText(OWN_AGENT_EDIT.empty, { exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(dialog.getByLabel(AGENTS.fieldName)).toBeFocused()
      await dialog.getByRole('button', { name: OWN_AGENT_EDIT.cancel, exact: true }).click()
      await expect(ownAgent(pageA, AGENT)).toContainText(OWN_AGENT_EDIT.count(0), { timeout: 30_000 })
      await closeAccount(pageA)
      await channelRow(pageA, SHARED).click()
      await channelRow(pageB, SHARED).click()
      await expect(exitLine(pageA, AGENT)).toHaveText(AGENT_EXIT.operatorByYou(AGENT), { timeout: SEEN_MS })
      await expect(exitLine(pageB, AGENT)).toHaveText(operatorLine(AGENT), { timeout: SEEN_MS })
    })

    await test.step('7. X5 (dec. 15): nara renames and recolours the agent', async () => {
      await openOwnAgents(pageA)
      await ownAgent(pageA, AGENT).getByRole('button').click()
      const dialog = editDialog(pageA)
      await dialog.getByLabel(AGENTS.fieldName).fill(RENAMED)
      await dialog.getByRole('radio', { name: OWN_AGENT_EDIT.colorMalva }).click()
      await dialog.getByRole('button', { name: AGENTS.save, exact: true }).click()
      await expect(dialog).toHaveCount(0, { timeout: 30_000 })
      await expect(ownAgent(pageA, RENAMED)).toBeVisible({ timeout: SEEN_MS })
      await expect(ownAgent(pageA, RENAMED).locator('[data-agent-avatar]')).toHaveAttribute('data-agent-color', 'malva', { timeout: SEEN_MS })
    })

    await test.step('8. X8: the reissue of today; the old credential stops working', async () => {
      await ownAgent(pageA, RENAMED).getByRole('button').click()
      const dialog = editDialog(pageA)
      await dialog.getByRole('button', { name: AGENTS.reissueCredential }).click()
      await pageA.getByRole('alertdialog').getByRole('button', { name: AGENTS.reissue, exact: true }).click()
      const reissued = pageA.getByRole('dialog', { name: AGENTS.reissuedTitle })
      const fresh = await readCredential(reissued)
      expect(fresh).not.toBe(credential)
      await reissued.getByRole('button', { name: AGENTS.done }).click()
      await expect(pageA.locator('[data-agent-credential]')).toHaveCount(0)
      await expect(ownAgent(pageA, RENAMED)).toBeVisible()
      await expect
        .poll(async () => (await fetch(`${HOMESERVER}/_matrix/client/v3/account/whoami`, { headers: { Authorization: `Bearer ${credential}` } })).status, {
          timeout: 30_000,
        })
        .toBe(401)
    })

    // Z1 (PLANO-ADMIN §8.21) supersedes "on the narrow window the row opens nothing": with this project's fine pointer the
    // narrow row is the wide one's button; the coarse pointer is own-agent-edit.narrow.spec.ts.
    await test.step('9. Z1: on the narrow window with a fine pointer the row is still the button of the edit', async () => {
      await pageA.setViewportSize({ width: 390, height: 844 })
      await expect(async () => {
        await expect(pageA.locator('.account-screen').getByRole('list', { name: OWN_AGENTS.entry }).getByRole('listitem').filter({ hasText: RENAMED }).getByRole('button')).toHaveCount(1)
      }).toPass({ timeout: 30_000 })
      await pageA.setViewportSize({ width: 1280, height: 720 })
      await expect(ownAgent(pageA, RENAMED).getByRole('button')).toBeVisible({ timeout: 30_000 })
    })

    await test.step('10. X7: "Remover agente" — Cancelar goes back to the edit; Remover takes it out of the list', async () => {
      await ownAgent(pageA, RENAMED).getByRole('button').click()
      const dialog = editDialog(pageA)
      await dialog.getByRole('button', { name: OWN_AGENT_EDIT.removeAgent }).click()
      const confirm = pageA.getByRole('alertdialog', { name: OWN_AGENT_EDIT.removeTitle(RENAMED) })
      await confirm.getByRole('button', { name: OWN_AGENT_EDIT.cancel, exact: true }).click()
      await expect(confirm).toHaveCount(0)
      await expect(dialog.getByLabel(AGENTS.fieldName)).toHaveValue(RENAMED)
      await dialog.getByRole('button', { name: OWN_AGENT_EDIT.removeAgent }).click()
      await confirm.getByRole('button', { name: AGENTS.removeConfirm, exact: true }).click()
      await expect(confirm).toHaveCount(0, { timeout: 30_000 })
      await expect(ownAgent(pageA, RENAMED)).toHaveCount(0, { timeout: SEEN_MS })
    })

    await test.step('P1: no protocol id on either screen', async () => {
      await expectNoProtocolLeak(pageA, pageB)
    })

    consoleA.expectClean()
    consoleB.expectClean()
  } finally {
    await ctxA.close()
    await ctxB.close()
    await deleteSharedRooms('nara', 'otto').catch(() => undefined)
  }
})
