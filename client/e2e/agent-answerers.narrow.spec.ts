import { test, expect, type Locator, type Page } from '@playwright/test'
import { HOMESERVER } from '../test/support/synapse'
import { ELZA, FABI } from './fixtures/users'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { AGENTS, APPROVAL, AWAITING, MANAGE, TIMELINE } from './support/labels'
import { captureChangedApproval } from './support/approval-fidelity'
import { closeAdmin, openAdmin } from './support/admin'
import { signIn } from './support/login'
import { addMember, closePicker, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { channelRow, conversations, row } from './support/workspace'

// Phone project (ADR-121 dec. 9 and dec. 10; workspace.md §41.1 items 9 and 10), on the mould of
// awaiting.narrow.spec.ts: elza creates the agent through the UI on a wide window and puts it in a public channel
// with fabi; the spec plays the agent by raw fetch with the credential the UI showed. A card that names only elza:
// fabi, at 390×844 with touch, sees the options disabled at the touch height of 44, sharing the line, and the line
// of names; a tap changes nothing; the card is not in "Aguardando você" for her. A second card that names fabi
// enters her list and the count counts it alone (the wide window has no "Aguardando você": this is the case 5 of
// agent-answerers.spec.ts).
//
// Secrets: the credential is in the DOM while the dialog is open → no trace, video or screenshot. The account ids
// the cards name are read at run time and never reach a log line or an assertion message.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

const suffix = Math.random().toString(36).slice(2, 8)
const NAME = `Quem responde ${suffix}`
const CHANNEL = `quem-responde-e-${suffix}`
const SEEN_MS = 60_000
// The product's wire names, literal as in awaiting.narrow.spec.ts (ADR-088 dec. 3).
const APPROVAL_TYPE = 'io.tayet.approval'
const changedText = () => new RegExp(`^${APPROVAL.changed('\\d{2}:\\d{2}')}$`)
const RESPONSE_REL = 'io.tayet.response'
const OPTIONS = [
  { id: 'yes', label: 'Aprovar', style: 'primary' },
  { id: 'no', label: 'Recusar' },
]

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
  async join(room: string): Promise<void> {
    await this.call(`v3/join/${encodeURIComponent(room)}`, 'POST', {})
  }
  // The account of a person in the room, by the username they signed in with. Kept in memory only.
  async member(room: string, username: string): Promise<string | undefined> {
    const body = await this.call<{ joined?: Record<string, unknown> }>(`v3/rooms/${encodeURIComponent(room)}/joined_members`)
    return Object.keys(body.joined ?? {}).find((id) => id.startsWith(`@${username}:`))
  }
  private async send(room: string, content: Record<string, unknown>): Promise<string> {
    this.txn += 1
    const path = `v3/rooms/${encodeURIComponent(room)}/send/m.room.message/answerers${this.txn}_${suffix}`
    return (await this.call<{ event_id: string }>(path, 'PUT', content)).event_id
  }
  card(room: string, text: string, answerers: string[], needed?: number): Promise<string> {
    return this.send(room, { msgtype: APPROVAL_TYPE, body: text, [APPROVAL_TYPE]: { options: OPTIONS, answerers, ...(needed !== undefined && { needed }) } })
  }
  edit(room: string, target: string, text: string, answerers: string[], needed?: number, closed = false): Promise<string> {
    const content = {
      msgtype: APPROVAL_TYPE, body: text,
      [APPROVAL_TYPE]: { options: OPTIONS, answerers, ...(needed !== undefined && { needed }), ...(closed && { closed }) },
    }
    return this.send(room, {
      ...content, body: `* ${text}`, 'm.new_content': content, 'm.relates_to': { rel_type: 'm.replace', event_id: target },
    })
  }
  barrier(room: string, text: string): Promise<string> {
    return this.send(room, { msgtype: 'm.text', body: text })
  }
  async answers(room: string, anchor: string): Promise<unknown[]> {
    const path = `v1/rooms/${encodeURIComponent(room)}/relations/${encodeURIComponent(anchor)}/${encodeURIComponent(RESPONSE_REL)}?dir=f&limit=100`
    return (await this.call<{ chunk: unknown[] }>(path)).chunk
  }
}

async function poll<T>(get: () => Promise<T | undefined>, what: string): Promise<T> {
  let found: T | undefined
  await expect.poll(async () => (found = await get()) !== undefined, { message: what, timeout: SEEN_MS, intervals: [500] }).toBe(true)
  return found!
}

const depth = (page: Page) => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0)
const card = (page: Page, text: string): Locator => row(page, text).getByRole('group', { name: APPROVAL.title })
const optionButtons = (c: Locator): Locator => c.locator('.approval__options').getByRole('button')
const who = (c: Locator): Locator => c.locator('.approval__who')
const awaitingRow = (page: Page): Locator => conversations(page).getByRole('button', { name: new RegExp(`^${AWAITING.title}`) })

test('a card that names who may answer it, on the phone: the disabled options at 44, the line, a tap that does nothing, and "Aguardando você"', async ({ browser }) => {
  test.setTimeout(480_000)
  await deleteSharedRooms('elza', 'fabi')
  const ctxElza = await browser.newContext({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
  const ctxFabi = await browser.newContext()
  const ledgerElza = new ConsoleLedger('elza', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const ledgerFabi = new ConsoleLedger('fabi', [...FIRST_LOGIN_404, ...recognizedSet404(1)])
  const ask1 = `Aprovar a compra ${suffix}?`
  const ask2 = `Revisar a escala ${suffix}?`
  try {
    const elza = await ctxElza.newPage()
    const fabi = await ctxFabi.newPage()
    ledgerElza.watch(elza, 'elza')
    ledgerFabi.watch(fabi, 'fabi')
    let agent!: Agent
    let roomId = ''
    const ids = { elza: '', fabi: '' }

    await test.step('0a. the pair enters; elza creates a public channel and adds fabi', async () => {
      await signIn(fabi, FABI)
      await signIn(elza, ELZA)
      await createChannel(elza, { name: CHANNEL, kind: 'public' })
      await openManage(elza, CHANNEL, 'public')
      await addMember(elza, 'fabi')
      await elza.getByRole('button', { name: MANAGE.close }).click()
      await expect(channelRow(fabi, CHANNEL)).toBeVisible({ timeout: SEEN_MS })
    })

    await test.step('0b. elza creates the agent through the UI and adds it to the channel; the agent joins', async () => {
      await openAdmin(elza)
      await elza.getByRole('button', { name: AGENTS.add }).click()
      const create = elza.getByRole('dialog', { name: AGENTS.createTitle })
      await create.getByLabel(AGENTS.fieldName).fill(NAME)
      await create.getByRole('button', { name: AGENTS.create }).click()
      const created = elza.getByRole('dialog', { name: AGENTS.createdTitle })
      await expect(created.getByText(AGENTS.credentialOnce)).toBeVisible({ timeout: SEEN_MS })
      const credential = (await created.locator('[data-agent-credential]').textContent())?.trim() ?? ''
      expect(credential.length).toBeGreaterThan(20)
      agent = new Agent(credential)
      await created.getByRole('button', { name: AGENTS.done }).click()
      await expect(async () => {
        if ((await elza.getByRole('dialog').count()) > 0) await elza.keyboard.press('Escape')
        await expect(elza.getByRole('dialog')).toHaveCount(0, { timeout: 1_000 })
      }).toPass({ timeout: 15_000 })
      await closeAdmin(elza)
      await openManage(elza, CHANNEL, 'public')
      await elza.getByRole('button', { name: MANAGE.addMember }).click()
      const candidate = elza.getByRole('dialog', { name: MANAGE.addMember }).getByRole('button', { name: new RegExp(NAME) })
      await expect(candidate).toBeVisible({ timeout: 30_000 })
      await candidate.click()
      await closePicker(elza, candidate)
      roomId = await poll(() => agent.invitedRoom(CHANNEL), 'the invite reaches the agent')
      await agent.join(roomId)
      const member = elza.getByRole('region', { name: MANAGE.members }).getByRole('listitem').filter({ hasText: NAME })
      await expect(member).toBeVisible({ timeout: 30_000 })
      await expect(member.getByText(MANAGE.awaiting)).toHaveCount(0, { timeout: SEEN_MS })
      await elza.getByRole('button', { name: MANAGE.close }).click()
      ids.elza = await poll(() => agent.member(roomId, 'elza'), 'elza is in the channel')
      ids.fabi = await poll(() => agent.member(roomId, 'fabi'), 'fabi is in the channel')
    })

    let card1 = ''
    await test.step('1. a card that names only elza: fabi sees the options disabled, 44 high each, and the line of names', async () => {
      card1 = await agent.card(roomId, ask1, [ids.elza])
      await channelRow(fabi, CHANNEL).click()
      await expect.poll(() => depth(fabi)).toBe(1)
      const c = card(fabi, ask1)
      await expect(who(c)).toHaveText(APPROVAL.whoOne('elza'), { timeout: SEEN_MS })
      await expect(optionButtons(c)).toHaveText(['Aprovar', 'Recusar'])
      for (const b of await optionButtons(c).all()) {
        await expect(b).toHaveAttribute('aria-disabled', 'true')
        await expect(b).not.toHaveAttribute('disabled')
        expect(Math.round((await b.boundingBox())!.height)).toBe(44)
      }
    })

    await test.step('2. fabi taps an option: nothing changes', async () => {
      const c = card(fabi, ask1)
      // Playwright does not tap an element with aria-disabled="true" without force: it waits for it to be enabled.
      await c.getByRole('button', { name: 'Aprovar' }).tap({ force: true })
      await expect(optionButtons(c)).toHaveText(['Aprovar', 'Recusar'])
      await expect(who(c)).toHaveText(APPROVAL.whoOne('elza'))
      await expect(c.locator('.approval__slot > .approval__footer')).toHaveCount(0)
      expect((await agent.answers(roomId, card1)).length, 'answers on the card').toBe(0)
    })

    await test.step('3. the card is not in "Aguardando você" for fabi', async () => {
      await fabi.goBack()
      await expect.poll(() => depth(fabi)).toBe(0)
      await expect(channelRow(fabi, CHANNEL)).toBeVisible()
      await expect(awaitingRow(fabi)).toHaveCount(0)
    })

    let card2 = ''
    await test.step('4. a card that names fabi enters her list, and the count counts it alone', async () => {
      card2 = await agent.card(roomId, ask2, [ids.elza, ids.fabi])
      await expect(async () => {
        await expect(awaitingRow(fabi).locator('.awaiting-row__count')).toHaveText('1', { timeout: 1_000 })
        await expect(awaitingRow(fabi)).toContainText(AWAITING.summary(1, NAME), { timeout: 1_000 })
      }).toPass({ timeout: SEEN_MS })
      await awaitingRow(fabi).click()
      const screen = fabi.getByRole('region', { name: AWAITING.title, exact: true })
      const cards = screen.getByRole('group', { name: APPROVAL.title })
      await expect(cards).toHaveCount(1)
      await expect(cards.first()).toContainText(ask2)
      // §41.1 item 10: there it shows the named viewer's line.
      await expect(who(cards.first())).toHaveText(APPROVAL.whoMany('você e elza'))
      await expectNoProtocolLeak(fabi, elza)
    })

    await test.step('5. the changed request appears in the conversation and in the awaiting list', async () => {
      await fabi.goBack()
      await expect.poll(() => depth(fabi)).toBe(0)
      await channelRow(fabi, CHANNEL).click()
      const updated = `Revisar a escala atualizada ${suffix}?`
      await agent.edit(roomId, card2, updated, [ids.elza, ids.fabi])
      const barrier = `Após a alteração ${suffix}`
      await agent.barrier(roomId, barrier)
      await expect(row(fabi, barrier)).toBeVisible({ timeout: SEEN_MS })
      const c = card(fabi, updated)
      await expect(c.locator('.approval__changed')).toHaveText(changedText(), { timeout: SEEN_MS })
      await expect(optionButtons(c)).toHaveCount(2)
      await expect(row(fabi, updated).getByText(TIMELINE.edited, { exact: true })).toHaveCount(0)
      await captureChangedApproval(fabi, c, 'narrow')
      await fabi.goBack()
      await expect.poll(() => depth(fabi)).toBe(0)
      await awaitingRow(fabi).click()
      const screen = fabi.getByRole('region', { name: AWAITING.title, exact: true })
      const item = screen.getByRole('group', { name: APPROVAL.title }).filter({ hasText: updated })
      await expect(item.locator('.approval__changed')).toHaveText(changedText(), { timeout: SEEN_MS })
    })

    ledgerElza.expectClean()
    ledgerFabi.expectClean()
  } finally {
    await ctxElza.close()
    await ctxFabi.close()
    await deleteSharedRooms('elza', 'fabi')
  }
})
