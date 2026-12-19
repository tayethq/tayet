import { test, expect, type Locator, type Page } from '@playwright/test'
import { freshUsers } from '../test/support/fresh-users'
import { mintOidcSession } from '../test/support/mint-oidc'
import { admitToOrg, joinOrgChannel, orgSystemSession } from '../test/support/org-membership'
import { ESCROW_URL } from '../test/support/stack-env'
import { createRoom, HOMESERVER, invite, join, setDisplayName, whoami } from '../test/support/synapse'
import { JOAO, LARA, ROSA, TEO } from './fixtures/users'
import { accountSettings, closeAccount } from './support/account'
import { adminNav, closeAdmin, openAdmin, openAdminOverview, personRow, rowAction } from './support/admin'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { ADMIN, ADMIN_AGENTS, ADMIN_AGENTS_PAGE, AGENT_EXIT, AGENTS, OWN_AGENTS, PANEL, PEOPLE } from './support/labels'
import { signIn } from './support/login'
import { channelRow, messages, orgChannel, title } from './support/workspace'

// Agents in the Admin, subslice 2a-2 (PLANO-ADMIN §8.13; organization-admin.md §8.3; ADR-120 Proposto): lara, the
// admin `up` leaves, transfers an agent from one person to teo (the dialog shows the numbers; the list shows the
// agent operated by teo), removes a person with "Remover junto" (the person and the agent leave the list), and
// removes another with "Remover e transferir" (the agent stays, operated by teo). teo signs in once so he is a
// joined member who can operate agents (K14). The people removed are fresh per run, with no sidecar (the molde of
// agent-forms.spec.ts): a removed person never comes back to #all, so a static user could not be removed twice.
//
// Subslice 2a-3 (PLANO-ADMIN §8.13 M1, M2, L1–L3, P7–P10; workspace.md §39; account-access.md §18): rosa (a member)
// and joao (a guest) read the conversations the agents leave. The transfer to teo leaves a conversation teo is not
// in: rosa reads the line with teo's name, joao the line without a name, and the agent's panel is gone. "Remover
// junto" leaves the removal line. teo opens "Sua conta", sees "Precisa de credencial nova", generates the credential
// (the step with the intro of L3) and, on the narrow window, reads "Gere a credencial no computador".
//
// Subslice 2b-2 (PLANO-ADMIN §8.16; organization-admin.md §8.3 items 5 and 6; account-access.md §18.4 item 4): lara
// opens "Agentes" (the list with the operator, the conversations and "(você)" on her own agent), turns the policy off
// (the switch and the card text move, and a raw create with teo's token gets the policy's 403) and on again, and
// creates an agent for teo (no credential shows; the list shows teo; teo reads "Precisa de credencial nova"). N8: the
// policy is global state of the stack; this spec is the only one that writes it, runs in the serial phase of the CI
// (after the parallel run, with 1 worker), and gives it back to members in afterAll, failure or not.
//
// Subslice 2b-3 (PLANO-ADMIN §8.17 S1, S3, S4; account-access.md §18.3 items 5 and 7, §18.5 item 2): teo creates his
// own agent from "+ Criar agente" in "Sua conta" (no operator field; the credential shows) and keeps "Seus agentes"
// open; lara turns the policy off and teo's "+ Criar agente" goes by the sync, with the sentence of creating off; lara
// still sees "+ Criar agente" in her own "Sua conta" (S1); lara turns it on and teo's comes back. On the narrow window
// teo reads "Criar agente" with "Disponível no computador".
//
// Secrets: the credential is in the DOM while the dialog is open → no trace, video or screenshot.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

test.afterAll(async () => {
  const admin = (await mintOidcSession('lara', 'larapass123')).accessToken
  const res = await org('PUT', '/v1/org/policy', admin, { agents: 'members' })
  expect(res.status).toBe(200)
})

const suffix = Math.random().toString(36).slice(2, 7)
// The name #all carries for teo changes with the first sign-in (the directory's name, then the account's): any case.
const TEO_NAME = /teo/i
const operatedByTeo = new RegExp(`${AGENTS.operatedBy('')}teo`, 'i')

interface Operated {
  person: string
  personName: string
  agent: string
  agentName: string
  roomName?: string
}

// A Dex user's id: its localpart is the Dex username (infra/dev-stack/mas/config.yaml, claims_imports), on the
// server of a known id. Only ever handed to the server; never asserted on screen.
const dexId = (localpart: string, known: string): string => `@${localpart}${known.slice(known.indexOf(':'))}`

// The agent writes its pinned panel with the credential it was born with (ADR-091 dec. 12: a message of its own type
// related to the room's creation event). The room is in the clear, so a reader who joins later reads it.
async function writePanel(token: string, roomId: string, text: string): Promise<void> {
  const auth = { Authorization: `Bearer ${token}` }
  const state = await fetch(`${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`, { headers: auth })
  expect(state.status).toBe(200)
  const create = ((await state.json()) as Array<{ type: string; event_id: string }>).find((e) => e.type === 'm.room.create')!
  const res = await fetch(`${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/panel-${Date.now()}`, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgtype: 'io.tayet.panel', body: text, 'io.tayet.panel': {}, 'm.relates_to': { rel_type: 'io.tayet.panel', event_id: create.event_id } }),
  })
  expect(res.status).toBe(200)
}

const org = (method: string, path: string, token: string, body?: unknown): Promise<Response> =>
  fetch(`${ESCROW_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

// A fresh member of the organization, joined to #all with a name, who operates a new agent: the agent is born with
// lara as its operator (creation for someone else is 2b), joins a room of the person when `room` (with the
// `readers` invited, and its panel when `panel`), and is transferred to the person by the org's verb.
async function operatedAgent(
  admin: string,
  label: string,
  room: boolean,
  readers: string[] = [],
  panel?: string,
): Promise<Operated> {
  const [p] = await freshUsers([`oa${label}`])
  const person = await whoami(p.token)
  const personName = `Pessoa ${label.toUpperCase()} ${suffix}`
  await setDisplayName(p.token, person, personName)
  await admitToOrg(p.token)
  await join(p.token, (await orgSystemSession()).roomId)
  const agentName = `Agente ${label.toUpperCase()} ${suffix}`
  const created = await org('POST', '/v1/agents', admin, { name: agentName })
  expect(created.status).toBe(201)
  const { userId: agent, token } = (await created.json()) as { userId: string; token: string }
  const roomName = room ? `agentes-${label}-${suffix}` : undefined
  if (roomName) {
    const roomId = await createRoom(p.token, { name: roomName })
    await invite(p.token, roomId, agent)
    await join(token, roomId)
    if (panel) await writePanel(token, roomId, panel)
    // The readers' connected clients take the invite (ADR-044).
    for (const reader of readers) await invite(p.token, roomId, dexId(reader, person))
  }
  const moved = await org('POST', `/v1/agents/${encodeURIComponent(agent)}/transfer`, admin, { to: person })
  expect(moved.status).toBe(200)
  return { person, personName, agent, agentName, ...(roomName && { roomName }) }
}

// The agent's exit line in the open conversation (workspace.md §39), by the agent's name.
const exitLine = (page: Page, agentName: string): Locator => messages(page).locator('[data-agent-exit]').filter({ hasText: agentName })
// The transfer line with whatever name #all carries for teo.
const transferToTeo = (agentName: string): RegExp => {
  const [before, after] = AGENT_EXIT.transfer(agentName, '\u0000').split('\u0000')
  return new RegExp(`^${escape(before!)}teo.*${escape(after!)}$`, 'i')
}
const ownAgent = (page: Page, agentName: string): Locator =>
  page.getByRole('list', { name: OWN_AGENTS.entry }).getByRole('listitem').filter({ hasText: agentName })

// The counts line with whatever name #all carries for teo (the label's own text around it).
const escape = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const counts = (n: number, m: number): RegExp => {
  const [before, after] = ADMIN_AGENTS.countsOne(n, '\u0000', m).split('\u0000')
  return new RegExp(`${escape(before!)}.+${escape(after!)}`)
}

const picker = (dialog: Locator): Locator => dialog.getByRole('combobox', { name: ADMIN_AGENTS.transferTo })
async function chooseTeo(page: Page, dialog: Locator): Promise<void> {
  await picker(dialog).click()
  await page.getByRole('listbox', { name: ADMIN_AGENTS.transferPeople }).getByRole('option', { name: TEO_NAME }).click()
}

test('org admin agents: transfer, remove along, remove and transfer; the exit lines and "Seus agentes"', async ({ browser }) => {
  test.setTimeout(600_000)
  const admin = (await mintOidcSession('lara', 'larapass123')).accessToken
  // lara creates the agents: whoever creates one for themself has to have joined #all (ADR-120 dec. 1).
  await joinOrgChannel(admin)
  const left: string[] = []
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const ctxC = await browser.newContext()
  const ctxD = await browser.newContext()
  const consoleA = new ConsoleLedger('lara', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleB = new ConsoleLedger('teo', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleC = new ConsoleLedger('rosa', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleD = new ConsoleLedger('joao', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  try {
    const pageA = await ctxA.newPage()
    const pageB = await ctxB.newPage()
    const pageC = await ctxC.newPage()
    const pageD = await ctxD.newPage()
    consoleA.watch(pageA, 'A')
    consoleB.watch(pageB, 'B')
    consoleC.watch(pageC, 'C')
    consoleD.watch(pageD, 'D')

    await test.step('0. teo signs in, so he has joined #all and can operate agents; rosa and joao sign in to read', async () => {
      await signIn(pageB, TEO)
      await expect(orgChannel(pageB)).toBeVisible({ timeout: 60_000 })
      await signIn(pageC, ROSA)
      await expect(orgChannel(pageC)).toBeVisible({ timeout: 60_000 })
      await signIn(pageD, JOAO)
      await expect(title(pageD)).toBeVisible({ timeout: 60_000 })
    })

    const PANEL_TEXT = `Fila da semana ${suffix}`
    const [one, two, three] = [
      await operatedAgent(admin, 'a', true, ['rosa', 'joao'], PANEL_TEXT),
      await operatedAgent(admin, 'b', true, ['rosa']),
      await operatedAgent(admin, 'c', false),
    ]

    await test.step('rosa and joao are in the room of the first agent and see its panel', async () => {
      for (const page of [pageC, pageD]) {
        await channelRow(page, one.roomName!).click({ timeout: 60_000 })
        await expect(page.getByRole('region', { name: PANEL.section(one.agentName) })).toContainText(PANEL_TEXT, { timeout: 60_000 })
      }
    })
    left.push(one.agent, three.agent)

    await test.step('lara opens Pessoas: each agent is operated by its person', async () => {
      await signIn(pageA, LARA)
      await expect(orgChannel(pageA)).toBeVisible({ timeout: 60_000 })
      await openAdmin(pageA)
      for (const o of [one, two, three]) {
        await expect(personRow(pageA, o.agentName)).toContainText(AGENTS.operatedBy(o.personName), { timeout: 60_000 })
      }
    })

    await test.step('1. transfer from the person to teo: the dialog shows the numbers; the list shows teo', async () => {
      await rowAction(pageA, one.agentName, ADMIN_AGENTS.transfer)
      const dialog = pageA.getByRole('alertdialog', { name: ADMIN_AGENTS.transferTitle(one.agentName) })
      await expect(dialog.getByText(AGENTS.operatedBy(one.personName))).toBeVisible()
      const commit = dialog.getByRole('button', { name: ADMIN_AGENTS.transfer, exact: true })
      await expect(commit).toHaveAttribute('aria-disabled', 'true')
      await chooseTeo(pageA, dialog)
      // teo is in none of the person's rooms: the agent stays in 0 and leaves 1.
      await expect(dialog).toContainText(counts(0, 1), { timeout: 30_000 })
      await expect(commit).not.toHaveAttribute('aria-disabled', 'true')
      await commit.click()
      await expect(dialog).toHaveCount(0, { timeout: 30_000 })
      await expect(personRow(pageA, one.agentName)).toContainText(operatedByTeo, { timeout: 60_000 })
    })

    await test.step('1b. the conversation teo is not in: rosa reads the line with his name, joao without, and the panel is gone', async () => {
      await expect(exitLine(pageC, one.agentName)).toHaveText(transferToTeo(one.agentName), { timeout: 60_000 })
      await expect(exitLine(pageD, one.agentName)).toHaveText(AGENT_EXIT.transferNoName(one.agentName), { timeout: 60_000 })
      for (const page of [pageC, pageD]) await expect(page.getByRole('region', { name: PANEL.section(one.agentName) })).toHaveCount(0)
    })

    await test.step('2. remove a person with "Remover junto": the person and the agent leave the list', async () => {
      await rowAction(pageA, two.personName, ADMIN.removeFromOrg)
      const confirm = pageA.getByRole('alertdialog', { name: PEOPLE.remove(two.personName) })
      await expect(confirm.getByRole('radio', { name: new RegExp(`^${ADMIN_AGENTS.removeAlong}`) })).toBeChecked()
      await expect(confirm.getByText(two.agentName)).toBeVisible()
      await confirm.getByRole('button', { name: PEOPLE.removeConfirm, exact: true }).click()
      await expect(confirm).toHaveCount(0, { timeout: 30_000 })
      await expect(personRow(pageA, two.personName)).toHaveCount(0, { timeout: 60_000 })
      await expect(personRow(pageA, two.agentName)).toHaveCount(0, { timeout: 60_000 })
    })

    await test.step('2b. the conversation of the agent removed along gets the removal line, with the agent\'s name', async () => {
      await channelRow(pageC, two.roomName!).click({ timeout: 60_000 })
      await expect(exitLine(pageC, two.agentName)).toHaveText(AGENT_EXIT.removal(two.agentName), { timeout: 90_000 })
    })

    await test.step('3. remove a person with "Remover e transferir": the agent stays, operated by teo', async () => {
      await rowAction(pageA, three.personName, ADMIN.removeFromOrg)
      const confirm = pageA.getByRole('alertdialog', { name: PEOPLE.remove(three.personName) })
      await confirm.getByRole('radio', { name: new RegExp(`^${ADMIN_AGENTS.transferAlong}`) }).check()
      const commit = confirm.getByRole('button', { name: ADMIN_AGENTS.removeAndTransfer, exact: true })
      await expect(commit).toHaveAttribute('aria-disabled', 'true')
      await chooseTeo(pageA, confirm)
      // Several agents use the plural line; this person operates one.
      await expect(confirm).toContainText(counts(0, 0), { timeout: 30_000 })
      await commit.click()
      await expect(confirm).toHaveCount(0, { timeout: 30_000 })
      await expect(personRow(pageA, three.personName)).toHaveCount(0, { timeout: 60_000 })
      await expect(personRow(pageA, three.agentName)).toContainText(operatedByTeo, { timeout: 60_000 })
    })

    await test.step('4. teo, in "Sua conta": "Precisa de credencial nova", "Gerar credencial" and the new credential', async () => {
      const account = await accountSettings(pageB)
      await account.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
      const received = ownAgent(pageB, one.agentName)
      await expect(received).toContainText(OWN_AGENTS.needsCredential, { timeout: 60_000 })
      await received.getByRole('button', { name: OWN_AGENTS.generate }).click()
      const dialog = pageB.getByRole('dialog', { name: OWN_AGENTS.generatedTitle })
      await expect(dialog.getByText(OWN_AGENTS.generatedIntro)).toBeVisible({ timeout: 30_000 })
      await expect(dialog.getByText(AGENTS.credentialOnce)).toBeVisible()
      await dialog.getByRole('button', { name: AGENTS.done, exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(ownAgent(pageB, three.agentName)).toContainText(OWN_AGENTS.needsCredential, { timeout: 60_000 })
    })

    // Z2 (PLANO-ADMIN §8.21): with this project's fine pointer the narrow window keeps "Gerar credencial"; the coarse
    // pointer's "Gere a credencial no computador" is in account-own-agents.test.tsx.
    await test.step('4b. on the narrow window with a fine pointer, the received agent keeps "Gerar credencial"', async () => {
      await pageB.setViewportSize({ width: 390, height: 844 })
      const narrowRow = ownAgent(pageB, three.agentName)
      await expect(async () => {
        await expect(pageB.locator('.account-screen').getByRole('list', { name: OWN_AGENTS.entry })).toBeVisible({ timeout: 1_000 })
        await expect(narrowRow.getByRole('button', { name: OWN_AGENTS.generate })).toBeVisible({ timeout: 1_000 })
      }).toPass({ timeout: 30_000 })
      await expect(narrowRow).not.toContainText(OWN_AGENTS.generateOnComputer)
    })

    await test.step('P1: no protocol id on any screen', async () => {
      await expectNoProtocolLeak(pageA, pageB, pageC, pageD)
    })

    consoleA.expectClean()
    consoleB.expectClean()
    consoleC.expectClean()
    consoleD.expectClean()
  } finally {
    for (const agent of left) await org('DELETE', `/v1/agents/${encodeURIComponent(agent)}`, admin).catch(() => undefined)
    await ctxA.close()
    await ctxB.close()
    await ctxC.close()
    await ctxD.close()
  }
})

// The access token of the session signed in on `page` (teo is a Dex user: no MAS password to mint one headless). It
// stays in the test's memory for one raw request; never logged or asserted.
const sessionToken = (page: Page): Promise<string> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }).accessToken ?? '')

// The live agent of the organization with this name, read from the org's list and #all (for the cleanup).
async function agentNamed(admin: string, name: string): Promise<string | undefined> {
  const listed = await org('GET', '/v1/org/agents', admin)
  if (!listed.ok) return undefined
  const { roomId } = await orgSystemSession()
  for (const { userId } of ((await listed.json()) as { agents: Array<{ userId: string }> }).agents) {
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/io.tayet.member/${encodeURIComponent(userId.slice(1))}`
    const res = await fetch(`${HOMESERVER}${path}`, { headers: { Authorization: `Bearer ${admin}` } })
    if (res.ok && ((await res.json()) as { name?: unknown }).name === name) return userId
  }
  return undefined
}

// The Admin's "Agentes" (2b-2): the row by the agent's name, never a substring of another row's.
const agentsTable = (page: Page): Locator => page.getByRole('table', { name: ADMIN_AGENTS_PAGE.nav })
const agentRow = (page: Page, name: string): Locator =>
  agentsTable(page).getByRole('row').filter({ has: page.locator('.admin-people__name', { hasText: new RegExp(`^${escape(name)}$`) }) })

test('org admin agents page: the list, the policy switch, and the create for someone else', async ({ browser }) => {
  test.setTimeout(420_000)
  const admin = (await mintOidcSession('lara', 'larapass123')).accessToken
  await joinOrgChannel(admin)
  const created: string[] = []
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const consoleA = new ConsoleLedger('lara', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleB = new ConsoleLedger('teo', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  try {
    const pageA = await ctxA.newPage()
    const pageB = await ctxB.newPage()
    consoleA.watch(pageA, 'A')
    consoleB.watch(pageB, 'B')

    // lara's own agent, in one conversation of hers.
    const ownName = `Agente de Lara ${suffix}`
    const made = await org('POST', '/v1/agents', admin, { name: ownName })
    expect(made.status).toBe(201)
    const { userId: own, token: ownToken } = (await made.json()) as { userId: string; token: string }
    created.push(own)
    const roomId = await createRoom(admin, { name: `agentes-pagina-${suffix}` })
    await invite(admin, roomId, own)
    await join(ownToken, roomId)

    await test.step('0. teo signs in, so he has joined #all (then only the policy refuses his own create)', async () => {
      await signIn(pageB, TEO)
      await expect(orgChannel(pageB)).toBeVisible({ timeout: 60_000 })
    })

    await test.step('1. lara opens "Agentes": the list with the operator and the conversations, "(você)" on her agent', async () => {
      await signIn(pageA, LARA)
      await expect(orgChannel(pageA)).toBeVisible({ timeout: 60_000 })
      await openAdminOverview(pageA)
      await adminNav(pageA).getByRole('button', { name: ADMIN_AGENTS_PAGE.nav }).click()
      await expect(adminNav(pageA).getByRole('button', { name: ADMIN_AGENTS_PAGE.nav })).toHaveAttribute('aria-current', 'page')
      const row = agentRow(pageA, ownName)
      // lara's name as #all carries it, then " (você)".
      await expect(row.getByRole('cell').nth(1)).toHaveText(new RegExp(`^.+${escape(ADMIN.self(''))}$`), { timeout: 60_000 })
      await expect(row.getByRole('cell').nth(2)).toHaveText(ADMIN_AGENTS_PAGE.inConversations(1), { timeout: 60_000 })
    })

    await test.step('2. lara turns the policy off: the switch and the text move; teo\'s raw create gets the policy\'s 403; on again', async () => {
      const toggle = pageA.getByRole('switch', { name: ADMIN_AGENTS_PAGE.policy })
      await expect(toggle).toHaveAttribute('aria-checked', 'true')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-checked', 'false', { timeout: 30_000 })
      await expect(pageA.getByText(ADMIN_AGENTS_PAGE.policyOff)).toBeVisible()
      const refused = await org('POST', '/v1/agents', await sessionToken(pageB), { name: `Agente recusado ${suffix}` })
      expect(refused.status).toBe(403)
      expect(((await refused.json()) as { reason?: unknown }).reason).toBe('policy')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 })
      await expect(pageA.getByText(ADMIN_AGENTS_PAGE.policyOn)).toBeVisible()
    })

    const forTeo = `Agente para Teo ${suffix}`
    await test.step('3. lara creates an agent for teo: no credential shows, and the list shows teo', async () => {
      await pageA.getByRole('button', { name: AGENTS.add, exact: true }).click()
      const dialog = pageA.getByRole('dialog', { name: AGENTS.add })
      await dialog.getByLabel(AGENTS.fieldName).fill(forTeo)
      const field = dialog.getByRole('combobox', { name: ADMIN_AGENTS_PAGE.fieldOperator })
      const [before, after] = ADMIN_AGENTS_PAGE.operatorSelf('\u0000').split('\u0000')
      await expect(field).toHaveValue(new RegExp(`^${escape(before!)}.+${escape(after!)}$`))
      await field.click()
      await pageA.getByRole('listbox', { name: ADMIN_AGENTS.transferPeople }).getByRole('option', { name: TEO_NAME }).click()
      await dialog.getByRole('button', { name: AGENTS.create, exact: true }).click()
      await expect(dialog).toHaveCount(0, { timeout: 30_000 })
      await expect(pageA.locator('[data-agent-credential]')).toHaveCount(0)
      await expect(agentRow(pageA, forTeo).getByRole('cell').nth(1)).toHaveText(TEO_NAME, { timeout: 60_000 })
    })

    await test.step('3b. teo reads "Precisa de credencial nova" in "Sua conta"', async () => {
      const account = await accountSettings(pageB)
      await account.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
      await expect(ownAgent(pageB, forTeo)).toContainText(OWN_AGENTS.needsCredential, { timeout: 60_000 })
    })

    await test.step('P1: no protocol id on any screen', async () => {
      await expectNoProtocolLeak(pageA, pageB)
    })

    consoleA.expectClean()
    consoleB.expectClean()
  } finally {
    const forTeoId = await agentNamed(admin, `Agente para Teo ${suffix}`)
    if (forTeoId) created.push(forTeoId)
    for (const agent of created) await org('DELETE', `/v1/agents/${encodeURIComponent(agent)}`, admin).catch(() => undefined)
    await ctxA.close()
    await ctxB.close()
  }
})

test('own agents: the member creates from "Sua conta", and "+ Criar agente" follows the policy by the sync', async ({ browser }) => {
  test.setTimeout(420_000)
  const admin = (await mintOidcSession('lara', 'larapass123')).accessToken
  await joinOrgChannel(admin)
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const consoleA = new ConsoleLedger('lara', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleB = new ConsoleLedger('teo', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const mine = `Agente do Teo ${suffix}`
  const createIn = (page: Page): Locator => page.getByRole('button', { name: OWN_AGENTS.create, exact: true })
  const creationOff = (page: Page): Locator => page.getByText(OWN_AGENTS.creationOff, { exact: true })
  try {
    const pageA = await ctxA.newPage()
    const pageB = await ctxB.newPage()
    consoleA.watch(pageA, 'A')
    consoleB.watch(pageB, 'B')

    await test.step('0. both sign in; the policy starts at members', async () => {
      await signIn(pageB, TEO)
      await expect(orgChannel(pageB)).toBeVisible({ timeout: 60_000 })
      await signIn(pageA, LARA)
      await expect(orgChannel(pageA)).toBeVisible({ timeout: 60_000 })
      const reset = await org('PUT', '/v1/org/policy', admin, { agents: 'members' })
      expect(reset.status).toBe(200)
    })

    await test.step('1. teo creates his agent by "+ Criar agente": no operator field, the credential shows, the list has it', async () => {
      const account = await accountSettings(pageB)
      await account.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
      await createIn(pageB).click()
      const dialog = pageB.getByRole('dialog', { name: AGENTS.createTitle })
      await expect(dialog.getByRole('combobox', { name: ADMIN_AGENTS_PAGE.fieldOperator })).toHaveCount(0)
      await dialog.getByLabel(AGENTS.fieldName).fill(mine)
      await dialog.getByRole('button', { name: AGENTS.create, exact: true }).click()
      const created = pageB.getByRole('dialog', { name: AGENTS.createdTitle })
      await expect(created.locator('[data-agent-credential]')).not.toBeEmpty({ timeout: 30_000 })
      await created.getByRole('button', { name: AGENTS.done }).click()
      await expect(ownAgent(pageB, mine)).toBeVisible({ timeout: 60_000 })
      await expect(createIn(pageB)).toBeVisible()
      await expect(creationOff(pageB)).toHaveCount(0)
    })

    await test.step('2. lara turns the policy off: teo\'s "+ Criar agente" goes by the sync, with the sentence', async () => {
      await openAdminOverview(pageA)
      await adminNav(pageA).getByRole('button', { name: ADMIN_AGENTS_PAGE.nav }).click()
      const toggle = pageA.getByRole('switch', { name: ADMIN_AGENTS_PAGE.policy })
      await expect(toggle).toHaveAttribute('aria-checked', 'true')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-checked', 'false', { timeout: 30_000 })
      await expect(createIn(pageB)).toHaveCount(0, { timeout: 30_000 })
      await expect(creationOff(pageB)).toBeVisible()
      await expect(ownAgent(pageB, mine)).toBeVisible()
    })

    await test.step('3. S1: lara, with the policy off, still sees "+ Criar agente" in her "Sua conta"', async () => {
      await closeAdmin(pageA)
      const account = await accountSettings(pageA)
      await account.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
      await expect(createIn(pageA)).toBeVisible()
      await expect(creationOff(pageA)).toHaveCount(0)
      await closeAccount(pageA)
    })

    await test.step('4. lara turns it on again: teo\'s "+ Criar agente" comes back by the sync', async () => {
      await openAdminOverview(pageA)
      await adminNav(pageA).getByRole('button', { name: ADMIN_AGENTS_PAGE.nav }).click()
      const toggle = pageA.getByRole('switch', { name: ADMIN_AGENTS_PAGE.policy })
      await expect(toggle).toHaveAttribute('aria-checked', 'false')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 })
      await expect(createIn(pageB)).toBeVisible({ timeout: 30_000 })
      await expect(creationOff(pageB)).toHaveCount(0)
    })

    // Z2 (PLANO-ADMIN §8.21): with this project's fine pointer the narrow window keeps "+ Criar agente"; the coarse
    // pointer's "Criar agente" with "Disponível no computador" is in account-own-agents-create.test.tsx.
    await test.step('5. on the narrow window with a fine pointer: "+ Criar agente", as on the wide window', async () => {
      await pageB.setViewportSize({ width: 390, height: 844 })
      await expect(async () => {
        await expect(pageB.locator('.account-screen').getByRole('button', { name: OWN_AGENTS.create, exact: true })).toBeVisible({ timeout: 1_000 })
      }).toPass({ timeout: 30_000 })
      await expect(pageB.locator('.account-screen .account-settings__desktop-only')).toHaveCount(0)
    })

    await test.step('P1: no protocol id on any screen', async () => {
      await expectNoProtocolLeak(pageA, pageB)
    })

    consoleA.expectClean()
    consoleB.expectClean()
  } finally {
    const id = await agentNamed(admin, mine)
    if (id) await org('DELETE', `/v1/agents/${encodeURIComponent(id)}`, admin).catch(() => undefined)
    await ctxA.close()
    await ctxB.close()
  }
})
