import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { HOMESERVER } from '../test/support/synapse'
import { APP_URL, escapeRegExp } from '../test/support/stack-env'
import { CRIS, DUDA } from './fixtures/users'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404, type ExpectedMessage } from './support/console'
import { AGENTS, AWAITING, CONNECTION, MANAGE } from './support/labels'
import { closeAdmin, openAdmin } from './support/admin'
import { signIn } from './support/login'
import { addMember, closePicker, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { captureHeaderLine, channelRow, conversations, expectHeaderLine, startDm } from './support/workspace'

// Phone project (ADR-114, Proposto; PLANO-MOBILE §0.23 and §8.26): the connection state on opening and without a
// network. The screen subscribes to the stream after connect resolves, so before ADR-114 the strip stayed on screen
// after a reload until the next sync came back (9 to 30 s, measured on 23/Nov/2026); without a network, it waited for
// the SDK's own deadlines (26 to 31 s). cris creates an agent on a wide window and puts it in a channel with duda; the
// agent leaves one card, so "Aguardando você" has something to show. duda, at 390×844 with touch, reloads with the
// session valid (no message arriving to wake the long poll), then loses the network on the list, in the conversation
// and in "Aguardando você", and gets it back. cris does the same with the sidebar's connection line on the wide window.
//
// Secrets: the agent's credential is in the DOM while the dialog is open → no trace, video or screenshot.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

const suffix = Math.random().toString(36).slice(2, 8)
const NAME = `Conexão ${suffix}`
const CHANNEL = `conexao-canal-${suffix}`
const SEEN_MS = 60_000
// ADR-114: with the connection good on opening, the strip is gone 3 s after the list is on screen; the browser's
// offline signal puts it up within 3 s.
const OPEN_MS = 3_000
const OFFLINE_MS = 3_000
// Back online, the ACL reports the state the sync has. Measured locally (PLANO-MOBILE §8.26): 103 to 108 ms — the
// request in flight at the cut survives it, and the sync never left 'connected'. The slack covers a cut in which a sync
// request does fail: the SDK's first poke comes 2 to 7 s later and waits 2 s before the next sync (sync.js:1418, 1480).
const ONLINE_MS = 15_000
// The product's wire names, literal as in awaiting.narrow.spec.ts (ADR-088 dec. 3).
const APPROVAL_TYPE = 'io.tayet.approval'

const STATES = new RegExp(`^(${[CONNECTION.connecting, CONNECTION.reconnecting, CONNECTION.offline].map(escapeRegExp).join('|')})$`)
// The connection status inside a screen: the strip (narrow) or the sidebar's line (wide). By role and text.
const connectionIn = (scope: Locator): Locator => scope.getByRole('status').filter({ hasText: STATES })
// The list is the sidebar; on a narrow window it is one of the stack's screens. By its class, as in
// awaiting.narrow.spec.ts: the aside has no accessible name.
const list = (page: Page): Locator => page.locator('aside.sidebar')
const main = (page: Page): Locator => page.getByRole('main')
const awaitingRow = (page: Page): Locator => conversations(page).getByRole('button', { name: new RegExp(`^${AWAITING.title}`) })
const awaitingScreen = (page: Page): Locator => page.getByRole('region', { name: AWAITING.title, exact: true })
const depth = (page: Page) => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0)

// While the context is offline every request fails without a status; Chromium logs each one. Matched by the exact
// text and by the server's origin, capped per page.
const OFFLINE_MESSAGES: ReadonlyArray<ExpectedMessage> = [
  {
    text: 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED',
    at: new RegExp(`^${escapeRegExp(HOMESERVER)}/`),
    max: 40,
    why: 'requests to the server while the spec holds the context offline',
  },
]

// A /sync that leaves during the cut fails, and the SDK logs it at error level (onSyncError in matrix-js-sdk's
// lib/sync.js; the "sync" logger prefix keeps the %s raw). A new /sync leaves when the long poll comes back with an
// event, so on the phone the agent writes in the middle of the cut and the spec waits for the line: the path is
// covered every run instead of when some other event happens to land in the cut (PLANO-CI-INTEGRACAO §8.R18–R19).
// Accepted only inside the window the spec opens at setOffline(true) and closes at setOffline(false). Cap 1 per
// page: after the failure the SDK only pokes the server until the connection returns, with no new /sync; the
// reproduction (§8.R19) saw exactly 1 line in each of 4 phone cuts with the write, and 0 in 10 cuts without it.
const SYNC_ERROR_IN_CUT: ExpectedMessage = {
  text: 'sync /sync error %s ConnectionError: fetch failed: Failed to fetch',
  at: new RegExp(`^${escapeRegExp(APP_URL)}/assets/`),
  max: 1,
  why: 'a /sync that left during the cut (§8.R19)',
}
// How long the phone waits for that line after the agent's write (§8.R19, C5): 10 s. The reproduction saw the line
// 54 to 82 ms after setOffline(true), the write included; 10 s is over 100× the largest, well above the 3× floor, and
// leaves room for a loaded stack (the long poll only comes back once the server has fanned the event out).
const SYNC_ERROR_MS = 10_000

class Agent {
  private txn = 0
  constructor(private readonly token: string) {}
  private async call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await fetch(`${HOMESERVER}/_matrix/client/${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    if (!res.ok) throw new Error(`agent ${method} ${path.split('/').slice(0, 2).join('/')} -> ${res.status}`)
    return (await res.json()) as T
  }
  async invitedRoom(name: string): Promise<string | undefined> {
    // A nonce in the filter keeps the server's /sync cache from answering an older snapshot.
    const filter = { room: { timeline: { limit: 1 } }, account_data: { not_types: [`nonce.${Math.random().toString(36).slice(2)}`] } }
    const body = await this.call<{ rooms?: { invite?: Record<string, { invite_state?: { events?: Array<{ type: string; content?: { name?: string } }> } }> } }>(
      `v3/sync?timeout=0&filter=${encodeURIComponent(JSON.stringify(filter))}`,
    )
    return Object.entries(body.rooms?.invite ?? {}).find(([, r]) =>
      r.invite_state?.events?.some((e) => e.type === 'm.room.name' && e.content?.name === name),
    )?.[0]
  }
  // The rooms the agent is invited to and has not joined (a direct conversation has no name to look for).
  async invitedRooms(): Promise<string[]> {
    const filter = { room: { timeline: { limit: 1 } }, account_data: { not_types: [`nonce.${Math.random().toString(36).slice(2)}`] } }
    const body = await this.call<{ rooms?: { invite?: Record<string, unknown> } }>(`v3/sync?timeout=0&filter=${encodeURIComponent(JSON.stringify(filter))}`)
    return Object.keys(body.rooms?.invite ?? {})
  }
  async join(room: string): Promise<void> {
    await this.call(`v3/join/${encodeURIComponent(room)}`, 'POST', {})
  }
  async say(room: string, text: string): Promise<void> {
    this.txn += 1
    await this.call(`v3/rooms/${encodeURIComponent(room)}/send/m.room.message/connsay${this.txn}_${suffix}`, 'PUT', { msgtype: 'm.text', body: text })
  }
  async card(room: string, text: string): Promise<void> {
    this.txn += 1
    const path = `v3/rooms/${encodeURIComponent(room)}/send/m.room.message/connection${this.txn}_${suffix}`
    const content = {
      msgtype: APPROVAL_TYPE,
      body: text,
      [APPROVAL_TYPE]: { options: [{ id: 'yes', label: 'Aprovar', style: 'primary' }, { id: 'no', label: 'Recusar' }] },
    }
    await this.call(path, 'PUT', content)
  }
}

async function poll<T>(get: () => Promise<T | undefined>, what: string): Promise<T> {
  let found: T | undefined
  await expect.poll(async () => (found = await get()) !== undefined, { message: what, timeout: SEEN_MS, intervals: [500] }).toBe(true)
  return found!
}

// How long until `done` holds, polled every 100 ms, up to `cap`. The number goes to the report (PLANO-MOBILE §8.26).
async function measure(what: string, done: () => Promise<boolean>, cap = 60_000): Promise<number> {
  const t0 = Date.now()
  while (!(await done()) && Date.now() - t0 < cap) await new Promise((r) => setTimeout(r, 100))
  const ms = Date.now() - t0
  console.log(`CONNECTION_MS ${what} ms=${ms}`)
  test.info().annotations.push({ type: 'connection-ms', description: `${what}: ${ms} ms` })
  return ms
}
// How many /sync error lines the window took, to the log and to the report (§8.R19).
function windowCount(what: string, ledger: ConsoleLedger): void {
  const n = ledger.messagesSeen(SYNC_ERROR_IN_CUT.text)
  console.log(`SYNC_ERROR_LINES ${what} n=${n}`)
  test.info().annotations.push({ type: 'sync-error-lines', description: `${what}: ${n}` })
}
const gone = (scope: Locator) => async () => (await connectionIn(scope).count()) === 0
const showsOffline = (scope: Locator) => async () => (await connectionIn(scope).allTextContents()).includes(CONNECTION.offline)

const ledgers = { cris: new ConsoleLedger('cris', [...FIRST_LOGIN_404, ...recognizedSet404(2)]), duda: new ConsoleLedger('duda', [...FIRST_LOGIN_404, ...recognizedSet404(2)]) }
const contexts: Record<'cris' | 'duda', BrowserContext | undefined> = { cris: undefined, duda: undefined }
let cris: Page
let duda: Page
// The agent and its room, for the write in the middle of the phone's cut.
let agent: Agent
let room: string

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000)
  await deleteSharedRooms('cris', 'duda')
  contexts.cris = await browser.newContext({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
  contexts.duda = await browser.newContext()
  cris = await contexts.cris.newPage()
  duda = await contexts.duda.newPage()
  ledgers.cris.watch(cris, 'cris')
  ledgers.duda.watch(duda, 'duda')
  await signIn(duda, DUDA)
  await signIn(cris, CRIS)

  await createChannel(cris, { name: CHANNEL, kind: 'public' })
  await openManage(cris, CHANNEL, 'public')
  await addMember(cris, 'duda')
  await cris.getByRole('button', { name: MANAGE.close }).click()
  await expect(channelRow(duda, CHANNEL)).toBeVisible({ timeout: SEEN_MS })

  // The agent, through the UI as in awaiting.narrow.spec.ts; it joins and leaves one card for duda.
  // Slice 1c: "Pessoas" lives in the Admin, opened from "Sua conta".
  await openAdmin(cris)
  await cris.getByRole('button', { name: AGENTS.add }).click()
  const create = cris.getByRole('dialog', { name: AGENTS.createTitle })
  await create.getByLabel(AGENTS.fieldName).fill(NAME)
  await create.getByRole('button', { name: AGENTS.create }).click()
  const created = cris.getByRole('dialog', { name: AGENTS.createdTitle })
  await expect(created.getByText(AGENTS.credentialOnce)).toBeVisible({ timeout: SEEN_MS })
  const credential = (await created.locator('[data-agent-credential]').textContent())?.trim() ?? ''
  expect(credential.length).toBeGreaterThan(20)
  agent = new Agent(credential)
  await created.getByRole('button', { name: AGENTS.done }).click()
  await expect(async () => {
    if ((await cris.getByRole('dialog').count()) > 0) await cris.keyboard.press('Escape')
    await expect(cris.getByRole('dialog')).toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
  // Back from the Admin to the conversations.
  await closeAdmin(cris)
  await openManage(cris, CHANNEL, 'public')
  await cris.getByRole('button', { name: MANAGE.addMember }).click()
  const candidate = cris.getByRole('dialog', { name: MANAGE.addMember }).getByRole('button', { name: new RegExp(NAME) })
  await expect(candidate).toBeVisible({ timeout: 30_000 })
  await candidate.click()
  await closePicker(cris, candidate)
  room = await poll(() => agent.invitedRoom(CHANNEL), 'the invite reaches the agent')
  await agent.join(room)
  const member = cris.getByRole('region', { name: MANAGE.members }).getByRole('listitem').filter({ hasText: NAME })
  await expect(member).toBeVisible({ timeout: 30_000 })
  await expect(member.getByText(MANAGE.awaiting)).toHaveCount(0, { timeout: SEEN_MS })
  await cris.getByRole('button', { name: MANAGE.close }).click()
  await agent.card(room, `Liberar o acesso ${suffix}?`)
  await expect(awaitingRow(duda)).toBeVisible({ timeout: SEEN_MS })
})

test.afterAll(async () => {
  await contexts.cris?.close()
  await contexts.duda?.close()
  await deleteSharedRooms('cris', 'duda')
})

test('the phone: no strip after a reload; offline on the list, in the conversation and in "Aguardando você"; back online', async () => {
  test.setTimeout(240_000)

  await test.step('1. reload with the session valid: 3 s after the list is on screen, no strip', async () => {
    await duda.reload()
    await expect(channelRow(duda, CHANNEL)).toBeVisible({ timeout: SEEN_MS })
    const ms = await measure('phone open → strip gone', gone(list(duda)))
    expect(ms, 'the strip after the list is on screen').toBeLessThanOrEqual(OPEN_MS)
    await expect(connectionIn(list(duda))).toHaveCount(0)
  })

  await test.step('2. offline: the strip says so within 3 s — on the list, in the conversation, in "Aguardando você"', async () => {
    // The row of "Aguardando você" comes once the reader's first pass after the reload ends, and that pass reads
    // from the server (ADR-099): the network is cut only after it, or the row never comes while offline.
    await expect(awaitingRow(duda)).toBeVisible({ timeout: SEEN_MS })
    ledgers.duda.allow([], OFFLINE_MESSAGES)
    ledgers.duda.openWindow([SYNC_ERROR_IN_CUT])
    await contexts.duda!.setOffline(true)
    const ms = await measure('phone offline → strip', showsOffline(list(duda)))
    expect(ms, 'the offline strip on the list').toBeLessThanOrEqual(OFFLINE_MS)
    await expect(connectionIn(list(duda))).toHaveText(CONNECTION.offline)
    // The write wakes duda's long poll; the /sync after it leaves into the cut and fails.
    await agent.say(room, `Durante o corte ${suffix}`)
    await expect
      .poll(() => ledgers.duda.messagesSeen(SYNC_ERROR_IN_CUT.text), { message: 'the /sync error line in the cut', timeout: SYNC_ERROR_MS })
      .toBeGreaterThanOrEqual(1)

    await channelRow(duda, CHANNEL).click({ timeout: 15_000 })
    await expect.poll(() => depth(duda)).toBe(1)
    await expect(connectionIn(main(duda))).toHaveText(CONNECTION.offline, { timeout: OFFLINE_MS })

    await duda.goBack()
    await expect.poll(() => depth(duda)).toBe(0)
    await awaitingRow(duda).click({ timeout: 15_000 })
    await expect(awaitingScreen(duda)).toBeVisible()
    await expect.poll(() => depth(duda)).toBe(1)
    await expect(connectionIn(awaitingScreen(duda))).toHaveText(CONNECTION.offline, { timeout: OFFLINE_MS })
  })

  await test.step('3. back online: the strip goes', async () => {
    await contexts.duda!.setOffline(false)
    ledgers.duda.closeWindow()
    windowCount('phone', ledgers.duda)
    const ms = await measure('phone online → strip gone', gone(awaitingScreen(duda)))
    expect(ms, 'the strip after the network came back').toBeLessThanOrEqual(ONLINE_MS)
    await duda.goBack()
    await expect.poll(() => depth(duda)).toBe(0)
    await expect(connectionIn(list(duda))).toHaveCount(0)
    await expectNoProtocolLeak(duda)
  })

  ledgers.duda.expectClean()
})

test("the wide window: no sidebar line after a reload; offline within 3 s; back online", async () => {
  test.setTimeout(180_000)

  await test.step('0. header line: a channel without a topic, then the agent’s direct conversation, share the bottom line of the organization’s block', async () => {
    await channelRow(cris, CHANNEL).click()
    await expect(cris.locator('.channel-header__name')).toContainText(CHANNEL)
    await expectHeaderLine(cris)
    await captureHeaderLine(cris, 'channel')
    // cris opens the agent's DM; the agent joins through its own invites; the header shows the operator.
    await startDm(cris, NAME, { agent: true })
    await poll(async () => (await agent.invitedRooms())[0], 'the DM invite reaches the agent').then((dm) => agent.join(dm))
    await expect(cris.locator('.channel-header [data-agent-operator]')).toBeVisible({ timeout: SEEN_MS })
    await expectHeaderLine(cris)
    await captureHeaderLine(cris, 'dm-agent')
    // Back to the channel, so the steps after this one start as before.
    await channelRow(cris, CHANNEL).click()
    await expect(cris.locator('.channel-header__name')).toContainText(CHANNEL)
  })

  await test.step('1. reload with the session valid: 3 s after the list is on screen, no connection line', async () => {
    await cris.reload()
    await expect(channelRow(cris, CHANNEL)).toBeVisible({ timeout: SEEN_MS })
    const ms = await measure('wide open → line gone', gone(list(cris)))
    expect(ms, 'the sidebar line after the list is on screen').toBeLessThanOrEqual(OPEN_MS)
    await expect(connectionIn(list(cris))).toHaveCount(0)
    // The reload drops the selection: pick the channel again while online, so the offline cut below stays short.
    await channelRow(cris, CHANNEL).click()
    await expect(cris.locator('.channel-header__name')).toContainText(CHANNEL)
  })

  await test.step('2. offline: the line says so within 3 s', async () => {
    // No write here: the cut lasts 50 to 80 ms, a write does not produce the line, and stretching the cut would change
    // what the test measures (§8.R19, C4). The window covers an event from another worker landing in those ms.
    ledgers.cris.allow([], OFFLINE_MESSAGES)
    ledgers.cris.openWindow([SYNC_ERROR_IN_CUT])
    await contexts.cris!.setOffline(true)
    const ms = await measure('wide offline → line', showsOffline(list(cris)))
    expect(ms, 'the offline line').toBeLessThanOrEqual(OFFLINE_MS)
    await expect(connectionIn(list(cris))).toHaveText(CONNECTION.offline)
    // header-line: one read right after the line shows, with the connection line under the organization's name.
    await expectHeaderLine(cris, { once: true })
  })

  await test.step('3. back online: the line goes', async () => {
    await contexts.cris!.setOffline(false)
    ledgers.cris.closeWindow()
    windowCount('wide', ledgers.cris)
    const ms = await measure('wide online → line gone', gone(list(cris)))
    expect(ms, 'the line after the network came back').toBeLessThanOrEqual(ONLINE_MS)
    await expectNoProtocolLeak(cris)
  })

  ledgers.cris.expectClean()
})
