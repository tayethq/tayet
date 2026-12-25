import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { mintOidcSession } from '../test/support/mint-oidc'
import { APP_URL, ESCROW_URL, escapeRegExp } from '../test/support/stack-env'
import { HOMESERVER, whoami } from '../test/support/synapse'
import { NARA, OTTO } from './fixtures/users'
import { accountSettings, closeAccount, openProfileEditor } from './support/account'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { ACCOUNT, ACCOUNT_PHONE, AGENT_EXIT, AGENTS, APP, DATA_EXPORT, LIST, MANAGE, NEW_CONVERSATION, OWN_AGENT_EDIT, OWN_AGENTS } from './support/labels'
import { signIn } from './support/login'
import { addMember, closePicker, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { channelRow, conversations, messages } from './support/workspace'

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
// Secrets: no automatic captures. The fidelity sweep asserts that no credential is in the DOM before each shot.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

const suffix = Math.random().toString(36).slice(2, 7)
const AGENT = `Relator ${suffix}`
const RENAMED = `Relator semanal ${suffix}`
const SHARED = `relatorios-${suffix}`
const SOLO = `rascunhos-${suffix}`
const SEEN_MS = 60_000

const org = (method: string, path: string, token: string, body?: unknown): Promise<Response> =>
  fetch(`${ESCROW_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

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

async function expectInsideViewport(locator: Locator, width: number, height: number): Promise<void> {
  const box = await locator.boundingBox({ timeout: 1_000 })
  if (!box) throw new Error('Missing bounds for the dialog or one of its controls')
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  expect(box.y + box.height).toBeLessThanOrEqual(height)
}

const ownAgentsList = (surface: Locator): Locator => surface.getByRole('list', { name: OWN_AGENTS.entry, exact: true })
const ownAgentsButton = (surface: Locator, name: string): Locator => surface.getByRole('button', { name, exact: true })

async function ownAgentsBox(locator: Locator) {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el)
    const fields = ['max-height', 'overflow-y', 'min-height', 'padding', 'margin', 'gap']
    return {
      box: el.getBoundingClientRect().toJSON(),
      styles: Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)])),
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    }
  })
}

async function captureOwnAgents(
  surface: Locator,
  body: Locator,
  state: string,
  folder: string,
  sweep: Record<string, unknown>,
): Promise<void> {
  const page = surface.page()
  const wide = state.startsWith('wide-')
  const root = page.locator('html')
  const original = await root.getAttribute('data-theme')
  try {
    for (const theme of ['light', 'dark']) {
      await root.evaluate((el, theme) => {
        if (theme === 'dark') el.setAttribute('data-theme', 'dark')
        else el.removeAttribute('data-theme')
      }, theme)
      const shot = `${state}-${theme}`
      const clip = wide ? await surface.boundingBox() : undefined
      if (wide && !clip) throw new Error(`Missing dialog bounds for ${state}`)
      const bodyBox = await ownAgentsBox(body)
      if (state === 'wide-720') expect(bodyBox.scrollHeight).toBe(bodyBox.clientHeight)
      const close = ownAgentsButton(surface, ACCOUNT.close)
      if (!wide) await expect(close).toHaveCount(0)
      sweep[shot] = {
        viewport: page.viewportSize(),
        card: await ownAgentsBox(surface),
        body: bodyBox,
        list: await ownAgentsList(surface).boundingBox(),
        rowsHeight: await ownAgentsList(surface).getByRole('listitem').evaluateAll((rows) =>
          rows.reduce((height, row) => height + row.getBoundingClientRect().height, 0)),
        header: await surface.locator(wide ? '.ui-dialog__header' : '.account-screen__header').boundingBox(),
        close: wide ? await close.boundingBox() : null,
        back: await ownAgentsButton(surface, ACCOUNT_PHONE.back).boundingBox(),
        create: await ownAgentsButton(surface, OWN_AGENTS.create).boundingBox(),
      }
      await expect(page.locator('[data-agent-credential]')).toHaveCount(0)
      await page.screenshot({
        path: `${folder}/${shot}.png`,
        ...(clip ? { clip } : { fullPage: true }),
        scale: 'css',
        caret: 'hide',
        animations: 'disabled',
      })
    }
  } finally {
    await root.evaluate((el, theme) => {
      if (theme === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', theme)
    }, original)
  }
}

async function hitTarget(button: Locator, size: number) {
  await expect(button).toBeVisible()
  const points = await button.evaluate((el, size) => {
    const card = el.closest('.ui-dialog')!
    // Tab and screenshot capture can leave the header scrolled and its hit area clipped.
    card.scrollTop = 0
    const bounds = card.getBoundingClientRect()
    const border = getComputedStyle(card)
    const box = el.getBoundingClientRect()
    const x = Math.max(bounds.left + parseFloat(border.borderLeftWidth),
      Math.min(box.x + (box.width - size) / 2, bounds.right - parseFloat(border.borderRightWidth) - size))
    const y = Math.max(bounds.top + parseFloat(border.borderTopWidth),
      Math.min(box.y + (box.height - size) / 2, bounds.bottom - parseFloat(border.borderBottomWidth) - size))
    const neighborPoints = () => {
      const hits: Array<Element | null> = []
      for (let dy = 0.5; dy < size; dy++) {
        for (let dx = 0.5; dx < size; dx++) {
          hits.push(document.elementFromPoint(x + dx, y + dy)?.closest('button, a[href], input, [role="button"]') ?? null)
        }
      }
      return hits
    }
    const withTargets = neighborPoints()
    const baseline = document.createElement('style')
    baseline.textContent = '.ui-dialog__close::after, .ui-dialog__back::after { content: none }'
    document.head.append(baseline)
    const lostNeighborPoints = neighborPoints().filter((hit, index) => hit && hit !== el && hit !== withTargets[index]).length
    baseline.remove()
    const edges = [
      { x: x + 1, y: y + size / 2 },
      { x: x + size - 1, y: y + size / 2 },
      { x: x + size / 2, y: y + 1 },
      { x: x + size / 2, y: y + size - 1 },
    ].map((point) => ({
      ...point,
      hits: document.elementFromPoint(point.x, point.y) === el,
      outside: point.x < box.left || point.x >= box.right || point.y < box.top || point.y >= box.bottom,
    }))
    return { edges, lostNeighborPoints }
  }, size)
  expect(points.lostNeighborPoints).toBe(0)
  expect(points.edges.every(({ hits }) => hits), `${size}px hit target: ${JSON.stringify(points)}`).toBe(true)
  const outside = points.edges.find((point) => point.outside)
  expect(outside).toBeDefined()
  return outside!
}

async function captureDialogFocus(surface: Locator, state: string, folder: string, sweep: Record<string, unknown>) {
  const page = surface.page()
  const root = page.locator('html')
  const original = await root.getAttribute('data-theme')
  const close = surface.locator('.ui-dialog__close')
  await expect(surface).toBeVisible()
  const { baseline, boxes } = await surface.evaluate(async (card) => {
    await document.fonts.ready
    const box = (selector: string, glyph = false) => {
      const el = card.querySelector(selector)
      if (!el) return null
      const range = document.createRange()
      range.selectNodeContents(el)
      return (glyph ? range.getBoundingClientRect() : el.getBoundingClientRect()).toJSON()
    }
    const measure = () => ({
      header: box('.ui-dialog__header'), title: box('.ui-dialog__title'),
      close: box('.ui-dialog__close'), closeGlyph: box('.ui-dialog__close', true),
      back: box('.ui-dialog__back'), backGlyph: box('.ui-dialog__back', true),
    })
    const boxes = measure()
    // Take both readings in one task so contact or agent data cannot resize the card between them.
    const style = document.createElement('style')
    style.textContent = '.ui-dialog__hit { display: contents } .ui-dialog__close::after, .ui-dialog__back::after { content: none }'
    document.head.append(style)
    try {
      return { baseline: measure(), boxes }
    } finally {
      style.remove()
    }
  })
  expect(boxes, `${state}: header and glyph boxes`).toEqual(baseline)
  sweep[state] = { viewport: page.viewportSize(), baseline, boxes }
  try {
    for (const theme of ['light', 'dark']) {
      await root.evaluate((el, mode) => el.setAttribute('data-theme', mode), theme)
      await surface.focus()
      await expect(surface).toBeFocused()
      await expect(surface).toHaveCSS('outline-style', 'none')
      await expect(page.locator('[data-agent-credential]')).toHaveCount(0)
      await page.screenshot({ path: `${folder}/${state}-${theme}-card.png`, animations: 'disabled' })
      const controls = await surface.locator('button, input, select, textarea, a[href], [tabindex]').count()
      for (let i = 0; i < controls + 2 && !(await close.evaluate((el) => el === document.activeElement)); i++) {
        await page.keyboard.press('Tab')
      }
      await expect(close).toBeFocused()
      await expect(page.locator('[data-agent-credential]')).toHaveCount(0)
      await page.screenshot({ path: `${folder}/${state}-${theme}-close.png`, animations: 'disabled' })
    }
  } finally {
    await root.evaluate((el, mode) => {
      if (mode === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', mode)
    }, original)
  }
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
  test.setTimeout(660_000)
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

    await test.step('11. AG1: with five agents in a short wide window, the body scrolls and the header stays in view', async () => {
      // Nara signs in through Dex in step 0. Reuse that session for the org API.
      const token = await pageA.evaluate(() => {
        const session = JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }
        return session.accessToken
      })
      if (!token) throw new Error('Missing session token for the signed-in agent operator')
      const names = Array.from({ length: 5 }, (_, i) => `Teto ${suffix} ${i + 1}`)
      const ids: string[] = []
      const wide = { width: 1280, height: 720 }
      const short = { width: 1280, height: 360 }
      const narrow = { width: 390, height: 844 }
      const folder = 'fidelity-results/own-agents-cap'
      const sweep: Record<string, unknown> = {}
      const dialog = pageA.getByRole('dialog', { name: OWN_AGENTS.entry, exact: true })
      const body = dialog.locator(':scope > .account-settings--agents')
      const close = ownAgentsButton(dialog, ACCOUNT.close)
      const back = ownAgentsButton(dialog, ACCOUNT_PHONE.back)
      const create = ownAgentsButton(dialog, OWN_AGENTS.create)
      async function expectRows(surface: Locator) {
        await expect(ownAgentsList(surface).getByRole('listitem')).toHaveCount(names.length, { timeout: 1_000 })
        for (const name of names) await expect(ownAgent(pageA, name)).toBeVisible({ timeout: 1_000 })
        await expect(ownAgentsButton(surface, OWN_AGENTS.create)).toBeVisible({ timeout: 1_000 })
      }

      try {
        await closeAccount(pageA)
        let creationStatus: number | undefined
        // Resume at the first missing agent after a policy refusal.
        await expect(async () => {
          for (const name of names.slice(ids.length)) {
            const response = await org('POST', '/v1/agents', token, { name }).catch(() => undefined)
            creationStatus = response?.status
            if (response?.status === 403) {
              const refusal = (await response.json().catch(() => null)) as { reason?: string } | null
              expect(refusal?.reason === 'policy', 'agent creation is disabled by policy').toBe(false)
            }
            if (response?.status !== 201) return
            const created = (await response.json().catch(() => null)) as { userId?: string } | null
            if (!created?.userId) return
            ids.push(created.userId)
          }
        }).toPass({ timeout: 120_000, intervals: [1_000] })
        expect(creationStatus, 'create owned agent').toBe(201)
        expect(ids.length, 'created agent IDs').toBe(names.length)

        await pageA.setViewportSize(short)
        await openOwnAgents(pageA)
        await expect(async () => {
          await expectRows(dialog)
          const sizes = await body.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }))
          expect(sizes.scroll, 'short wide body has content to scroll').toBeGreaterThan(sizes.client)
          const list = await ownAgentsList(dialog).evaluate((el) => ({
            client: el.clientHeight,
            scroll: el.scrollHeight,
            rowsHeight: Array.from(el.children).reduce((height, row) => height + row.getBoundingClientRect().height, 0),
          }))
          expect(list.scroll, 'the list does not clip rows').toBe(list.client)
          expect(Math.round(list.rowsHeight)).toBe(list.client)
          await expectInsideViewport(dialog, short.width, short.height)
          await expectInsideViewport(close, short.width, short.height)
          await expectInsideViewport(back, short.width, short.height)
        }).toPass({ timeout: SEEN_MS })

        await mkdir(folder, { recursive: true })
        await body.evaluate((el) => { el.scrollTop = 0 })
        await captureOwnAgents(dialog, body, 'wide-short-top', folder, sweep)
        const headerAtTop = await dialog.locator('.ui-dialog__header').boundingBox()
        await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
        await expectInsideViewport(create, short.width, short.height)
        await expect(create).toBeInViewport({ ratio: 1 })
        await expectInsideViewport(close, short.width, short.height)
        expect(await dialog.locator('.ui-dialog__header').boundingBox()).toEqual(headerAtTop)
        await captureOwnAgents(dialog, body, 'wide-short-end', folder, sweep)
        await close.click({ timeout: 10_000 })
        await expect(dialog).toHaveCount(0)

        await pageA.setViewportSize(wide)
        await openOwnAgents(pageA)
        await expect(async () => {
          await expectRows(dialog)
          const sizes = await body.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }))
          expect(sizes.scroll).toBe(sizes.client)
          await expectInsideViewport(dialog, wide.width, wide.height)
        }).toPass({ timeout: SEEN_MS })
        await captureOwnAgents(dialog, body, 'wide-720', folder, sweep)

        await pageA.setViewportSize(narrow)
        const screen = pageA.getByRole('region', { name: OWN_AGENTS.entry, exact: true }).and(pageA.locator('.account-screen'))
        const screenBody = screen.locator('.account-screen__body')
        await expect(async () => {
          await expect(dialog).toHaveCount(0, { timeout: 1_000 })
          await expectRows(screen)
          await expectInsideViewport(ownAgentsButton(screen, ACCOUNT_PHONE.back), narrow.width, narrow.height)
        }).toPass({ timeout: SEEN_MS })
        await captureOwnAgents(screen, screenBody, 'narrow-844', folder, sweep)
        await writeFile(`${folder}/sweep.json`, `${JSON.stringify(sweep, null, 2)}\n`)
      } finally {
        try {
          for (const id of ids) {
            const response = await org('DELETE', `/v1/agents/${encodeURIComponent(id)}`, token).catch(() => undefined)
            expect.soft([200, 404], 'delete owned agent fixture').toContain(response?.status)
          }
        } finally {
          await pageA.setViewportSize(wide)
        }
      }
    })

    await test.step('Dialog focus, Escape and the close and back hit targets', async () => {
      const folder = 'fidelity-results/dialog-focus'
      const sweep: Record<string, unknown> = {}
      const workspace = pageA.locator('.workspace')
      const opener = pageA.getByRole('button', { name: APP.account, exact: true })
      const account = pageA.getByRole('dialog', { name: ACCOUNT.dialog, exact: true })
      const agents = pageA.getByRole('dialog', { name: OWN_AGENTS.entry, exact: true })
      const escape = () => pageA.keyboard.press('Escape')
      await mkdir(folder, { recursive: true })
      await pageA.setViewportSize({ width: 1280, height: 720 })
      await expect(workspace).not.toHaveAttribute('data-stack')
      await closeAccount(pageA)
      await opener.click()
      await expect(account).toBeFocused()
      await escape()
      await expect(opener).toBeFocused()
      await opener.click()
      await account.locator('.ui-dialog__title').click()
      await expect(account).toBeFocused()
      await account.click({ position: { x: 8, y: 8 } })
      await expect(account).toBeFocused()
      await escape()
      await expect(account).toHaveCount(0)
      await openOwnAgents(pageA)
      await expect(agents).toBeFocused()
      await escape()
      await expect(account).toBeFocused()
      await escape()
      await expect(opener).toBeFocused()
      const editor = await openProfileEditor(pageA)
      await expect(editor).toBeVisible()
      await escape()
      await expect(account).toBeFocused()
      const controls = await account.locator('button, input, select, textarea, a[href], [tabindex]').count()
      for (let i = 0; i < controls + 2; i++) {
        await pageA.keyboard.press('Tab')
        expect(await account.evaluate((el) => el.contains(document.activeElement))).toBe(true)
      }
      await captureDialogFocus(account, 'account', folder, sweep)
      const close = await hitTarget(account.locator('.ui-dialog__close'), 28)
      await pageA.mouse.click(close.x, close.y)
      await expect(opener).toBeFocused()
      await openOwnAgents(pageA)
      await captureDialogFocus(agents, 'agents', folder, sweep)
      const back = await hitTarget(agents.locator('.ui-dialog__back'), 28)
      await pageA.mouse.click(back.x, back.y)
      await expect(account).toBeFocused()
      await escape()
      await conversations(pageA).getByRole('button', { name: LIST.newDm }).click()
      const compose = pageA.getByRole('dialog', { name: NEW_CONVERSATION.dialog })
      await captureDialogFocus(compose, 'new-conversation', folder, sweep)
      await hitTarget(compose.locator('.ui-dialog__close'), 28)
      await escape()
      await expect(compose).toHaveCount(0)
      await pageA.setViewportSize({ width: 390, height: 844 })
      const chatBack = pageA.getByRole('main').getByRole('button', { name: ACCOUNT_PHONE.back, exact: true })
      // The workspace only has data-stack in the narrow layout.
      await expect(workspace).toHaveAttribute('data-stack', /^(list|chat)$/)
      if (await workspace.getAttribute('data-stack') === 'chat') await chatBack.click()
      await expect(workspace).toHaveAttribute('data-stack', 'list')
      await expect(opener).toBeVisible()
      await opener.click()
      const narrowAccount = pageA.getByRole('region', { name: ACCOUNT.dialog, exact: true }).and(pageA.locator('.account-screen'))
      await expect(narrowAccount).toBeVisible()
      await narrowAccount.getByRole('button', { name: new RegExp(`^${OWN_AGENTS.entry}`) }).click()
      const screen = pageA.getByRole('region', { name: OWN_AGENTS.entry, exact: true }).and(pageA.locator('.account-screen'))
      await expect(screen).toBeVisible()
      sweep.narrow = {
        viewport: pageA.viewportSize(),
        header: await screen.locator('.account-screen__header').boundingBox(),
        title: await screen.getByText(OWN_AGENTS.entry, { exact: true }).first().boundingBox(),
        back: await ownAgentsButton(screen, ACCOUNT_PHONE.back).boundingBox(),
      }
      await expect(pageA.locator('[data-agent-credential]')).toHaveCount(0)
      await pageA.screenshot({ path: `${folder}/agents-narrow.png`, animations: 'disabled' })
      await ownAgentsButton(screen, ACCOUNT_PHONE.back).click()
      await expect(narrowAccount).toBeVisible()
      await pageA.setViewportSize({ width: 600, height: 844 })
      expect(await pageA.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true)
      await narrowAccount.getByRole('button', { name: new RegExp(`^${DATA_EXPORT.entry}`) }).click()
      const exportDialog = pageA.getByRole('dialog', { name: DATA_EXPORT.dialog })
      const touchClose = await hitTarget(exportDialog.locator('.ui-dialog__close'), 44)
      await pageA.mouse.click(touchClose.x, touchClose.y)
      await expect(exportDialog).toHaveCount(0)
      await expect(narrowAccount).toBeVisible()
      await writeFile(`${folder}/sweep.json`, `${JSON.stringify(sweep, null, 2)}\n`)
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
