import { test, expect, type Locator, type Page } from '@playwright/test'
import { APP_URL, escapeRegExp } from '../test/support/stack-env'
import { HOMESERVER } from '../test/support/synapse'
import { DORA, EGON } from './fixtures/users'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { ACCOUNT, ACCOUNT_PHONE, AGENT_EXIT, AGENTS, APP, MANAGE, OWN_AGENT_EDIT, OWN_AGENT_NARROW, OWN_AGENTS } from './support/labels'
import { signIn } from './support/login'
import { addMember, closePicker, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { channelRow, messages } from './support/workspace'

// Phone project, subslice 2c-3 (PLANO-ADMIN §8.21 Z1 to Z7; account-access.md §18.5 items 2 to 5; ADR-120 Proposto). dora,
// a member, works on two windows of 390×844. On the one with a fine pointer (no touch), "+ Criar agente" opens the wide
// dialog over the stack (Z2): she creates her agent there, and the spec keeps the credential to play the agent by raw
// fetch (the molde of own-agent-edit.spec.ts). She puts it in two public channels, one with egon, on the wide window;
// back at 390, the row opens `editarSeu` (Z1). On the window with a coarse pointer (the project's touch emulation), the
// row opens the `agente` screen (Z3): its conversations, "Tirar" on the one with egon through the sheet (Z4), and egon
// reads the line of the exit; then "Remover agente" through its sheet, and the stack is back on "Seus agentes" without
// the agent. Each screen and each sheet is one entry of the history (Z7). The spec never writes the organization's
// policy; a creation refused by it is repeated, as the dialog allows (S4).
//
// Secrets: the credential is in the DOM while the dialog is open → no trace, video or screenshot.
test.use({ trace: 'off', video: 'off', screenshot: 'off', actionTimeout: 30_000 })

const suffix = Math.random().toString(36).slice(2, 7)
const AGENT = `Conferente ${suffix}`
const SHARED = `conferencia-${suffix}`
const SOLO = `pendencias-${suffix}`
const SEEN_MS = 60_000
const PHONE = { width: 390, height: 844 }
const WIDE = { width: 1280, height: 800 }

const depth = (page: Page) => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0)
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const coarse = (page: Page) => page.evaluate(() => matchMedia('(pointer: coarse)').matches)
const escape = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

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

const ownAgent = (page: Page, name: string): Locator =>
  page.getByRole('list', { name: OWN_AGENTS.entry }).getByRole('listitem').filter({ hasText: name })
const exitLine = (page: Page, agentName: string): Locator => messages(page).locator('[data-agent-exit]').filter({ hasText: agentName })
// egon reads dora's name, whatever name #all carries for her (the directory's, then the account's).
const operatorLine = (agentName: string): RegExp => {
  const [before, after] = AGENT_EXIT.operator(agentName, '\u0000').split('\u0000')
  return new RegExp(`^${escape(before!)}.*dora.*${escape(after!)}$`, 'i')
}

// "Sua conta" → "Seus agentes" on the narrow window: two entries of the stack.
async function openOwnAgents(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: APP.account, exact: true }).click()
  const account = region(page, ACCOUNT.dialog)
  await account.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
  const agents = region(page, OWN_AGENTS.entry)
  await expect(async () => {
    await expect(agents).toBeVisible()
    expect(await depth(page)).toBe(2)
  }).toPass({ timeout: 10_000 })
  return agents
}

// To 390×844 with a conversation selected: the stack follows the resize and shows it as the chat screen, one entry.
// The final state is read in one assertion (the resize and the stack's push land apart).
async function narrowFromChat(page: Page): Promise<void> {
  await page.setViewportSize(PHONE)
  await expect(async () => {
    expect(await depth(page)).toBe(1)
    await expect(page.getByRole('button', { name: ACCOUNT_PHONE.back, exact: true })).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
}

// Down to the list by the back of the screen in front, one entry at a time: out of "Sua conta", or out of the chat
// screen. Not the browser's back: an entry pushed by a resize, with no gesture, may be one Chromium's back skips.
async function backToList(page: Page): Promise<void> {
  await expect(async () => {
    if ((await depth(page)) > 0) await page.getByRole('button', { name: ACCOUNT_PHONE.back, exact: true }).first().click({ timeout: 2_000 })
    expect(await depth(page)).toBe(0)
  }).toPass({ timeout: 30_000 })
  await expect(region(page, ACCOUNT.dialog)).toHaveCount(0)
  await expect(page.getByRole('button', { name: APP.account, exact: true })).toBeVisible()
}

async function confirmTakeOut(touch: Page, sheet: Locator): Promise<void> {
  const button = sheet.getByRole('button', { name: OWN_AGENT_NARROW.takeOut, exact: true })
  const alert = sheet.getByRole('alert')

  for (const retry of [false, true]) {
    if (retry) await expect(button).not.toHaveAttribute('aria-disabled', { timeout: 30_000 })
    await button.click()
    let showedError = false
    await expect(async () => {
      showedError = await alert.isVisible()
      if (showedError) return

      expect(await sheet.count(), 'take-out sheet closes or shows an error').toBe(0)
      expect(await depth(touch)).toBe(3)
    }).toPass({ timeout: 30_000 })
    if (!showedError) return

    await expect(alert).toHaveText(OWN_AGENT_EDIT.failed)
    expect(retry, 'take-out sheet failed after retry').toBe(false)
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

test("own agent on the narrow window: the fine pointer opens the wide dialogs, the coarse one the agent's screen and sheets", async ({ browser }) => {
  test.setTimeout(480_000)
  await deleteSharedRooms('dora', 'egon')
  // dora's window with a fine pointer; dora's and egon's with the project's touch emulation (a coarse pointer).
  const ctxFine = await browser.newContext({ viewport: WIDE, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
  const ctxCoarse = await browser.newContext()
  const ctxEgon = await browser.newContext()
  const consoleFine = new ConsoleLedger('dora-fine', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleCoarse = new ConsoleLedger('dora-coarse', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const consoleEgon = new ConsoleLedger('egon', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  consoleCoarse.allow([{
    url: `${APP_URL}/escrow/v1/agents/*/conversations/*`,
    pattern: new RegExp(`^${escapeRegExp(APP_URL)}/escrow/v1/agents/[^/?]+/conversations/[^/?]+$`),
    status: 502,
    max: 1,
    per: 'page',
    why: 'one recoverable leave failure per take-out sheet',
  }])
  try {
    const fine = await ctxFine.newPage()
    const touch = await ctxCoarse.newPage()
    const egon = await ctxEgon.newPage()
    consoleFine.watch(fine, 'F')
    consoleCoarse.watch(touch, 'C')
    consoleEgon.watch(egon, 'E')

    await test.step('0. egon and dora sign in; on the wide window dora creates two public channels, one with egon', async () => {
      await signIn(egon, EGON)
      await signIn(fine, DORA)
      await createChannel(fine, { name: SHARED, kind: 'public' })
      await openManage(fine, SHARED, 'public')
      await addMember(fine, 'egon')
      await fine.getByRole('button', { name: MANAGE.close }).click()
      await expect(channelRow(egon, SHARED)).toBeVisible({ timeout: SEEN_MS })
      await createChannel(fine, { name: SOLO, kind: 'public' })
    })

    let agent!: Agent
    await test.step('1. Z2: at 390 with a fine pointer, "+ Criar agente" opens the wide dialog over the stack', async () => {
      await narrowFromChat(fine)
      expect(await coarse(fine)).toBe(false)
      await backToList(fine)
      const agents = await openOwnAgents(fine)
      await expect(agents.getByText(OWN_AGENTS.createOnComputer)).toHaveCount(0)
      await agents.getByRole('button', { name: OWN_AGENTS.create, exact: true }).click()
      const dialog = fine.getByRole('dialog', { name: AGENTS.createTitle })
      await expect(async () => {
        await expect(dialog).toBeVisible()
        expect(await depth(fine)).toBe(3)
      }).toPass({ timeout: 10_000 })
      await dialog.getByLabel(AGENTS.fieldName).fill(AGENT)
      const created = fine.getByRole('dialog', { name: AGENTS.createdTitle })
      // A creation refused by the policy (another spec may have it off for a moment) keeps the dialog open, and
      // "Criar agente" repeats (S4).
      await expect(async () => {
        if ((await created.count()) === 0) await dialog.getByRole('button', { name: AGENTS.create, exact: true }).click()
        await expect(created).toBeVisible({ timeout: 10_000 })
      }).toPass({ timeout: 120_000 })
      await expect(created.getByText(AGENTS.credentialOnce)).toBeVisible({ timeout: 30_000 })
      const credential = (await created.locator('[data-agent-credential]').textContent())?.trim() ?? ''
      expect(credential.length).toBeGreaterThan(20)
      agent = new Agent(credential)
      await created.getByRole('button', { name: AGENTS.done }).click()
      await expect(fine.locator('[data-agent-credential]')).toHaveCount(0)
      await expect(async () => {
        await expect(ownAgent(fine, AGENT)).toBeVisible()
        expect(await depth(fine)).toBe(2)
      }).toPass({ timeout: SEEN_MS })
      await backToList(fine)
    })

    await test.step('2. on the wide window dora adds the agent to both channels; it joins', async () => {
      await fine.setViewportSize(WIDE)
      await expect(fine.locator('.account-screen')).toHaveCount(0)
      await addAgentTo(fine, agent, SHARED)
      await addAgentTo(fine, agent, SOLO)
    })

    await test.step('3. Z1: at 390 with a fine pointer the row opens editarSeu over the stack; closing it goes back', async () => {
      await narrowFromChat(fine)
      await backToList(fine)
      await openOwnAgents(fine)
      const row = ownAgent(fine, AGENT).getByRole('button')
      await expect(row.locator('.account-settings__access-entry-chevron')).toBeVisible()
      await row.click()
      const dialog = fine.getByRole('dialog', { name: AGENTS.editTitle })
      await expect(async () => {
        await expect(dialog.getByLabel(AGENTS.fieldName)).toHaveValue(AGENT)
        expect(await depth(fine)).toBe(3)
      }).toPass({ timeout: 10_000 })
      await expect(dialog.locator('.agent-dialog__conversation')).toHaveCount(2, { timeout: 30_000 })
      await expect(region(fine, OWN_AGENT_NARROW.screen)).toHaveCount(0)
      await dialog.getByRole('button', { name: OWN_AGENT_EDIT.cancel, exact: true }).click()
      await expect(async () => {
        await expect(dialog).toHaveCount(0)
        expect(await depth(fine)).toBe(2)
      }).toPass({ timeout: 10_000 })
      await expectNoProtocolLeak(fine)
      await backToList(fine)
    })

    let screen!: Locator
    await test.step('4. Z1, Z3: with a coarse pointer the row opens the agente screen, one more entry', async () => {
      await signIn(touch, DORA)
      expect(await coarse(touch)).toBe(true)
      await openOwnAgents(touch)
      await ownAgent(touch, AGENT).getByRole('button').click()
      screen = region(touch, OWN_AGENT_NARROW.screen)
      await expect(async () => {
        await expect(screen).toBeVisible()
        expect(await depth(touch)).toBe(3)
      }).toPass({ timeout: 10_000 })
      await expect(screen.getByText(AGENT, { exact: true })).toBeVisible()
      await expect(screen.getByText(OWN_AGENT_NARROW.youOperate)).toBeVisible()
      await expect(screen.getByText(OWN_AGENT_NARROW.nameColorCredential)).toBeVisible()
      await expect(screen.getByText(OWN_AGENT_NARROW.desktopOnly)).toBeVisible()
      await expect(screen.getByRole('list', { name: OWN_AGENT_EDIT.conversations }).getByRole('listitem')).toHaveCount(2, { timeout: 30_000 })
      await expect(screen.getByRole('button', { name: OWN_AGENT_EDIT.removeAgent })).toBeVisible()
      await expectNoProtocolLeak(touch)
    })

    await test.step('5. Z4: "Tirar" through the sheet takes the agent out of the channel with egon; egon reads the line', async () => {
      const conversations = screen.getByRole('list', { name: OWN_AGENT_EDIT.conversations })
      await conversations.getByRole('listitem').filter({ hasText: SHARED }).getByRole('button', { name: OWN_AGENT_NARROW.takeOut, exact: true }).click()
      const sheet = touch.getByRole('alertdialog', { name: OWN_AGENT_EDIT.takeOutTitle(AGENT, SHARED) })
      await expect(async () => {
        await expect(sheet).toBeVisible()
        expect(await depth(touch)).toBe(4)
      }).toPass({ timeout: 10_000 })
      await expect(sheet.getByRole('button', { name: OWN_AGENT_EDIT.cancel, exact: true })).toBeFocused()
      await confirmTakeOut(touch, sheet)
      await expect(conversations.getByRole('listitem')).toHaveCount(1)
      await expect(conversations.getByRole('listitem').filter({ hasText: SOLO })).toBeVisible()
      await channelRow(egon, SHARED).click()
      await expect(exitLine(egon, AGENT)).toHaveText(operatorLine(AGENT), { timeout: SEEN_MS })
    })

    await test.step('6. Z4: "Remover agente" through its sheet; the stack is back on "Seus agentes", without the agent', async () => {
      await screen.getByRole('button', { name: OWN_AGENT_EDIT.removeAgent }).click()
      const sheet = touch.getByRole('alertdialog', { name: OWN_AGENT_EDIT.removeTitle(AGENT) })
      await expect(async () => {
        await expect(sheet).toBeVisible()
        expect(await depth(touch)).toBe(4)
      }).toPass({ timeout: 10_000 })
      await sheet.getByRole('button', { name: ACCOUNT_PHONE.cancel, exact: true }).click()
      await expect(async () => {
        await expect(sheet).toHaveCount(0)
        await expect(screen).toBeVisible()
        expect(await depth(touch)).toBe(3)
      }).toPass({ timeout: 10_000 })
      await screen.getByRole('button', { name: OWN_AGENT_EDIT.removeAgent }).click()
      await sheet.getByRole('button', { name: OWN_AGENT_NARROW.removeConfirm, exact: true }).click()
      await expect(async () => {
        await expect(sheet).toHaveCount(0)
        await expect(screen).toHaveCount(0)
        expect(await depth(touch)).toBe(2)
      }).toPass({ timeout: 30_000 })
      await expect(ownAgent(touch, AGENT)).toHaveCount(0, { timeout: SEEN_MS })
    })

    await test.step('P1: no protocol id on any screen', async () => {
      await expectNoProtocolLeak(fine, touch, egon)
    })

    consoleFine.expectClean()
    consoleCoarse.expectClean()
    consoleEgon.expectClean()
  } finally {
    await ctxFine.close()
    await ctxCoarse.close()
    await ctxEgon.close()
    await deleteSharedRooms('dora', 'egon').catch(() => undefined)
  }
})
