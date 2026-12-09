import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { sendText } from '../test/support/synapse'
import { JOEL, MARA } from './fixtures/users'
import { expectNoProtocolLeak } from './support/assertions'
import { COMPOSER, MANAGE, POSTING, THREAD, TIMELINE } from './support/labels'
import { signIn } from './support/login'
import { addMember, createChannel, deleteChannelsNamed, deleteSharedRooms, openManage, setRole } from './support/rooms'
import { channelFacts, roomsNamed } from './support/server-facts'
import { channelRow, mainComposer, orgChannel, row, threadPanel } from './support/workspace'

const prefix = 'anuncio-'
const ts = Date.now()
const channel = `${prefix}${ts}`
const privateChannel = `${prefix}priv-${ts}`
const announcement = `aviso-${ts}`
const question = `pergunta-${ts}`
const disposable = `apagar-${ts}`
const stateRoute = '**/rooms/*/state/m.room.power_levels**'
const syncWait = { timeout: 30_000 }

const contexts: BrowserContext[] = []
let maraWide: Page
let joelWide: Page
let maraPhone: Page
let joelPhone: Page

const main = (page: Page) => page.getByRole('main')
const dialog = (page: Page) => page.getByRole('dialog')
const details = (page: Page) => page.getByRole('region', { name: MANAGE.details, exact: true })
const actions = (page: Page) => page.getByRole('dialog', { name: TIMELINE.actionsSheet })
const closed = (surface: Locator) => surface.getByRole('note', { name: POSTING.closedLabel, exact: true })
const composer = (surface: Locator) => surface.getByRole('textbox', { name: COMPOSER.editor, exact: true })
const button = (surface: Locator, name: string) => surface.getByRole('button', { name, exact: true })
const posting = (surface: Locator) => surface.getByRole('group', { name: POSTING.label, exact: true })
const checkLeaks = () => expectNoProtocolLeak(maraWide, joelWide, maraPhone, joelPhone)

const sessionToken = (page: Page): Promise<string> => page.evaluate(() => {
  const { accessToken } = JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }
  if (!accessToken) throw new Error('the signed-in page has no session token')
  return accessToken
})

async function postingFacts(name: string) {
  const { eventsDefault, events } = await channelFacts(name)
  return { eventsDefault, events }
}

async function cleanRooms(): Promise<void> {
  try {
    await deleteSharedRooms('mara', 'joel')
  } finally {
    await deleteChannelsNamed(prefix)
  }
}

async function expectChoice(surface: Locator, value: string): Promise<void> {
  const choice = button(posting(surface), value)
  await expect(choice).toBeEnabled(syncWait)
  await expect(choice).toHaveAttribute('aria-pressed', 'true', syncWait)
}

async function setPosting(surface: Locator, value: string): Promise<void> {
  await button(posting(surface), value).click()
  await expectChoice(surface, value)
}

async function expectReadOnly(surface: Locator, value: string): Promise<void> {
  await expect(surface.getByText(POSTING.label, { exact: true })).toBeVisible()
  await expect(surface.getByText(value, { exact: true })).toBeVisible(syncWait)
  await expect(posting(surface)).toHaveCount(0)
  await expect(surface.getByText(POSTING.help, { exact: true })).toHaveCount(0)
}

async function expectClosed(surface: Locator): Promise<void> {
  await expect(closed(surface)).toBeVisible(syncWait)
  await expect(closed(surface)).toHaveText(POSTING.closed)
  await expect(composer(surface)).toBeHidden()
}

async function expectComposer(surface: Locator): Promise<void> {
  await expect(composer(surface)).toBeVisible(syncWait)
  await expect(closed(surface)).toHaveCount(0)
}

async function closeManage(page: Page): Promise<void> {
  await button(dialog(page), MANAGE.close).click()
  await expect(dialog(page)).toHaveCount(0)
}

async function openDetails(page: Page): Promise<void> {
  await channelRow(page, channel).click()
  await button(main(page), MANAGE.open(`#${channel}`)).click()
  await expect(details(page)).toBeVisible()
}

async function closeDetails(page: Page): Promise<void> {
  await page.goBack()
  await expect(details(page)).toHaveCount(0)
  await expect(main(page)).toBeVisible()
}

async function pressMessage(page: Page, text: string): Promise<Locator> {
  const target = row(page, text).getByText(text, { exact: true })
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error('the message has no touch coordinates')
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    })
    try {
      await expect(actions(page)).toBeVisible()
    } finally {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
  } finally {
    await cdp.detach()
  }
  return actions(page)
}

async function openWideThread(page: Page): Promise<void> {
  const target = row(page, announcement)
  await target.hover()
  await button(target, TIMELINE.replyInThread).click()
  await expect(threadPanel(page)).toBeVisible()
}

async function failPosting(page: Page, surface: Locator, value: string): Promise<void> {
  await page.route(stateRoute, (route) => route.request().method() === 'PUT' ? route.abort() : route.continue())
  try {
    await button(posting(surface), value).click()
    await expect(surface.getByRole('alert')).toHaveText(POSTING.failed, syncWait)
  } finally {
    await page.unrouteAll({ behavior: 'wait' })
  }
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000)
  await cleanRooms()
  const wide = { viewport: { width: 1180, height: 720 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 }
  async function signedIn(user: typeof MARA, options?: typeof wide): Promise<Page> {
    const ctx = await browser.newContext(options)
    contexts.push(ctx)
    const page = await ctx.newPage()
    await signIn(page, user)
    return page
  }
  maraWide = await signedIn(MARA, wide)
  joelWide = await signedIn(JOEL, wide)
  maraPhone = await signedIn(MARA)
  joelPhone = await signedIn(JOEL)
  await createChannel(maraWide, { name: channel, kind: 'public' })
  await openManage(maraWide, channel)
  await addMember(maraWide, 'joel')
  await closeManage(maraWide)
  for (const page of [maraWide, joelWide, maraPhone, joelPhone])
    await expect(channelRow(page, channel)).toBeVisible({ timeout: 60_000 })

  const rooms = await roomsNamed(channel)
  if (rooms.length !== 1 || !rooms[0]) throw new Error('expected exactly one room for the announcement channel')
  const [room] = rooms
  const maraToken = await sessionToken(maraWide)
  const joelToken = await sessionToken(joelWide)
  await sendText(maraToken, room, announcement)
  await sendText(joelToken, room, question)
  await sendText(joelToken, room, disposable)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  try {
    await Promise.all(contexts.map((ctx) => ctx.close()))
  } finally {
    await cleanRooms()
  }
})

test('1. wide management and closed composers leave reactions and own-message deletion available', async () => {
  test.setTimeout(150_000)
  await openManage(maraWide, channel)
  await expectChoice(dialog(maraWide), POSTING.everyone)
  await expect(dialog(maraWide).getByText(POSTING.help)).toHaveCount(0)
  await openManage(joelWide, channel)
  await expectReadOnly(dialog(joelWide), POSTING.everyone)
  await closeManage(joelWide)

  await setPosting(dialog(maraWide), POSTING.admins)
  await expect(dialog(maraWide).getByText(POSTING.help)).toBeVisible()
  await expect(async () => {
    const facts = await postingFacts(channel)
    expect(facts.eventsDefault).toBe(50)
    expect(facts.events).toMatchObject({ 'm.reaction': 0, 'm.room.redaction': 0 })
    expect(facts.events).not.toHaveProperty(['m.room.message'])
  }).toPass(syncWait)
  await closeManage(maraWide)
  await expectClosed(main(joelWide))

  const own = row(joelWide, question)
  await expect(own).toBeVisible(syncWait)
  await own.hover()
  await expect(button(own, TIMELINE.reply)).toHaveCount(0)
  await expect(button(own, TIMELINE.edit)).toHaveCount(0)
  await expect(button(own, TIMELINE.delete)).toBeVisible()
  const notice = row(joelWide, announcement)
  await notice.hover()
  await expect(button(notice, TIMELINE.replyInThread)).toBeVisible()
  await button(notice, TIMELINE.reactOpen).first().click()
  await button(notice, TIMELINE.react('👍')).click()
  await expect(row(maraWide, announcement).locator('.reaction', { hasText: '👍' })).toBeVisible(syncWait)

  await openWideThread(joelWide)
  await expectClosed(threadPanel(joelWide))
  await button(threadPanel(joelWide), THREAD.close).click()
  const target = row(joelWide, disposable)
  // Confirm both pages received it before proving its disappearance.
  await expect(row(maraWide, disposable)).toBeVisible(syncWait)
  await target.hover()
  await button(target, TIMELINE.delete).click()
  await expect(target.getByText(TIMELINE.deleteQuestion)).toBeVisible()
  await button(target, TIMELINE.confirmDelete).click()
  await expect(target).toHaveCount(0, syncWait)
  await expect(row(maraWide, disposable)).toHaveCount(0, syncWait)
  await checkLeaks()
})

test('2. narrow note, action sheet, thread and details', async () => {
  test.setTimeout(90_000)
  await channelRow(joelPhone, channel).click()
  await expectClosed(main(joelPhone))
  await expect(async () => {
    const box = await closed(main(joelPhone)).boundingBox()
    if (!box) throw new Error('the note has no bounding box')
    expect(Math.abs(box.height - 54)).toBeLessThanOrEqual(1)
  }).toPass(syncWait)
  const own = await pressMessage(joelPhone, question)
  await expect(button(own, TIMELINE.reply)).toHaveCount(0)
  await expect(button(own, TIMELINE.edit)).toHaveCount(0)
  await expect(button(own, TIMELINE.delete)).toBeVisible()
  await joelPhone.keyboard.press('Escape')
  await expect(own).toHaveCount(0)

  const notice = await pressMessage(joelPhone, announcement)
  await button(notice, TIMELINE.replyInThread).click()
  await expectClosed(threadPanel(joelPhone))
  await joelPhone.goBack()
  await expect(threadPanel(joelPhone)).toHaveCount(0)
  await expect(main(joelPhone)).toBeVisible()

  await openDetails(maraPhone)
  await expectChoice(details(maraPhone), POSTING.admins)
  await expect(details(maraPhone).getByText(POSTING.help)).toBeVisible()
  for (const value of [POSTING.everyone, POSTING.admins]) {
    const box = await button(posting(details(maraPhone)), value).boundingBox()
    if (!box) throw new Error('the posting segment has no bounding box')
    expect(box.height).toBeGreaterThanOrEqual(44)
  }
  await closeDetails(maraPhone)
  await checkLeaks()
})

test('3. the draft returns when the composer is visible again', async () => {
  test.setTimeout(60_000)
  const draft = `rascunho-${ts}`
  await orgChannel(joelWide).click()
  const editor = mainComposer(joelWide)
  await editor.fill(draft)
  await channelRow(joelWide, channel).click()
  await expectClosed(main(joelWide))
  await orgChannel(joelWide).click()
  await expect(editor).toHaveText(draft)
  await editor.press('ControlOrMeta+a')
  await editor.press('Backspace')
  await expect(editor).toBeEmpty()
  await checkLeaks()
})

test('4. the posting restriction also applies in a private, encrypted channel', async () => {
  test.setTimeout(120_000)
  await createChannel(maraWide, { name: privateChannel, kind: 'private' })
  await openManage(maraWide, privateChannel, 'private')
  await addMember(maraWide, 'joel')
  await setPosting(dialog(maraWide), POSTING.admins)
  await expect.poll(() => channelFacts(privateChannel), syncWait).toMatchObject({ encrypted: true, eventsDefault: 50 })
  await expect.poll(() => postingFacts(privateChannel), syncWait).toMatchObject({ eventsDefault: 50 })
  await closeManage(maraWide)
  await channelRow(joelWide, privateChannel).click({ timeout: 60_000 })
  await expectClosed(main(joelWide))
  await checkLeaks()
})

test('5. promotion restores the composer live and demotion closes it', async () => {
  test.setTimeout(90_000)
  await channelRow(joelWide, channel).click()
  await expectClosed(main(joelWide))
  await openManage(maraWide, channel)
  await setRole(maraWide, 'joel', MANAGE.admin)
  await expectComposer(main(joelWide))
  await setRole(maraWide, 'joel', MANAGE.member)
  await expectClosed(main(joelWide))
  await closeManage(maraWide)
  await checkLeaks()
})

test('6. a failed change rolls back, and retry opens posting for everyone', async () => {
  test.setTimeout(90_000)
  await openManage(maraWide, channel)
  const panel = dialog(maraWide)
  await failPosting(maraWide, panel, POSTING.everyone)
  await expectChoice(panel, POSTING.admins)
  await expect(panel.getByText(POSTING.help)).toBeVisible()
  await setPosting(panel, POSTING.everyone)
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel.getByText(POSTING.help)).toHaveCount(0)
  await expect.poll(() => postingFacts(channel), syncWait).toMatchObject({ eventsDefault: 0 })
  await expectComposer(main(joelWide))
  await closeManage(maraWide)
  await checkLeaks()
})

const partSelectors = {
  'posting-label': '.channel-management-panel__posting .channel-management-panel__label',
  rail: '.channel-management-panel__posting .ui-segmented',
  'segment-on': '.channel-management-panel__posting .ui-segmented__segment--on',
  segment: '.channel-management-panel__posting .ui-segmented__segment:not(.ui-segmented__segment--on)',
  help: '.channel-management-panel__posting-help',
  error: '.channel-management-panel__posting-error',
  value: '.channel-management-panel__posting .channel-management-panel__value',
  box: '.posting-closed',
  'box-icon': '.posting-closed svg',
  'box-text': '.posting-closed span',
}

const fields = [
  'width', 'height', 'min-width', 'min-height', 'padding', 'margin', 'gap', 'border-radius', 'border-width',
  'border-color', 'background-color', 'box-shadow', 'color', 'opacity', 'font-family', 'font-size', 'font-weight',
  'line-height', 'outline-offset',
]

test('7. capture the management and posting notes at both widths and in both themes', async () => {
  test.setTimeout(240_000)
  const folder = 'fidelity-results/announcement'
  await mkdir(folder, { recursive: true })
  const sweep: Record<string, unknown> = {}
  async function capture(page: Page, surface: Locator, state: string): Promise<void> {
    const wide = state.startsWith('wide-')
    if (state.startsWith('narrow-panel-'))
      await surface.locator('.channel-management-panel__posting').scrollIntoViewIfNeeded()
    const original = await page.locator('html').getAttribute('data-theme')
    try {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((dark) => {
          if (dark) document.documentElement.setAttribute('data-theme', 'dark')
          else document.documentElement.removeAttribute('data-theme')
        }, theme === 'dark')
        const name = `${state}-${theme}`
        const clip = wide ? await surface.boundingBox() : undefined
        if (wide && !clip) throw new Error(`no capture bounds for ${state}`)
        await page.screenshot({ path: `${folder}/${name}.png`, clip: clip ?? undefined, scale: 'css', caret: 'hide', animations: 'disabled' })
        sweep[name] = {
          viewport: page.viewportSize(),
          parts: await surface.evaluate((root, { parts, fields }) => {
            const out: Record<string, Record<string, string>> = {}
            for (const [part, selector] of Object.entries(parts)) {
              const element = root.querySelector(selector)
              if (!element) continue
              const style = getComputedStyle(element)
              out[part] = Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)]))
            }
            return out
          }, { parts: partSelectors, fields }),
        }
      }
    } finally {
      await page.evaluate((theme) => {
        if (theme === null) document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', theme)
      }, original)
    }
  }

  await openManage(maraWide, channel)
  const wide = dialog(maraWide)
  await expectChoice(wide, POSTING.everyone)
  await capture(maraWide, wide, 'wide-panel-everyone')
  await failPosting(maraWide, wide, POSTING.admins)
  await expectChoice(wide, POSTING.everyone)
  await capture(maraWide, wide, 'wide-panel-failed')
  await setPosting(wide, POSTING.admins)
  await capture(maraWide, wide, 'wide-panel-admins')
  await closeManage(maraWide)

  await channelRow(joelWide, channel).click()
  await expectClosed(main(joelWide))
  await capture(joelWide, main(joelWide), 'wide-box-conversation')
  await openWideThread(joelWide)
  await expectClosed(threadPanel(joelWide))
  await capture(joelWide, threadPanel(joelWide), 'wide-box-thread')
  await button(threadPanel(joelWide), THREAD.close).click()
  await openManage(joelWide, channel)
  await expectReadOnly(dialog(joelWide), POSTING.admins)
  await capture(joelWide, dialog(joelWide), 'wide-panel-readonly')
  await closeManage(joelWide)

  await expectClosed(main(joelPhone))
  await capture(joelPhone, main(joelPhone), 'narrow-box-conversation')
  await button(await pressMessage(joelPhone, announcement), TIMELINE.replyInThread).click()
  await expectClosed(threadPanel(joelPhone))
  await capture(joelPhone, threadPanel(joelPhone), 'narrow-box-thread')
  await joelPhone.goBack()
  await expect(threadPanel(joelPhone)).toHaveCount(0)
  await button(main(joelPhone), MANAGE.open(`#${channel}`)).click()
  await expectReadOnly(details(joelPhone), POSTING.admins)
  await capture(joelPhone, details(joelPhone), 'narrow-panel-readonly')
  await closeDetails(joelPhone)

  // Both phones are already in the conversation after case 2.
  await button(main(maraPhone), MANAGE.open(`#${channel}`)).click()
  const narrow = details(maraPhone)
  await expectChoice(narrow, POSTING.admins)
  await capture(maraPhone, narrow, 'narrow-panel-admins')
  await setPosting(narrow, POSTING.everyone)
  await capture(maraPhone, narrow, 'narrow-panel-everyone')
  await failPosting(maraPhone, narrow, POSTING.admins)
  await expectChoice(narrow, POSTING.everyone)
  await capture(maraPhone, narrow, 'narrow-panel-failed')
  await expect.poll(() => postingFacts(channel), syncWait).toMatchObject({ eventsDefault: 0 })
  await expectComposer(main(joelPhone))
  await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
  await checkLeaks()
})
