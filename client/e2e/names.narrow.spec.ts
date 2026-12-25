import { mkdir, writeFile } from 'node:fs/promises'
import { devices, expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { SUELI, TALES, URSULA, type E2eUser } from './fixtures/users'
import { closeAccount, openProfileEditor, saveProfile, waitForNicknameRetry } from './support/account'
import { closeAdmin, openAdmin } from './support/admin'
import { expectNoProtocolLeak } from './support/assertions'
import { ACCOUNT, APP, GROUP, LIST, MANAGE, NAMES, NEW_CONVERSATION, PEOPLE, PROFILE_EDITOR } from './support/labels'
import { signIn } from './support/login'
import { createChannel, deleteChannelsNamed, deleteGroupsOf, openManage } from './support/rooms'
import { channelRow, conversations, orgChannel } from './support/workspace'

const ts = Date.now()
const prefix = 'nomes-'
const base = `${prefix}base-${ts}`
const other = `${prefix}outro-${ts}`
const renamed = `${prefix}novo-${ts}`
const converted = `${prefix}grupo-${ts}`
const phoneName = `${prefix}fone-${ts}`
const firstNickname = `Ursula ${ts}`
const secondNickname = `Ursula B ${ts}`
const sync = { timeout: 30_000 }
const wide = { viewport: { width: 1180, height: 720 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 }
const phone = { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }

const contexts: BrowserContext[] = []
let sueliWide: Page
let talesWide: Page
let ursulaWide: Page
let talesPhone: Page

const checkLeaks = (...pages: Page[]) => expectNoProtocolLeak(sueliWide, talesWide, ursulaWide, talesPhone, ...pages)
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const button = (surface: Locator | Page, name: string) => surface.getByRole('button', { name, exact: true })
const field = (surface: Locator, name: string) => surface.getByLabel(name, { exact: true })
const createAction = (surface: Locator) => button(surface, NEW_CONVERSATION.createChannel)
const save = (editor: Locator) => button(editor, PROFILE_EDITOR.save)
const saved = (editor: Locator) => editor.getByRole('status').filter({ hasText: PROFILE_EDITOR.saved })

async function cleanRooms(): Promise<void> {
  await deleteGroupsOf('sueli', 'tales', 'ursula')
  await deleteChannelsNamed(prefix)
}

async function checkNameError(surface: Locator, input: Locator, message: string | RegExp = NAMES.inUse): Promise<Locator> {
  const alert = surface.getByRole('alert').filter({ hasText: message })
  await expect(alert).toHaveText(message, sync)
  const id = await alert.getAttribute('id')
  if (!id) throw new Error('The name field alert has no id')
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await expect(input).toHaveAttribute('aria-describedby', id)
  return alert
}

async function openCreate(page: Page, narrow = false): Promise<Locator> {
  const open = narrow ? button(page, NEW_CONVERSATION.dialog) : button(conversations(page), LIST.newChannel)
  await open.click()
  const surface = (narrow ? region : dialog)(page, NEW_CONVERSATION.dialog)
  await expect(surface).toBeVisible()
  return surface
}

async function collideCreate(page: Page, name = base, narrow = false): Promise<Locator> {
  const surface = await openCreate(page, narrow)
  const input = field(surface, NEW_CONVERSATION.name)
  await input.fill(name)
  await createAction(surface).click()
  await checkNameError(surface, input)
  return surface
}

async function commitName(surface: Locator, name: string): Promise<Locator> {
  const input = field(surface, MANAGE.name)
  await input.fill(name)
  await input.press('Enter')
  return input
}

async function openPhoneDetails(name: string): Promise<Locator> {
  await channelRow(talesPhone, name).click()
  await button(talesPhone, MANAGE.open(`#${name}`)).click()
  const surface = region(talesPhone, MANAGE.details)
  await expect(surface).toBeVisible()
  return surface
}

async function phoneToList(details: Locator): Promise<void> {
  await talesPhone.goBack()
  await expect(details).toHaveCount(0)
  await talesPhone.goBack()
  await expect(conversations(talesPhone)).toBeVisible()
}

async function openPhoneProfile(): Promise<Locator> {
  await button(talesPhone, APP.account).click()
  await button(region(talesPhone, ACCOUNT.dialog), ACCOUNT.edit).click()
  const editor = region(talesPhone, PROFILE_EDITOR.dialog)
  await expect(field(editor, PROFILE_EDITOR.nickname)).toBeVisible()
  return editor
}

async function collideConvert(ursulaDisplay: string): Promise<Locator> {
  const compose = dialog(sueliWide, NEW_CONVERSATION.dialog)
  // Reopen to refresh the known set after sign-in or a change to the peer's display name.
  await expect(async () => {
    if (await compose.isVisible()) await button(compose, NEW_CONVERSATION.cancel).click()
    await button(conversations(sueliWide), LIST.newDm).click()
    for (const peer of ['tales', ursulaDisplay])
      await expect(button(compose, peer)).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
  for (const peer of ['tales', ursulaDisplay]) await button(compose, peer).click()
  await button(compose, NEW_CONVERSATION.startConversation).click()
  await expect(compose).toHaveCount(0, sync)
  await button(sueliWide, GROUP.details).click()
  await button(dialog(sueliWide, GROUP.details), GROUP.convert).click()
  const confirm = dialog(sueliWide, GROUP.convert)
  const input = field(confirm, GROUP.convertName)
  await input.fill(base)
  await button(confirm, GROUP.convert).click()
  await checkNameError(confirm, input)
  await expect(button(confirm, GROUP.convert)).toBeEnabled()
  return confirm
}

async function collideInvite(): Promise<Locator> {
  await openAdmin(sueliWide)
  await button(sueliWide, PEOPLE.invite).click()
  const invite = dialog(sueliWide, PEOPLE.invite)
  const input = field(invite, PEOPLE.fieldName)
  await input.fill(`nomes base ${ts}`)
  const email = field(invite, PEOPLE.fieldEmail)
  await email.fill(`nomes-${ts}@tayet.local`)
  await button(invite, PEOPLE.kindMember).click()
  await button(invite, PEOPLE.submit).click()
  await checkNameError(invite, input)
  await expect(email).not.toHaveAttribute('aria-invalid', 'true')
  return invite
}

async function closeInvite(invite: Locator): Promise<void> {
  await button(invite, ACCOUNT.close).last().click()
  await expect(invite).toHaveCount(0)
  await closeAdmin(sueliWide)
}

async function collideNickname(editor: Locator): Promise<Locator> {
  const input = field(editor, PROFILE_EDITOR.nickname)
  await input.fill(base)
  await save(editor).click()
  return checkNameError(editor, input)
}

async function signedIn(browser: Browser, user: E2eUser, options: typeof wide | typeof phone): Promise<Page> {
  const context = await browser.newContext(options)
  contexts.push(context)
  const page = await context.newPage()
  await signIn(page, user)
  await expect(orgChannel(page)).toBeVisible({ timeout: 60_000 })
  return page
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000)
  await cleanRooms()
  sueliWide = await signedIn(browser, SUELI, wide)
  talesWide = await signedIn(browser, TALES, wide)
  ursulaWide = await signedIn(browser, URSULA, wide)
  talesPhone = await signedIn(browser, TALES, phone)
  await createChannel(sueliWide, { name: base, kind: 'public' })
  await expect(channelRow(sueliWide, base)).toBeVisible(sync)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  await Promise.all(contexts.map((context) => context.close()))
  await cleanRooms()
})

test('1. a normalized channel name clashes on wide create and clears on edit', async () => {
  test.setTimeout(90_000)
  const variant = `Nomes Base ${ts}`
  const compose = await collideCreate(sueliWide, variant)
  await expect(compose).toBeVisible()
  await expect(compose.getByText(NEW_CONVERSATION.failed)).toHaveCount(0)
  await expect(channelRow(sueliWide, variant)).toHaveCount(0)
  await field(compose, NEW_CONVERSATION.name).fill(other)
  await expect(compose.getByRole('alert')).toHaveCount(0)
  await createAction(compose).click()
  await expect(compose).toHaveCount(0, sync)
  await expect(channelRow(sueliWide, other)).toBeVisible(sync)
  await checkLeaks()
})

test('2. a rename clashes, then a successful rename frees the old name', async () => {
  test.setTimeout(120_000)
  await openManage(sueliWide, other)
  const panel = sueliWide.getByRole('dialog').filter({ has: sueliWide.getByLabel(MANAGE.name, { exact: true }) })
  const input = await commitName(panel, base)
  await checkNameError(panel, input)
  await expect(input).toHaveValue(base)
  await expect(channelRow(sueliWide, other)).toBeVisible()
  await Promise.all([
    sueliWide.waitForResponse((response) =>
      response.request().method() === 'POST' && response.status() === 204
      && /\/v1\/org\/names\/reservations\/[0-9a-f]{32}\/confirm$/.test(new URL(response.url()).pathname), sync),
    commitName(panel, renamed),
  ])
  await expect(panel.getByRole('status')).toHaveText(MANAGE.saved, sync)
  await expect(channelRow(sueliWide, renamed)).toBeVisible(sync)
  await button(panel, MANAGE.close).click()
  const compose = await openCreate(talesWide)
  await field(compose, NEW_CONVERSATION.name).fill(other)
  await createAction(compose).click()
  await expect(compose).toHaveCount(0, sync)
  await expect(channelRow(talesWide, other)).toBeVisible(sync)
  await checkLeaks()
})

test('3. a conversion keeps its confirmation open on a name clash', async () => {
  test.setTimeout(120_000)
  // Case 5 leaves ursula with the nickname it saved, so a stack that already ran this file shows that one.
  const profile = await openProfileEditor(ursulaWide)
  const ursulaName = (await field(profile, PROFILE_EDITOR.nickname).inputValue()) || 'ursula'
  await closeAccount(ursulaWide)
  const confirm = await collideConvert(ursulaName)
  await expect(confirm.getByText(MANAGE.failed)).toHaveCount(0)
  await field(confirm, GROUP.convertName).fill(converted)
  await expect(confirm.getByRole('alert')).toHaveCount(0)
  await button(confirm, GROUP.convert).click()
  await expect(confirm).toHaveCount(0, sync)
  await expect(dialog(sueliWide, GROUP.details)).toHaveCount(0)
  await expect(channelRow(sueliWide, converted)).toBeVisible(sync)
  await checkLeaks()
})

test('4. an invitation marks the name field and keeps the email intact', async () => {
  test.setTimeout(90_000)
  const invite = await collideInvite()
  await expect(invite).toBeVisible()
  await closeInvite(invite)
  await checkLeaks()
})

const styleFields = [
  'width', 'height', 'min-width', 'min-height', 'padding', 'margin', 'gap', 'border-radius', 'border-width',
  'border-color', 'background-color', 'box-shadow', 'color', 'opacity', 'font-family', 'font-size', 'font-weight',
  'line-height', 'outline-offset',
]

const folder = 'fidelity-results/names'
const sweep: Record<string, unknown> = {}

// Case 5 captures the wait it exercises, case 7 the other refusals; case 7 writes the sweep.
async function capture(page: Page, surface: Locator, state: string): Promise<void> {
  const alert = surface.getByRole('alert').filter({ hasText: /^(Esse nome|Você acabou de trocar o apelido)/ })
  await alert.scrollIntoViewIfNeeded()
  await mkdir(folder, { recursive: true })
  const original = await page.locator('html').getAttribute('data-theme')
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((dark) => {
        if (dark) document.documentElement.setAttribute('data-theme', 'dark')
        else document.documentElement.removeAttribute('data-theme')
      }, theme === 'dark')
      const shot = `${state}-${theme}`
      const clip = state.startsWith('wide-') ? await surface.boundingBox() : undefined
      if (state.startsWith('wide-') && !clip) throw new Error(`No bounds for ${state}`)
      await page.screenshot({ path: `${folder}/${shot}.png`, clip: clip ?? undefined, scale: 'css', caret: 'hide', animations: 'disabled' })
      sweep[shot] = {
        viewport: page.viewportSize(),
        parts: await alert.evaluate((error, fields) => {
          const row = error.closest('.ui-field, .channel-management-panel__field')
          const input = row?.querySelector('.compose-dialog__name, .channel-management-panel__input-wrap, input')
          const label = row?.querySelector('label')
          if (!input || !label) throw new Error('Missing name field label or control')
          return Object.fromEntries(Object.entries({ error, input, label }).map(([part, element]) => {
            const style = getComputedStyle(element)
            return [part, Object.fromEntries(fields.map((key) => [key, style.getPropertyValue(key)]))]
          }))
        }, styleFields),
      }
    }
  } finally {
    await page.evaluate((theme) => {
      if (theme === null) document.documentElement.removeAttribute('data-theme')
      else document.documentElement.setAttribute('data-theme', theme)
    }, original)
  }
}

test('5. a nickname clashes and the next successful change starts a wait', async () => {
  test.setTimeout(180_000)
  const editor = await openProfileEditor(ursulaWide)
  await collideNickname(editor)
  await expect(editor.getByRole('status')).toHaveText('')
  await expect(save(editor)).toBeEnabled()
  const nickname = field(editor, PROFILE_EDITOR.nickname)
  await nickname.fill(firstNickname)
  await saveProfile(editor)
  await nickname.fill(secondNickname)
  await save(editor).click()
  const wait = await checkNameError(editor, nickname, NAMES.nicknameTooSoon)
  await capture(ursulaWide, editor, 'wide-nickname-too-soon')
  await waitForNicknameRetry(wait)
  await save(editor).click()
  await expect(saved(editor)).toBeVisible(sync)
  await closeAccount(ursulaWide)
  await checkLeaks()
})

test('6. phone create, rename and nickname all expose the name field error', async () => {
  test.setTimeout(120_000)
  const compose = await collideCreate(talesPhone, base, true)
  await field(compose, NEW_CONVERSATION.name).fill(phoneName)
  await createAction(compose).click()
  await expect(compose).toHaveCount(0, sync)
  await expect(button(talesPhone.getByRole('main'), MANAGE.open(`#${phoneName}`))).toBeVisible(sync)
  await talesPhone.goBack()
  await expect(conversations(talesPhone)).toBeVisible()
  const details = await openPhoneDetails(phoneName)
  await checkNameError(details, await commitName(details, base))
  await phoneToList(details)
  const editor = await openPhoneProfile()
  await collideNickname(editor)
  await talesPhone.goBack()
  await expect(editor).toHaveCount(0)
  await talesPhone.goBack()
  await expect(conversations(talesPhone)).toBeVisible()
  await checkLeaks()
})

test('7. capture each name refusal in light and dark', async () => {
  test.setTimeout(300_000)
  const createWide = await collideCreate(sueliWide)
  await capture(sueliWide, createWide, 'wide-create-in-use')
  await button(createWide, NEW_CONVERSATION.cancel).click()
  await openManage(sueliWide, renamed)
  const manageWide = dialog(sueliWide, MANAGE.open(`#${renamed}`))
  await checkNameError(manageWide, await commitName(manageWide, base))
  await capture(sueliWide, manageWide, 'wide-rename-in-use')
  await button(manageWide, MANAGE.close).click()

  const group = await collideConvert(secondNickname)
  await capture(sueliWide, group, 'wide-convert-in-use')
  await button(group, MANAGE.cancel).click()
  const groupDetails = dialog(sueliWide, GROUP.details)
  await button(groupDetails, GROUP.close).click()
  await expect(groupDetails).toHaveCount(0)
  const invite = await collideInvite()
  await capture(sueliWide, invite, 'wide-invite-in-use')
  await closeInvite(invite)

  const member = await openProfileEditor(talesWide)
  await collideNickname(member)
  await capture(talesWide, member, 'wide-nickname-in-use')
  await closeAccount(talesWide)

  const createPhone = await collideCreate(talesPhone, base, true)
  await capture(talesPhone, createPhone, 'narrow-create-in-use')
  await button(createPhone, NEW_CONVERSATION.close).click()
  const details = await openPhoneDetails(phoneName)
  await checkNameError(details, await commitName(details, base))
  await capture(talesPhone, details, 'narrow-rename-in-use')
  await phoneToList(details)
  const profilePhone = await openPhoneProfile()
  await collideNickname(profilePhone)
  await capture(talesPhone, profilePhone, 'narrow-nickname-in-use')
  await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
  await checkLeaks()
})

test('8. concurrent channel creates by the same account leave one channel', async ({ browser }) => {
  test.setTimeout(180_000)
  const secondPage = await signedIn(browser, SUELI, wide)
  const name = `${prefix}simultaneo-${ts}`
  const [first, second] = await Promise.all([openCreate(sueliWide), openCreate(secondPage)])
  await Promise.all([
    field(first, NEW_CONVERSATION.name).fill(name),
    field(second, NEW_CONVERSATION.name).fill(name),
  ])
  await Promise.all([createAction(first).click(), createAction(second).click()])

  await expect.poll(async () => (await first.count()) + (await second.count()), sync).toBe(1)
  const firstWon = (await first.count()) === 0
  const loser = firstWon ? second : first
  await checkNameError(loser, field(loser, NEW_CONVERSATION.name))

  const winnerPage = firstWon ? sueliWide : secondPage
  await winnerPage.reload()
  await expect(channelRow(winnerPage, name)).toHaveCount(1, sync)
  await checkLeaks(secondPage)
})
