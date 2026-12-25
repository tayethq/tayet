import { test, expect, type Locator, type Page } from '@playwright/test'
import { HOMESERVER } from '../test/support/synapse'
import { CAUE, DINA } from './fixtures/users'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { AGENTS, APPROVAL, MANAGE, TIMELINE } from './support/labels'
import { captureChangedApproval } from './support/approval-fidelity'
import { closeAdmin, openAdmin } from './support/admin'
import { signIn } from './support/login'
import { addMember, closePicker, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { channelRow, row } from './support/workspace'

// ADR-121 dec. 9 (Proposto), workspace.md §41: a card that names who may answer it, end to end in two browsers,
// with no sidecar, on the mould of agent-approvers.spec.ts. caue creates the agent through the UI and puts it in a
// PUBLIC channel with dina; the spec plays the agent by raw fetch with the credential the UI showed. A card that
// names only dina: caue (outside) sees the options aria-disabled, described by the line of names, and a click
// changes nothing; dina sees them active and "Só você pode responder", answers, and the card resolves on both
// screens without the line. A card of two answers that names both: after dina's answer the line stands in her
// options' place, above her answer, and caue still has the options active. "Aguardando você" lives on the narrow
// window only: its case is agent-answerers.narrow.spec.ts's. No protocol on screen.
//
// Secrets: the credential is in the DOM while the dialog is open → no trace, video or screenshot. The account ids
// the cards name are read at run time and never reach a log line or an assertion message.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

const suffix = Math.random().toString(36).slice(2, 8)
const NAME = `Quem responde ${suffix}`
const CHANNEL = `quem-responde-canal-${suffix}`
const SEEN_MS = 60_000
// The product's wire names (the E2E never imports the shared package's internals), literal here.
const APPROVAL_TYPE = 'io.tayet.approval'
const changedText = () => new RegExp(`^${APPROVAL.changed('\\d{2}:\\d{2}')}$`)
const RESPONSE_REL = 'io.tayet.response'
const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' },
  { id: 'reject', label: 'Recusar' },
]

const card = (page: Page, text: string): Locator => row(page, text).getByRole('group', { name: APPROVAL.title })
const optionButtons = (c: Locator): Locator => c.locator('.approval__options').getByRole('button')
const who = (c: Locator): Locator => c.locator('.approval__who')
const footer = (c: Locator): Locator => c.locator('.approval__slot > .approval__footer')
const lines = (c: Locator): Locator => c.locator('.approval__answers > .approval__footer')

async function readCredential(dialog: Locator): Promise<string> {
  await expect(dialog.getByText(AGENTS.credentialOnce)).toBeVisible()
  const credential = (await dialog.locator('[data-agent-credential]').textContent())?.trim() ?? ''
  expect(credential.length).toBeGreaterThan(20)
  return credential
}

async function poll<T>(get: () => Promise<T | undefined>, what: string, timeout = SEEN_MS): Promise<T> {
  let found: T | undefined
  await expect.poll(async () => (found = await get()) !== undefined, { message: what, timeout, intervals: [500] }).toBe(true)
  return found!
}

// The agent, by raw fetch with the credential shown once. No id or token reaches a log line.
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

test('a card that names who may answer it: the options of who is outside disabled, the line of names, the named answer — two browsers, no sidecar', async ({ browser }) => {
  test.setTimeout(480_000)
  await deleteSharedRooms('caue', 'dina')
  const ctx = [await browser.newContext(), await browser.newContext()]
  const ledgers = [new ConsoleLedger('caue', [...FIRST_LOGIN_404, ...recognizedSet404(1)]), new ConsoleLedger('dina', [...FIRST_LOGIN_404, ...recognizedSet404(1)])]
  const ask1 = `Liberar o orçamento ${suffix}?`
  const ask2 = `Assinar o aditivo ${suffix}?`
  try {
    const pages = await Promise.all(ctx.map((c) => c.newPage()))
    const [caue, dina] = pages as [Page, Page]
    ledgers.forEach((l, i) => l.watch(pages[i]!, ['caue', 'dina'][i]!))

    await test.step('0a. the pair enters; caue creates a public channel and adds dina', async () => {
      await signIn(dina, DINA)
      await signIn(caue, CAUE)
      await createChannel(caue, { name: CHANNEL, kind: 'public' })
      await openManage(caue, CHANNEL, 'public')
      await addMember(caue, 'dina')
      await caue.getByRole('button', { name: MANAGE.close }).click()
      await expect(channelRow(dina, CHANNEL)).toBeVisible({ timeout: SEEN_MS })
    })

    let agent!: Agent
    await test.step('0b. caue creates the agent through the UI; the spec keeps the credential shown once', async () => {
      await openAdmin(caue)
      await caue.getByRole('button', { name: AGENTS.add }).click()
      const dialog = caue.getByRole('dialog', { name: AGENTS.createTitle })
      await dialog.getByLabel(AGENTS.fieldName).fill(NAME)
      await dialog.getByRole('button', { name: AGENTS.create }).click()
      const created = caue.getByRole('dialog', { name: AGENTS.createdTitle })
      await expect(created).toBeVisible({ timeout: SEEN_MS })
      agent = new Agent(await readCredential(created))
      await created.getByRole('button', { name: AGENTS.done }).click()
      await expect(caue.locator('[data-agent-credential]')).toHaveCount(0)
    })

    let roomId = ''
    const ids = { caue: '', dina: '' }
    await test.step('0c. caue adds the agent to the channel through the UI; the agent joins and reads who is there', async () => {
      await expect(async () => {
        if ((await caue.getByRole('dialog').count()) > 0) await caue.keyboard.press('Escape')
        await expect(caue.getByRole('dialog')).toHaveCount(0, { timeout: 1_000 })
      }).toPass({ timeout: 15_000 })
      await closeAdmin(caue)
      await openManage(caue, CHANNEL, 'public')
      const candidate = caue.getByRole('dialog', { name: MANAGE.addMember }).getByRole('button', { name: new RegExp(NAME) })
      await caue.getByRole('button', { name: MANAGE.addMember }).click()
      await expect(candidate).toBeVisible({ timeout: 30_000 })
      await candidate.click()
      await closePicker(caue, candidate)
      const member = caue.getByRole('region', { name: MANAGE.members }).getByRole('listitem').filter({ hasText: NAME })
      await expect(member).toBeVisible({ timeout: 30_000 })
      roomId = await poll(() => agent.invitedRoom(CHANNEL), 'the invite reaches the agent')
      await agent.join(roomId)
      await expect(member.getByText(MANAGE.awaiting)).toHaveCount(0, { timeout: SEEN_MS })
      await caue.getByRole('button', { name: MANAGE.close }).click()
      ids.caue = await poll(() => agent.member(roomId, 'caue'), 'caue is in the channel')
      ids.dina = await poll(() => agent.member(roomId, 'dina'), 'dina is in the channel')
      for (const page of pages) await channelRow(page, CHANNEL).click()
    })

    let card1 = ''
    await test.step('1. a card that names only dina: caue sees the options aria-disabled, described by the line with her name', async () => {
      card1 = await agent.card(roomId, ask1, [ids.dina])
      const c = card(caue, ask1)
      await expect(optionButtons(c)).toHaveText(['Aprovar', 'Recusar'], { timeout: SEEN_MS })
      await expect(who(c)).toHaveText(APPROVAL.whoOne('dina'))
      const lineId = await who(c).getAttribute('id')
      expect(lineId).toBeTruthy()
      for (const b of await optionButtons(c).all()) {
        await expect(b).toHaveAttribute('aria-disabled', 'true')
        await expect(b).not.toHaveAttribute('disabled')
        await expect(b).toHaveAttribute('aria-describedby', lineId!)
        await expect(b).toHaveAccessibleDescription(APPROVAL.whoOne('dina'))
      }
    })

    await test.step('2. caue clicks an option: the card stays open with the same options and line; nothing changes for dina', async () => {
      const c = card(caue, ask1)
      // Playwright does not click an element with aria-disabled="true" without force: it waits for it to be enabled.
      await c.getByRole('button', { name: 'Aprovar' }).click({ force: true })
      await expect(c.getByRole('button', { name: 'Aprovar' })).toBeFocused()
      await expect(optionButtons(c)).toHaveText(['Aprovar', 'Recusar'])
      await expect(who(c)).toHaveText(APPROVAL.whoOne('dina'))
      await expect(footer(c)).toHaveCount(0)
      expect((await agent.answers(roomId, card1)).length, 'answers on the card').toBe(0)
      // The keyboard path: with the focus on the option, Enter and then Space answer nothing either.
      for (const key of ['Enter', 'Space']) {
        await caue.keyboard.press(key)
        await expect(c.getByRole('button', { name: 'Aprovar' })).toBeFocused()
        await expect(optionButtons(c)).toHaveText(['Aprovar', 'Recusar'])
        await expect(who(c)).toHaveText(APPROVAL.whoOne('dina'))
        await expect(footer(c)).toHaveCount(0)
        expect((await agent.answers(roomId, card1)).length, 'answers on the card').toBe(0)
      }
      const d = card(dina, ask1)
      await expect(optionButtons(d)).toHaveText(['Aprovar', 'Recusar'], { timeout: SEEN_MS })
      await expect(footer(d)).toHaveCount(0)
    })

    await test.step('3. dina sees the options active and "Só você pode responder"', async () => {
      const d = card(dina, ask1)
      await expect(who(d)).toHaveText(APPROVAL.whoSelf)
      for (const b of await optionButtons(d).all()) {
        await expect(b).not.toHaveAttribute('aria-disabled')
        await expect(b).not.toHaveAttribute('aria-describedby')
        await expect(b).toBeEnabled()
      }
    })

    await test.step('4. dina answers: the card resolves on both screens, the usual footer, no line', async () => {
      await card(dina, ask1).getByRole('button', { name: 'Recusar' }).click()
      for (const [page, name] of [
        [dina, APPROVAL.you],
        [caue, 'dina'],
      ] as const) {
        const c = card(page, ask1)
        await expect(footer(c)).toHaveText(new RegExp(`^Recusar${name} às \\d{2}:\\d{2}$`), { timeout: SEEN_MS })
        await expect(optionButtons(c)).toHaveCount(0)
        await expect(who(c)).toHaveCount(0)
      }
      // caue's click of step 2 sent nothing: the one answer on the server is dina's.
      expect((await agent.answers(roomId, card1)).length, 'answers on the card').toBe(1)
    })

    // Case 5 ("Aguardando você") is agent-answerers.narrow.spec.ts's: the wide window has no such surface.
    let card2 = ''
    await test.step('6. a card of two answers that names both: after dina answers, her line stands in the options’ place; caue keeps them active', async () => {
      card2 = await agent.card(roomId, ask2, [ids.dina, ids.caue], 2)
      await expect(who(card(dina, ask2))).toHaveText(APPROVAL.whoMany('você e caue'), { timeout: SEEN_MS })
      await expect(who(card(caue, ask2))).toHaveText(APPROVAL.whoMany('você e dina'), { timeout: SEEN_MS })
      await card(dina, ask2).getByRole('button', { name: 'Aprovar' }).click()
      const d = card(dina, ask2)
      await expect(lines(d)).toHaveText([new RegExp(`^Aprovar${APPROVAL.you} às \\d{2}:\\d{2}$`)], { timeout: SEEN_MS })
      await expect(optionButtons(d)).toHaveCount(0)
      await expect
        .poll(() => d.locator('.approval__multi > *').evaluateAll((els) => els.map((el) => el.className)))
        .toEqual(['approval__who', 'approval__answers', 'approval__count'])
      const c = card(caue, ask2)
      await expect(lines(c)).toHaveText([/^Aprovardina às \d{2}:\d{2}$/], { timeout: SEEN_MS })
      await expect(optionButtons(c)).toHaveCount(2)
      for (const b of await optionButtons(c).all()) await expect(b).not.toHaveAttribute('aria-disabled')
      await expect(who(c)).toHaveText(APPROVAL.whoMany('você e dina'))
    })

    await test.step('7. the agent changes the open request, then closes it', async () => {
      const updated = `Assinar o aditivo revisado ${suffix}?`
      await agent.edit(roomId, card2, updated, [ids.dina, ids.caue], 2)
      const barrier = `Após a alteração ${suffix}`
      await agent.barrier(roomId, barrier)
      await expect(row(caue, barrier)).toBeVisible({ timeout: SEEN_MS })
      const c = card(caue, updated)
      const changed = c.locator('.approval__changed')
      await expect(changed).toHaveText(changedText(), { timeout: SEEN_MS })
      await expect(optionButtons(c)).toHaveCount(2)
      for (const button of await optionButtons(c).all()) await expect(button).toBeEnabled()
      await expect(row(caue, updated).getByText(TIMELINE.edited, { exact: true })).toHaveCount(0)
      await captureChangedApproval(caue, c, 'wide')

      await agent.edit(roomId, card2, updated, [ids.dina, ids.caue], 2, true)
      const closedBarrier = `Após o encerramento ${suffix}`
      await agent.barrier(roomId, closedBarrier)
      await expect(row(caue, closedBarrier)).toBeVisible({ timeout: SEEN_MS })
      await expect(c.getByText(APPROVAL.closed)).toBeVisible({ timeout: SEEN_MS })
      await expect(changed).toHaveCount(0)
    })

    await test.step('8. no protocol on either screen', async () => {
      await expectNoProtocolLeak(...pages)
    })

    for (const l of ledgers) l.expectClean()
  } finally {
    for (const c of ctx) await c.close()
    await deleteSharedRooms('caue', 'dina')
  }
})
