import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type Browser, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test'
import { EDNA, TELMA } from './fixtures/users'
import { signIn } from './support/login'
import { channelRow, conversations, dmWith, orgChannel, startDm } from './support/workspace'
import { expectNoProtocolLeak } from './support/assertions'
import { addMember, createChannel, deleteChannelsNamed, deleteSharedRooms, openManage } from './support/rooms'
import { LIST, MANAGE, SESSION } from './support/labels'
import { longPress, longPressSection, menu, openRowMenu, options, sectionMenu, sectionOptions, sectionSheet, sheet } from './support/row-options'
import { protocolUserId, roomsNamed, sharedRoomsBesidesOrgChannel } from './support/server-facts'
import { HOMESERVER, sendMention, sendText } from '../test/support/synapse'
import { escapeRegExp } from '../test/support/stack-env'

const prefix = 'sec-a2a-'
const ts = Date.now()
const alfa = `${prefix}${ts}-alfa`
const cli = `${prefix}${ts}-cli`
const solto = `${prefix}${ts}-solto`
const projeto = 'Projeto Alfa'
const clientes = 'Clientes'
const key = 'io.tayet.sections'
const timeout = 30_000
const path = `${HOMESERVER}/_matrix/client/v3/user/${encodeURIComponent(protocolUserId('telma'))}/account_data/${key}`

let wide: BrowserContext
let phone: BrowserContext
let peer: BrowserContext
let widePage: Page
let narrowPage: Page
let ednaPage: Page
let cliRoom: string
let soltoRoom: string
let seed: { v: number; sections: Array<{ id: string; name: string }>; conversations: Record<string, string>; collapsed: string[] }
let signedInWide = false

const devices = () => [widePage, narrowPage]
const section = (page: Page, name: string) => conversations(page).getByRole('region', { name, exact: true })
const toggle = (page: Page, name: string) => section(page, name).getByRole('button', { name, exact: true })
const movedRow = (page: Page, name: string, rowName: string) =>
  section(page, name).getByRole('button', { name: new RegExp(`^${escapeRegExp(rowName)}(\\s|$)`) })
const dot = (page: Page, name: string) => section(page, name).getByRole('img', { name: LIST.unreadSome, exact: true })
const pill = (page: Page, name: string) => section(page, name).locator('.channel-list__section-header .badge--mention')
const failure = (page: Page) => section(page, projeto).getByRole('status')

const sessionToken = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const token = (JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: unknown }).accessToken
    if (typeof token !== 'string' || !token) throw new Error('the page has no signed-in session')
    return token
  })

async function putSections(content: object): Promise<void> {
  const response = await fetch(path, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${await sessionToken(widePage)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(content),
  })
  if (response.status !== 200) throw new Error(`section seed returned ${response.status}`)
}

async function storedSections(): Promise<typeof seed> {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${await sessionToken(widePage)}` } })
  if (response.status !== 200) throw new Error(`section read returned ${response.status}`)
  return response.json()
}

async function cleanRooms(): Promise<void> {
  try {
    await deleteSharedRooms('telma', 'edna')
  } finally {
    await deleteChannelsNamed(prefix)
  }
}

async function wideContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ viewport: { width: 1180, height: 720 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
}

async function dismissNotices(page: Page): Promise<void> {
  const notice = page.getByRole('region', { name: SESSION.notices })
  const shown = await notice.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)
  if (!shown) return
  const dismiss = notice.getByRole('button', { name: SESSION.dismiss })
  while (await dismiss.count()) await dismiss.first().click()
}

async function expectExpanded(name: string, expanded: boolean): Promise<void> {
  for (const page of devices()) await expect(toggle(page, name)).toHaveAttribute('aria-expanded', String(expanded), { timeout })
}

async function expectStored(collapsed: string[]): Promise<void> {
  await expect(async () => expect(await storedSections()).toEqual({ ...seed, collapsed })).toPass({ timeout })
}

async function roomNamed(name: string): Promise<string> {
  const [id, ...rest] = await roomsNamed(name)
  if (!id || rest.length) throw new Error(`expected exactly one channel named ${name}`)
  return id
}

async function failedToggle(page: Page): Promise<void> {
  await page.route('**/account_data/io.tayet.sections', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  )
  try {
    if (page === narrowPage) await toggle(page, projeto).tap()
    else await toggle(page, projeto).click()
    await expect(failure(page)).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expect(toggle(page, projeto)).toHaveAttribute('aria-expanded', 'true', { timeout })
    await expect(movedRow(page, projeto, `#${alfa}`)).toBeVisible({ timeout })
    await expect(movedRow(page, projeto, 'edna')).toBeVisible({ timeout })
  } finally {
    await page.unrouteAll({ behavior: 'wait' })
  }
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await cleanRooms()
  peer = await wideContext(browser)
  wide = await wideContext(browser)
  phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  ednaPage = await peer.newPage()
  widePage = await wide.newPage()
  narrowPage = await phone.newPage()
  await signIn(ednaPage, EDNA)
  await signIn(widePage, TELMA)
  signedInWide = true
  await signIn(narrowPage, TELMA)
  await putSections({})
  for (const page of devices()) await dismissNotices(page)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  try {
    if (signedInWide) await putSections({})
  } finally {
    try {
      await Promise.all([wide?.close(), phone?.close(), peer?.close()])
    } finally {
      await cleanRooms()
    }
  }
})

test('1. create the channels and a direct conversation on the wide device', async () => {
  test.setTimeout(240_000)
  for (const name of [alfa, cli, solto]) {
    await createChannel(widePage, { name, kind: 'public' })
    if (name !== alfa) {
      await openManage(widePage, name)
      await addMember(widePage, 'edna')
      await widePage.getByRole('button', { name: MANAGE.close, exact: true }).click()
    }
    await expect(channelRow(narrowPage, name)).toBeVisible({ timeout })
  }
  await startDm(widePage, 'edna')
  await expect(dmWith(narrowPage, 'edna')).toBeVisible({ timeout })
  const [alfaRoom, foundCli, foundSolto] = await Promise.all([roomNamed(alfa), roomNamed(cli), roomNamed(solto)])
  cliRoom = foundCli
  soltoRoom = foundSolto
  const named = new Set(await roomsNamed(prefix))
  let dmRoom = ''
  await expect(async () => {
    const shared = await sharedRoomsBesidesOrgChannel('telma', 'edna')
    expect(shared).toEqual(expect.arrayContaining([cliRoom, soltoRoom]))
    const dms = shared.filter((id) => !named.has(id))
    expect(dms).toHaveLength(1)
    dmRoom = dms[0]!
  }).toPass({ timeout })
  if (!dmRoom) throw new Error('the direct conversation is missing')
  seed = {
    v: 1,
    sections: [{ id: 's-alfa', name: projeto }, { id: 's-cli', name: clientes }],
    conversations: { [alfaRoom]: 's-alfa', [dmRoom]: 's-alfa', [cliRoom]: 's-cli' },
    collapsed: [],
  }
})

test('2. the default sections are expanded before any personal section exists', async () => {
  test.setTimeout(90_000)
  await expectExpanded(LIST.channels, true)
  await expectExpanded(LIST.dms, true)
  for (const page of devices()) {
    await expect(section(page, projeto)).toHaveCount(0, { timeout })
    await expect(section(page, clientes)).toHaveCount(0, { timeout })
  }
  await expect(section(widePage, LIST.channels).getByRole('button', { name: LIST.newChannel })).toBeVisible()
  await expect(section(narrowPage, LIST.channels).getByRole('button', { name: LIST.newChannel })).toHaveCount(0)
})

test('3. seeded sections and placement reach both devices without reload', async () => {
  test.setTimeout(90_000)
  await putSections(seed)
  for (const page of devices()) {
    await expect(section(page, clientes)).toBeVisible({ timeout })
    const order = await conversations(page).locator(':scope > section').evaluateAll((elements) =>
      elements.map((element) => {
        const name = element.getAttribute('aria-label')
        if (!name) throw new Error('a section has no name')
        return name
      }),
    )
    expect(order).toEqual([projeto, clientes, LIST.channels, LIST.dms])
    await expect(movedRow(page, projeto, `#${alfa}`)).toBeVisible({ timeout })
    await expect(movedRow(page, projeto, 'edna')).toBeVisible({ timeout })
    await expect(section(page, projeto).locator('ul > li .channel__name')).toHaveText([`#${alfa}`, 'edna'], { timeout })
    await expect(movedRow(page, clientes, `#${cli}`)).toBeVisible({ timeout })
    await expect(channelRow(page, solto)).toBeVisible({ timeout })
    await expect(channelRow(page, alfa)).toHaveCount(0)
    await expect(channelRow(page, cli)).toHaveCount(0)
    await expect(dmWith(page, 'edna')).toHaveCount(0)
  }
})

test('4. collapsing on the wide device reaches the phone', async () => {
  test.setTimeout(90_000)
  await toggle(widePage, clientes).click()
  await expectExpanded(clientes, false)
  for (const page of devices()) await expect(movedRow(page, clientes, `#${cli}`)).toHaveCount(0)
  await expectStored(['s-cli'])
})

test('5. expanding on the phone reaches the wide device', async () => {
  test.setTimeout(90_000)
  await toggle(narrowPage, clientes).tap()
  await expectExpanded(clientes, true)
  for (const page of devices()) await expect(movedRow(page, clientes, `#${cli}`)).toBeVisible({ timeout })
  await expectStored([])
})

test('6. a collapsed default section survives reload and still offers compose on wide', async () => {
  test.setTimeout(120_000)
  await toggle(narrowPage, LIST.channels).tap()
  await expectExpanded(LIST.channels, false)
  for (const page of devices()) await expect(section(page, LIST.channels).locator('ul')).toHaveCount(0)
  await expect(section(widePage, LIST.channels).getByRole('button', { name: LIST.newChannel })).toBeVisible()
  await expectStored(['channels'])
  await widePage.reload()
  await expectExpanded(LIST.channels, false)
  await expectExpanded(clientes, true)
  await toggle(widePage, LIST.channels).click()
  for (const page of devices()) await expect(channelRow(page, solto)).toBeVisible({ timeout })
})

test('7. the collapsed label shows a dot then a mention pill', async () => {
  test.setTimeout(120_000)
  await orgChannel(widePage).click()
  await toggle(widePage, clientes).click()
  await expectExpanded(clientes, false)
  const token = await sessionToken(ednaPage)
  await sendText(token, cliRoom, `Uma atualização ${ts}`)
  for (const page of devices()) {
    await expect(dot(page, clientes)).toBeVisible({ timeout })
    await expect(pill(page, clientes)).toHaveCount(0)
  }
  await sendMention(token, cliRoom, protocolUserId('telma'), `telma, veja ${ts}`)
  for (const page of devices()) {
    await expect(pill(page, clientes)).toHaveAttribute('aria-label', LIST.mentions(1), { timeout })
    await expect(dot(page, clientes)).toHaveCount(0)
  }
  await toggle(widePage, clientes).click()
  for (const page of devices()) {
    await expect(movedRow(page, clientes, `#${cli}`).locator('.badge--mention')).toHaveAttribute('aria-label', LIST.mentions(1), { timeout })
    await expect(pill(page, clientes)).toHaveCount(0)
    await expect(dot(page, clientes)).toHaveCount(0)
  }
})

test('8. the selected conversation stays open when its row is collapsed', async () => {
  test.setTimeout(90_000)
  await movedRow(widePage, clientes, `#${cli}`).click()
  const heading = widePage.getByRole('main').getByRole('heading', { level: 2, name: `#${cli}` })
  await expect(heading).toBeVisible()
  await toggle(widePage, clientes).click()
  await expectExpanded(clientes, false)
  await expect(movedRow(widePage, clientes, `#${cli}`)).toHaveCount(0)
  await expect(heading).toBeVisible()
  await toggle(widePage, clientes).click()
  await expectExpanded(clientes, true)
})

test('9. a failed write restores the section and a new toggle clears the note', async () => {
  test.setTimeout(90_000)
  await failedToggle(widePage)
  await toggle(widePage, projeto).click()
  await expectExpanded(projeto, false)
  await expect(failure(widePage)).toHaveCount(0)
  await toggle(widePage, projeto).click()
  await expectExpanded(projeto, true)
})

test('10. the phone labels have a touch target without sticky hover and the list fits the viewport', async () => {
  test.setTimeout(60_000)
  for (const name of [projeto, clientes, LIST.channels, LIST.dms]) {
    await expect(toggle(narrowPage, name)).toBeVisible()
    const height = await toggle(narrowPage, name).evaluate((button) => button.getBoundingClientRect().height)
    expect(height).toBeGreaterThanOrEqual(44)
  }
  expect(await narrowPage.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true)

  const label = toggle(narrowPage, projeto)
  const untouchedColor = await toggle(narrowPage, LIST.dms).evaluate((button) => getComputedStyle(button).color)
  await label.tap()
  await expect(label).toHaveCSS('color', untouchedColor, { timeout })
  await label.tap()
  await expectExpanded(projeto, true)
})

test('11. both devices keep identifiers out of the document', async () => {
  test.setTimeout(60_000)
  for (const page of devices()) {
    await expectNoProtocolLeak(page)
    const html = await page.content()
    expect(html).not.toContain('s-alfa')
    expect(html).not.toContain('s-cli')
  }
})

const submenu = (page: Page) => page.getByRole('menu', { name: LIST.moveToMenu, exact: true })
const destination = (moves: Locator, name: string) => moves.getByRole('menuitemradio', { name, exact: true })
const newSection = (moves: Locator) => moves.getByRole('menuitem', { name: LIST.newSection, exact: true })
const sectionName = (page: Page) => page.getByRole('textbox', { name: LIST.sectionName, exact: true })
const scrollPart = (moves: Locator) => moves.locator('.conversation-move__sections')

async function seedForMove(portrait = seed): Promise<void> {
  await putSections(portrait)
  const soltoSection = portrait.sections.find(({ id }) => id === portrait.conversations[soltoRoom])?.name ?? LIST.channels
  for (const page of devices()) {
    await expect(conversations(page).locator(':scope > section')).toHaveCount(portrait.sections.length + 2, { timeout })
    for (const { name } of portrait.sections) await expect(toggle(page, name)).toHaveAttribute('aria-expanded', 'true', { timeout })
    await expect(movedRow(page, soltoSection, `#${solto}`)).toBeVisible({ timeout })
    await expect(movedRow(page, projeto, `#${alfa}`)).toBeVisible({ timeout })
    await expect(movedRow(page, projeto, 'edna')).toBeVisible({ timeout })
    await expect(movedRow(page, clientes, `#${cli}`)).toBeVisible({ timeout })
  }
}

async function openMoves(row: Locator, name: string): Promise<Locator> {
  const opened = await openRowMenu(widePage, row, name)
  await opened.getByRole('menuitem', { name: LIST.moveTo, exact: true }).click()
  const moves = submenu(widePage)
  await expect(moves).toBeVisible()
  return moves
}

async function openMovesWithKeyboard(row: Locator, name: string): Promise<Locator> {
  // Bring the row into view before opening. A list scroll dismisses the menu.
  await row.scrollIntoViewIfNeeded()
  await expect(row).toBeInViewport({ ratio: 1 })
  await row.focus()
  const keyboard = widePage.keyboard
  await keyboard.press('Tab')
  await expect(options(widePage, name)).toBeFocused()
  await keyboard.press('Enter')
  const opened = menu(widePage, name)
  await expect(opened.getByRole('menuitem', { name: LIST.mute, exact: true })).toBeFocused()
  await keyboard.press('ArrowDown')
  const opener = opened.getByRole('menuitem', { name: LIST.moveTo, exact: true })
  await expect(opener).toBeFocused()
  await keyboard.press('ArrowRight')
  return opener
}

async function openPhoneMoves(row: Locator, name: string): Promise<Locator> {
  const opened = await longPress(narrowPage, row, name)
  await opened.getByRole('button', { name: LIST.moveTo, exact: true }).tap()
  const moves = opened.getByRole('menu', { name: LIST.moveToMenu, exact: true })
  await expect(moves).toBeVisible()
  return moves
}

async function openCreate(row: Locator, name: string, narrow = false): Promise<Locator> {
  const page = narrow ? narrowPage : widePage
  const moves = narrow ? await openPhoneMoves(row, name) : await openMoves(row, name)
  const create = newSection(moves)
  if (narrow) await create.tap()
  else await create.click()
  await expect(moves).toHaveCount(0)
  await expect(narrow ? sheet(page, name) : menu(page, name)).toHaveCount(0)
  const field = sectionName(page)
  await expect(field).toBeFocused()
  return field
}

async function withCountedPuts(run: (count: () => number) => Promise<void>): Promise<void> {
  let puts = 0
  const record = (request: Request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.endsWith(`/account_data/${key}`)) puts++
  }
  widePage.on('request', record)
  try {
    await run(() => puts)
  } finally {
    widePage.off('request', record)
  }
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('the visible element has no bounding box')
  return box
}

test('A. wide: the menu lists destinations in order and moves the conversation on both devices', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  const opened = await openRowMenu(widePage, channelRow(widePage, solto), solto)
  const items = opened.getByRole('menuitem')
  await expect(items).toHaveCount(2)
  await expect(items).toHaveText([LIST.mute, LIST.moveTo])
  await opened.getByRole('menuitem', { name: LIST.moveTo, exact: true }).click()
  const moves = submenu(widePage)
  await expect(moves.getByRole('menuitemradio')).toHaveText([projeto, clientes, LIST.defaultSection])
  await expect(moves.getByRole('menuitemradio', { checked: true })).toHaveText([LIST.defaultSection])
  await expect(moves.getByRole('separator')).toBeVisible()
  await expect(newSection(moves)).toBeVisible()
  const box = await boxOf(moves)
  const viewport = widePage.viewportSize()
  if (!viewport) throw new Error('the wide page has no viewport')
  expect(box.x).toBeGreaterThan((await boxOf(opened)).x)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
  await destination(moves, clientes).click()
  await expect(opened).toHaveCount(0)
  await expect(moves).toHaveCount(0)
  for (const page of devices()) {
    await expect(movedRow(page, clientes, `#${solto}`)).toBeVisible({ timeout })
    await expect(channelRow(page, solto)).toHaveCount(0)
  }
  await expect.poll(async () => (await storedSections()).conversations[soltoRoom], { timeout }).toBe('s-cli')
})

test('B. wide: keyboard navigation returns to the row in its new place', async () => {
  test.setTimeout(90_000)
  await seedForMove({ ...seed, conversations: { ...seed.conversations, [soltoRoom]: 's-cli' } })
  const keyboard = widePage.keyboard
  const opener = await openMovesWithKeyboard(movedRow(widePage, clientes, `#${solto}`), solto)
  const moves = submenu(widePage)
  await expect(destination(moves, clientes)).toBeFocused()
  await keyboard.press('ArrowLeft')
  await expect(moves).toHaveCount(0)
  await expect(opener).toBeFocused()
  await keyboard.press('ArrowRight')
  await expect(destination(moves, clientes)).toBeFocused()
  await keyboard.press('End')
  await expect(newSection(moves)).toBeFocused()
  await keyboard.press('ArrowUp')
  await expect(destination(moves, LIST.defaultSection)).toBeFocused()
  await keyboard.press('Enter')
  await expect(channelRow(widePage, solto)).toBeFocused({ timeout })
  for (const page of devices()) await expect(channelRow(page, solto)).toBeVisible({ timeout })
  await expectStored([])
})

test('C. narrow: the sheet switches screens and moves a DM back to its default section', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  const opened = await longPress(narrowPage, movedRow(narrowPage, projeto, 'edna'), 'edna')
  const actions = opened.getByRole('button')
  await expect(actions).toHaveText([LIST.mute, LIST.moveTo])
  const opener = opened.getByRole('button', { name: LIST.moveTo, exact: true })
  await opener.tap()
  const back = opened.getByRole('button', { name: LIST.back, exact: true })
  const moves = opened.getByRole('menu', { name: LIST.moveToMenu, exact: true })
  await expect(back).toBeVisible()
  await expect(opened.getByText(LIST.moveTo, { exact: true })).toBeVisible()
  await expect(moves.getByRole('menuitemradio')).toHaveText([projeto, clientes, LIST.defaultSection])
  await expect(moves.getByRole('menuitemradio', { checked: true })).toHaveText([projeto])
  await back.tap()
  await expect(actions).toHaveText([LIST.mute, LIST.moveTo])
  await expect(opener).toBeFocused()
  await opener.tap()
  await destination(moves, LIST.defaultSection).tap()
  await expect(opened).toHaveCount(0)
  for (const page of devices()) await expect(dmWith(page, 'edna')).toBeVisible({ timeout })
})

test('D. selecting the checked item closes both menus without a write', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await withCountedPuts(async (count) => {
    const moves = await openMoves(movedRow(widePage, projeto, `#${alfa}`), alfa)
    const current = destination(moves, projeto)
    await expect(current).toHaveAttribute('aria-checked', 'true')
    await current.click()
    await expect(moves).toHaveCount(0)
    await expect(menu(widePage, alfa)).toHaveCount(0)
    await toggle(widePage, clientes).click()
    await expectExpanded(clientes, false)
    await expectStored(['s-cli'])
    await toggle(widePage, clientes).click()
    await expectExpanded(clientes, true)
    await expectStored([])
    expect(count()).toBe(2)
  })
})

test('E. wide: validates a new section name, then creates and moves with a trimmed name', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await withCountedPuts(async (count) => {
    const row = channelRow(widePage, solto)
    const field = await openCreate(row, solto)
    const order = await conversations(widePage).evaluate((nav) =>
      Array.from(nav.querySelectorAll(':scope > section, :scope > div > input')).map((element) => {
        const name = element.getAttribute('aria-label')
        if (!name) throw new Error('a section or the create field has no name')
        return name
      }),
    )
    expect(order).toEqual([projeto, clientes, LIST.sectionName, LIST.channels, LIST.dms])
    const alert = conversations(widePage).getByRole('alert')
    await field.fill('clientes')
    await field.press('Enter')
    await expect(alert).toHaveText(LIST.sectionNameTaken)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await field.press('x')
    await expect(alert).toHaveCount(0)
    await field.fill('x'.repeat(41))
    await field.press('Enter')
    await expect(alert).toHaveText(LIST.sectionNameTooLong)
    await field.press('Escape')
    await expect(field).toHaveCount(0)
    await expect(conversations(widePage).locator(':scope > section')).toHaveCount(4)
    expect(count()).toBe(0)

    await openCreate(row, solto)
    await field.fill('  Fornecedores  ')
    await field.press('Enter')
    await expect(field).toHaveCount(0)
    for (const page of devices()) {
      await expect(movedRow(page, 'Fornecedores', `#${solto}`)).toBeVisible({ timeout })
      const labels = await conversations(page).locator(':scope > section').evaluateAll(
        (nodes) => nodes.map((node) => node.getAttribute('aria-label')),
      )
      expect(labels).toEqual([projeto, clientes, 'Fornecedores', LIST.channels, LIST.dms])
    }
    await expect(async () => {
      const stored = await storedSections()
      const created = stored.sections[2]
      if (!created) throw new Error('the section was not stored')
      expect(created.name).toBe('Fornecedores')
      expect(stored.conversations[soltoRoom]).toBe(created.id)
    }).toPass({ timeout })
    expect(count()).toBe(1)
  })
})

test('F. narrow: create closes the sheet and leaves focus on the touch-height field', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  const field = await openCreate(movedRow(narrowPage, clientes, `#${cli}`), cli, true)
  expect((await boxOf(field)).height).toBeGreaterThanOrEqual(44)
  await field.fill('Parceiros')
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  for (const page of devices()) await expect(movedRow(page, 'Parceiros', `#${cli}`)).toBeVisible({ timeout })
})

test('G. blurring a drafted section name cancels without a write', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await withCountedPuts(async (count) => {
    const field = await openCreate(movedRow(widePage, projeto, `#${alfa}`), alfa)
    await field.fill('Rascunho')
    await widePage.getByRole('main').getByRole('heading', { level: 2 }).click()
    await expect(field).toHaveCount(0)
    await expect(section(widePage, 'Rascunho')).toHaveCount(0)
    expect(count()).toBe(0)
  })
})

test('H. failed move and create writes restore the original row and show the failure below it', async () => {
  test.setTimeout(120_000)
  await seedForMove()
  const row = movedRow(widePage, projeto, `#${alfa}`)
  const note = row.locator('..').getByRole('status')
  await widePage.route('**/account_data/io.tayet.sections', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  )
  try {
    const moves = await openMoves(row, alfa)
    await destination(moves, clientes).click()
    await expect(note).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expect(row).toBeVisible()
    await expect(movedRow(widePage, clientes, `#${alfa}`)).toHaveCount(0)
    const field = await openCreate(row, alfa)
    await field.fill('Temporária')
    await field.press('Enter')
    await expect(field).toHaveCount(0)
    await expect(note).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expect(section(widePage, 'Temporária')).toHaveCount(0)
    await expect(row).toBeVisible()
  } finally {
    await widePage.unrouteAll({ behavior: 'wait' })
  }
  await openRowMenu(widePage, row, alfa)
  await expect(conversations(widePage).getByRole('status')).toHaveCount(0)
  await widePage.keyboard.press('Escape')
})

test('I. many sections scroll within each surface, with default and create outside the scroll', async () => {
  test.setTimeout(120_000)
  const personal = [...seed.sections, ...Array.from({ length: 12 }, (_, i) => ({ id: `more-section-${i}`, name: `Equipe ${i + 1}` }))]
  await seedForMove({ ...seed, sections: personal })
  try {
    const wideMoves = await openMoves(channelRow(widePage, solto), solto)
    const phoneMoves = await openPhoneMoves(channelRow(narrowPage, solto), solto)
    for (const [moves, limit] of [[wideMoves, 240], [phoneMoves, 280]] as const) {
      const scrolling = scrollPart(moves)
      await expect(scrolling.getByRole('menuitemradio')).toHaveCount(14)
      const size = await scrolling.evaluate((element) => ({ client: element.clientHeight, scroll: element.scrollHeight }))
      expect(size.client).toBeGreaterThan(0)
      expect(size.client).toBeLessThanOrEqual(limit)
      expect(size.client).toBeLessThan(size.scroll)
      await expect(destination(moves, LIST.defaultSection)).toBeInViewport()
      await expect(newSection(moves)).toBeInViewport()
    }
  } finally {
    await widePage.keyboard.press('Tab')
    await narrowPage.keyboard.press('Escape')
    await expect(menu(widePage, solto)).toHaveCount(0)
    await expect(sheet(narrowPage, solto)).toHaveCount(0)
    await seedForMove()
  }
})

test('J. opening the move destinations leaves protocol details and section ids out of both pages', async () => {
  test.setTimeout(90_000)
  const heading = widePage.getByRole('main').getByRole('heading', { level: 2 })
  const openConversation = (await heading.textContent({ timeout }))?.trim()
  if (!openConversation) throw new Error('the open conversation has no heading text')
  await seedForMove()
  await openMovesWithKeyboard(movedRow(widePage, projeto, `#${alfa}`), alfa)
  const wideMoves = submenu(widePage)
  const phoneMoves = await openPhoneMoves(movedRow(narrowPage, projeto, `#${alfa}`), alfa)
  await expect(wideMoves).toBeVisible()
  await expect(phoneMoves).toBeVisible()
  await expectNoProtocolLeak(...devices())
  const stored = await storedSections()
  for (const page of devices()) {
    const html = await page.content()
    for (const { id } of stored.sections) expect(html).not.toContain(id)
  }
  await widePage.keyboard.press('Tab')
  await narrowPage.keyboard.press('Escape')
  await expect(menu(widePage, alfa)).toHaveCount(0)
  await expect(wideMoves).toHaveCount(0)
  await expect(sheet(narrowPage, alfa)).toHaveCount(0)
  await expect(heading).toHaveText(openConversation, { timeout })
})

const sectionCommands = [LIST.renameSection, LIST.moveSectionUp, LIST.moveSectionDown, LIST.deleteSection]
const sectionHeader = (page: Page, name: string) => section(page, name).locator('.channel-list__section-header')
const menuCommand = (surface: Locator, name: string) => surface.getByRole('menuitem', { name, exact: true })
const actionButton = (surface: Locator, name: string) => surface.getByRole('button', { name, exact: true })
const deleteConfirm = (page: Page, name: string) =>
  page.getByRole('alertdialog', { name: LIST.deleteSectionTitle(name), exact: true })

async function openSectionMenu(name: string): Promise<Locator> {
  const header = sectionHeader(widePage, name)
  await header.scrollIntoViewIfNeeded()
  await header.hover()
  const trigger = sectionOptions(widePage, name)
  await expect(trigger).toBeInViewport({ ratio: 1 })
  await trigger.click()
  const opened = sectionMenu(widePage, name)
  await expect(opened).toBeVisible()
  return opened
}

async function openSectionSheet(name: string): Promise<Locator> {
  return longPressSection(narrowPage, toggle(narrowPage, name), name)
}

async function pickSectionCommand(page: Page, name: string, command: string): Promise<void> {
  if (page === narrowPage) await actionButton(await openSectionSheet(name), command).tap()
  else await menuCommand(await openSectionMenu(name), command).click()
}

async function expectSectionOrder(personal: string[]): Promise<void> {
  for (const page of devices()) {
    await expect.poll(() => conversations(page).locator(':scope > section').evaluateAll((elements) =>
      elements.map((element) => {
        const name = element.getAttribute('aria-label')
        if (!name) throw new Error('a section has no name')
        return name
      }),
    ), { timeout }).toEqual([...personal, LIST.channels, LIST.dms])
  }
}

async function expectSectionName(name: string, previous: string): Promise<void> {
  for (const page of devices()) {
    await expect(section(page, previous)).toHaveCount(0, { timeout })
    await expect(movedRow(page, name, `#${cli}`)).toBeVisible({ timeout })
  }
  await expect(async () => {
    const stored = await storedSections()
    expect(stored.sections.find(({ id }) => id === 's-cli')?.name).toBe(name)
    expect(stored.conversations).toEqual(seed.conversations)
  }).toPass({ timeout })
}

async function collapseAndExpand(name: string): Promise<void> {
  await toggle(widePage, name).click()
  await expectExpanded(name, false)
  await toggle(widePage, name).click()
  await expectExpanded(name, true)
}

test('K. the wide section menu belongs to personal headers and restores label focus on Escape', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  const opened = await openSectionMenu(clientes)
  await expect(opened.getByRole('menuitem')).toHaveText(sectionCommands)
  await expect(opened.getByRole('separator')).toHaveCount(1)
  await expect(menuCommand(opened, LIST.moveSectionDown)).toHaveAttribute('aria-disabled', 'true')
  for (const label of [LIST.renameSection, LIST.moveSectionUp, LIST.deleteSection]) {
    await expect(menuCommand(opened, label)).not.toHaveAttribute('aria-disabled', 'true')
  }
  await expect(opened).toBeInViewport({ ratio: 1 })
  await widePage.keyboard.press('Escape')
  await expect(opened).toHaveCount(0)
  await expect(toggle(widePage, clientes)).toBeFocused()
  const first = await openSectionMenu(projeto)
  await expect(menuCommand(first, LIST.moveSectionUp)).toHaveAttribute('aria-disabled', 'true')
  await widePage.keyboard.press('Escape')
  for (const name of [LIST.channels, LIST.dms]) {
    await sectionHeader(widePage, name).hover()
    await expect(section(widePage, name).getByRole('button', { name: new RegExp(`^${LIST.sectionOptions('')}`) })).toHaveCount(0)
  }
})

test('L. a disabled section command does nothing by click or keyboard', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await withCountedPuts(async (count) => {
    const opened = await openSectionMenu(clientes)
    const disabled = menuCommand(opened, LIST.moveSectionDown)
    await disabled.click({ force: true })
    await expect(opened).toBeVisible()
    await menuCommand(opened, LIST.renameSection).focus()
    await widePage.keyboard.press('ArrowDown')
    await widePage.keyboard.press('ArrowDown')
    await expect(disabled).toBeFocused()
    await widePage.keyboard.press('Enter')
    await expect(opened).toBeVisible()
    await widePage.keyboard.press('Space')
    await expect(opened).toBeVisible()
    await widePage.keyboard.press('Escape')
    await collapseAndExpand(clientes)
    expect(count()).toBe(2)
  })
  await expectStored([])
})

test('M. moving a section by mouse and keyboard keeps its conversations and syncs the order', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await pickSectionCommand(widePage, clientes, LIST.moveSectionUp)
  await expectSectionOrder([clientes, projeto])
  await expect(async () => {
    const stored = await storedSections()
    expect(stored.sections.map(({ id }) => id)).toEqual(['s-cli', 's-alfa'])
    expect(stored.conversations).toEqual(seed.conversations)
  }).toPass({ timeout })
  await expect(toggle(widePage, clientes)).toBeFocused()
  await widePage.keyboard.press('Tab')
  await expect(sectionOptions(widePage, clientes)).toBeFocused()
  await widePage.keyboard.press('Enter')
  const opened = sectionMenu(widePage, clientes)
  await expect(menuCommand(opened, LIST.renameSection)).toBeFocused()
  await widePage.keyboard.press('ArrowDown')
  await widePage.keyboard.press('ArrowDown')
  await expect(menuCommand(opened, LIST.moveSectionDown)).toBeFocused()
  await widePage.keyboard.press('Enter')
  await expectSectionOrder([projeto, clientes])
  await expectStored([])
  await expect(toggle(widePage, clientes)).toBeFocused()
})

test('N. renaming validates the name, preserves placement and accepts a change of case', async () => {
  test.setTimeout(120_000)
  await seedForMove()
  const field = sectionName(widePage)
  await withCountedPuts(async (count) => {
    await pickSectionCommand(widePage, clientes, LIST.renameSection)
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(clientes)
    await expect.poll(() => field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, clientes.length])
    await expect(section(widePage, clientes).getByRole('textbox', { name: LIST.sectionName, exact: true })).toBeVisible()
    await expect(movedRow(widePage, clientes, `#${cli}`)).toBeVisible()
    await expect(toggle(widePage, clientes)).toHaveCount(0)
    await field.press('Enter')
    await expect(field).toHaveCount(0)
    await expect(toggle(widePage, clientes)).toBeFocused()
    await collapseAndExpand(clientes)
    expect(count()).toBe(2)
  })
  await pickSectionCommand(widePage, clientes, LIST.renameSection)
  const alert = section(widePage, clientes).getByRole('alert')
  await field.fill('projeto alfa')
  await field.press('Enter')
  await expect(alert).toHaveText(LIST.sectionNameTaken)
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await field.fill('🌻'.repeat(41))
  await field.press('Enter')
  await expect(alert).toHaveText(LIST.sectionNameTooLong)
  const renamed = 'Clientes VIP'
  await field.fill(`  ${renamed}  `)
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  await expectSectionName(renamed, clientes)
  await expect(toggle(widePage, renamed)).toBeFocused()
  await pickSectionCommand(widePage, renamed, LIST.renameSection)
  const uppercase = renamed.toUpperCase()
  await field.fill(uppercase)
  await field.press('Enter')
  await expectSectionName(uppercase, renamed)
  await pickSectionCommand(widePage, uppercase, LIST.renameSection)
  await field.press('Escape')
  await expect(field).toHaveCount(0)
  await expect(toggle(widePage, uppercase)).toBeFocused()
  await expectSectionName(uppercase, renamed)
  await seedForMove()
})

test('O. the phone opens section options without collapsing and hands focus to rename', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await expect(sectionOptions(narrowPage, clientes)).toBeHidden()
  const opened = await openSectionSheet(clientes)
  await expect(opened.getByRole('button')).toHaveText(sectionCommands)
  await expect(opened.getByRole('separator')).toHaveCount(0)
  await expect(actionButton(opened, LIST.moveSectionDown)).toHaveAttribute('aria-disabled', 'true')
  await expect(toggle(narrowPage, clientes)).toHaveAttribute('aria-expanded', 'true')
  await actionButton(opened, LIST.moveSectionUp).tap()
  await expect(opened).toHaveCount(0)
  await expectSectionOrder([clientes, projeto])
  await pickSectionCommand(narrowPage, clientes, LIST.renameSection)
  await expect(opened).toHaveCount(0)
  const field = sectionName(narrowPage)
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(clientes)
  expect((await boxOf(field)).height).toBeGreaterThanOrEqual(44)
  await field.fill('Contas')
  await field.press('Enter')
  await expectSectionName('Contas', clientes)
  await seedForMove()
})

test('P. the wide delete confirm uses all three counts and focuses the next section', async () => {
  test.setTimeout(120_000)
  await seedForMove()
  const empty = 'Vazia'
  await putSections({ ...seed, sections: [...seed.sections, { id: 's-vazia', name: empty }], collapsed: ['s-cli'] })
  await expectSectionOrder([projeto, clientes, empty])
  await expectExpanded(clientes, false)
  await withCountedPuts(async (count) => {
    await pickSectionCommand(widePage, empty, LIST.deleteSection)
    const dialog = deleteConfirm(widePage, empty)
    await expect(dialog.getByText(LIST.deleteSectionEmpty, { exact: true })).toBeVisible()
    const cancel = actionButton(dialog, MANAGE.cancel)
    await expect(cancel).toBeFocused()
    await cancel.click()
    await expect(dialog).toHaveCount(0)
    await expect(toggle(widePage, empty)).toBeFocused()
    await collapseAndExpand(empty)
    expect(count()).toBe(2)
  })
  await pickSectionCommand(widePage, projeto, LIST.deleteSection)
  const multiple = deleteConfirm(widePage, projeto)
  await expect(multiple.getByText(LIST.deleteSectionBody(2), { exact: true })).toBeVisible()
  await widePage.keyboard.press('Escape')
  await expect(multiple).toHaveCount(0)
  await expect(toggle(widePage, projeto)).toBeFocused()

  await pickSectionCommand(widePage, clientes, LIST.deleteSection)
  const single = deleteConfirm(widePage, clientes)
  await expect(single.getByText(LIST.deleteSectionBody(1), { exact: true })).toBeVisible()
  await actionButton(single, LIST.deleteSection).click()
  await expect(single).toHaveCount(0)
  for (const page of devices()) {
    await expect(section(page, clientes)).toHaveCount(0, { timeout })
    await expect(movedRow(page, LIST.channels, `#${cli}`)).toBeVisible({ timeout })
  }
  await expect(async () => {
    const stored = await storedSections()
    expect(stored.sections.map(({ id }) => id)).not.toContain('s-cli')
    expect(Object.hasOwn(stored.conversations, cliRoom)).toBe(false)
    expect(stored.collapsed).not.toContain('s-cli')
  }).toPass({ timeout })
  await expect(toggle(widePage, empty)).toBeFocused()
  await seedForMove()
})

test('Q. the phone confirm puts the two touch buttons on one line', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await pickSectionCommand(narrowPage, clientes, LIST.deleteSection)
  await expect(sectionSheet(narrowPage, clientes)).toHaveCount(0)
  const dialog = deleteConfirm(narrowPage, clientes)
  await expect(dialog.getByRole('button')).toHaveText([MANAGE.cancel, LIST.deleteSection])
  const cancel = actionButton(dialog, MANAGE.cancel)
  const remove = actionButton(dialog, LIST.deleteSection)
  await expect(cancel).toBeFocused()
  const [left, right] = await Promise.all([boxOf(cancel), boxOf(remove)])
  expect(left.y).toBeCloseTo(right.y)
  expect(left.x).toBeLessThan(right.x)
  for (const box of [left, right]) expect(box.height).toBeGreaterThanOrEqual(44)
  await remove.tap()
  for (const page of devices()) {
    await expect(section(page, clientes)).toHaveCount(0, { timeout })
    await expect(movedRow(page, LIST.channels, `#${cli}`)).toBeVisible({ timeout })
  }
  await expect(dialog).toHaveCount(0)
  await seedForMove()
})

test('R. a failed rename, move or delete restores the section and leaves one status', async () => {
  test.setTimeout(120_000)
  await seedForMove()
  await widePage.route('**/account_data/io.tayet.sections', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  )
  const status = section(widePage, clientes).getByRole('status')
  const allStatuses = conversations(widePage).getByRole('status')
  try {
    await pickSectionCommand(widePage, clientes, LIST.renameSection)
    const field = sectionName(widePage)
    await field.fill('Falhou')
    await field.press('Enter')
    await expect(status).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expect(section(widePage, 'Falhou')).toHaveCount(0)
    await expect(allStatuses).toHaveCount(1)

    await pickSectionCommand(widePage, clientes, LIST.moveSectionUp)
    await expect(status).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expectSectionOrder([projeto, clientes])
    await expect(allStatuses).toHaveCount(1)

    await pickSectionCommand(widePage, clientes, LIST.deleteSection)
    const dialog = deleteConfirm(widePage, clientes)
    await actionButton(dialog, LIST.deleteSection).click()
    await expect(dialog).toHaveCount(0)
    await expect(status).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expect(movedRow(widePage, clientes, `#${cli}`)).toBeVisible({ timeout })
    await expect(allStatuses).toHaveCount(1)
  } finally {
    await widePage.unrouteAll({ behavior: 'wait' })
  }
  await toggle(widePage, projeto).click()
  await expectExpanded(projeto, false)
  await expect(allStatuses).toHaveCount(0)
  await toggle(widePage, projeto).click()
  await expectExpanded(projeto, true)
  await expectStored([])
})

test('S. section options and delete confirms keep protocol details and section ids out of both pages', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  const opened = await openSectionMenu(clientes)
  const phoneOptions = await openSectionSheet(clientes)
  const expectClean = async () => {
    await expectNoProtocolLeak(...devices())
    const { sections } = await storedSections()
    for (const page of devices()) {
      const html = await page.content()
      for (const { id } of sections) expect(html).not.toContain(id)
    }
  }
  await expectClean()
  await menuCommand(opened, LIST.deleteSection).click()
  await actionButton(phoneOptions, LIST.deleteSection).tap()
  for (const page of devices()) await expect(deleteConfirm(page, clientes)).toBeVisible()
  await expectClean()
  for (const page of devices()) {
    await page.keyboard.press('Escape')
    await expect(deleteConfirm(page, clientes)).toHaveCount(0)
  }
})

const dragGhost = () => widePage.locator('.channel-drag-ghost')
const dropTargets = () => widePage.locator('.channel-list__section[data-drop-target]')
const wideHeading = () => widePage.getByRole('main').getByRole('heading', { level: 2 })

async function dragRow(row: Locator, to: Locator, { release = true, before }: {
  release?: boolean
  before?: () => Promise<void>
} = {}): Promise<void> {
  await row.scrollIntoViewIfNeeded()
  const from = await boxOf(row)
  const target = await boxOf(to)
  const x = target.x + target.width / 2
  const y = target.y + target.height / 2
  await widePage.mouse.move(from.x + 24, from.y + from.height / 2)
  await widePage.mouse.down()
  try {
    await widePage.mouse.move(x, y, { steps: 8 })
    await widePage.mouse.move(x + 1, y)
    await before?.()
  } finally {
    if (release) await widePage.mouse.up()
  }
}

test('T. wide: drags a channel into a personal section and back on both devices', async () => {
  test.setTimeout(120_000)
  await seedForMove()
  await orgChannel(widePage).click()
  await expect(wideHeading()).toHaveText(LIST.orgChannel)
  await dragRow(channelRow(widePage, solto), section(widePage, clientes), {
    before: async () => {
      await expect(dragGhost()).toBeVisible()
      await expect(dragGhost()).toHaveText(`#${solto}`)
      // The origin's hidden children no longer give the button an accessible name.
      await expect(section(widePage, LIST.channels).locator('li.channel-row[data-dragging]')).toHaveCount(1)
      await expect(dropTargets()).toHaveCount(1)
      await expect(dropTargets()).toHaveAttribute('aria-label', clientes)
      await expectNoProtocolLeak(widePage)
      const html = await widePage.content()
      for (const { id } of (await storedSections()).sections) expect(html).not.toContain(id)
    },
  })
  await expect(dragGhost()).toHaveCount(0)
  await expect(widePage.locator('[data-dragging], [data-drop-target]')).toHaveCount(0)
  for (const page of devices()) await expect(movedRow(page, clientes, `#${solto}`)).toBeVisible({ timeout })
  await expect.poll(storedSections, { timeout }).toEqual({ ...seed, conversations: { ...seed.conversations, [soltoRoom]: 's-cli' } })
  await expect(wideHeading()).toHaveText(LIST.orgChannel)
  const moved = movedRow(widePage, clientes, `#${solto}`)
  await expect(moved).toBeFocused()
  await dragRow(moved, section(widePage, LIST.channels))
  for (const page of devices()) await expect(channelRow(page, solto)).toBeVisible({ timeout })
  await expectStored([])
  await expect(wideHeading()).toHaveText(LIST.orgChannel)
})

test('U. wide: invalid targets and Escape write nothing, and a short move clicks', async () => {
  test.setTimeout(120_000)
  await seedForMove()
  await orgChannel(widePage).click()
  await expect(wideHeading()).toHaveText(LIST.orgChannel)
  const projectChannel = movedRow(widePage, projeto, `#${alfa}`)
  const edna = movedRow(widePage, projeto, 'edna')
  const target = section(widePage, clientes)
  await withCountedPuts(async (count) => {
    const noTarget = { before: async () => {
      await expect(dragGhost()).toBeVisible()
      await expect(dropTargets()).toHaveCount(0)
    } }
    await dragRow(edna, section(widePage, LIST.channels), noTarget)
    await expect(edna).toBeVisible()
    await expect(wideHeading()).toHaveText(LIST.orgChannel)
    await dragRow(projectChannel, section(widePage, projeto), noTarget)
    await expect(projectChannel).toBeVisible()
    await expect(wideHeading()).toHaveText(LIST.orgChannel)
    await dragRow(projectChannel, widePage.getByRole('main'), noTarget)
    await expect(projectChannel).toBeVisible()
    await expect(wideHeading()).toHaveText(LIST.orgChannel)
    try {
      await dragRow(projectChannel, target, { release: false })
      await expect(dropTargets()).toHaveAttribute('aria-label', clientes)
      await widePage.keyboard.press('Escape')
      await expect(dragGhost()).toHaveCount(0)
    } finally {
      await widePage.mouse.up()
    }
    await expect(projectChannel).toBeVisible()
    await expect(wideHeading()).toHaveText(LIST.orgChannel)

    await projectChannel.scrollIntoViewIfNeeded()
    const from = await boxOf(projectChannel)
    const x = from.x + 24
    const y = from.y + from.height / 2
    await widePage.mouse.move(x, y)
    await widePage.mouse.down()
    await widePage.mouse.move(x + 3, y)
    await widePage.mouse.up()
    await expect(wideHeading()).toHaveText(`#${alfa}`)
    await collapseAndExpand(projeto)
    await expectStored([])
    expect(count()).toBe(2)
  })
})

test('V. wide: drops on a collapsed section and returns a DM to Direct messages', async () => {
  test.setTimeout(120_000)
  await putSections({ ...seed, collapsed: ['s-cli'] })
  await expectExpanded(clientes, false)
  await expectExpanded(projeto, true)
  for (const page of devices()) await expect(movedRow(page, projeto, 'edna')).toBeVisible({ timeout })
  const label = toggle(widePage, clientes)
  await dragRow(movedRow(widePage, projeto, 'edna'), label, {
    before: async () => { await expect(dropTargets()).toHaveAttribute('aria-label', clientes) },
  })
  await expect(movedRow(widePage, projeto, 'edna')).toHaveCount(0)
  await expect(label).toHaveAttribute('aria-expanded', 'false')
  await expect(label).toBeFocused()
  await label.click()
  await expectExpanded(clientes, true)
  for (const page of devices()) await expect(movedRow(page, clientes, 'edna')).toBeVisible({ timeout })
  await dragRow(movedRow(widePage, clientes, 'edna'), section(widePage, LIST.dms))
  for (const page of devices()) await expect(dmWith(page, 'edna')).toBeVisible({ timeout })
  await seedForMove()
})

test('W. a failed drop restores the original row, its note and focus', async () => {
  test.setTimeout(90_000)
  await seedForMove()
  await widePage.route('**/account_data/io.tayet.sections', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  )
  const statuses = conversations(widePage).getByRole('status')
  try {
    const original = movedRow(widePage, projeto, `#${alfa}`)
    await dragRow(original, section(widePage, clientes))
    await expect(original.locator('..').getByRole('status')).toHaveText(LIST.sectionSaveFailed, { timeout })
    await expect(movedRow(widePage, clientes, `#${alfa}`)).toHaveCount(0)
    await expect(statuses).toHaveCount(1)
    await expect(original).toBeFocused()
  } finally {
    await widePage.unrouteAll({ behavior: 'wait' })
  }
  await toggle(widePage, projeto).click()
  await expectExpanded(projeto, false)
  await expect(statuses).toHaveCount(0)
  await toggle(widePage, projeto).click()
  await expectExpanded(projeto, true)
  await expectStored([])
})

const captureParts = {
  header: '.channel-list__section[aria-label="Projeto Alfa"] .channel-list__section-header',
  button: '.channel-list__section[aria-label="Projeto Alfa"] .channel-list__section-toggle',
  text: '.channel-list__section[aria-label="Projeto Alfa"] .channel-list__section-label',
  chevron: '.channel-list__section[aria-label="Projeto Alfa"] .channel-list__section-chevron',
  collapsedChevron: '.channel-list__section-toggle[aria-expanded="false"] .channel-list__section-chevron',
  dot: '.channel-list__section-header .channel__unread-dot',
  pill: '.channel-list__section-header .badge--mention',
  compose: '.channel-list__section-header .channel-list__section-add',
  empty: '.channel-list__empty--personal',
  emptyDefault: `.channel-list__section[aria-label="${LIST.dms}"] .channel-list__empty`,
  note: '.channel-list__section-note',
  row: '.channel-list__section[aria-label="Projeto Alfa"] .channel',
  menu: '.conversation-menu:not(.conversation-menu--move)',
  moveItem: '.conversation-menu__item[aria-haspopup="menu"]',
  submenu: '.conversation-menu--move',
  radio: '[role="menuitemradio"]',
  check: '[role="menuitemradio"][aria-checked="true"] .conversation-move__check svg',
  separator: '.conversation-move__separator',
  scrollPart: '.conversation-move__sections',
  sheetHeader: '.conversation-sheet__header',
  sheetRow: '.conversation-sheet__moves .message-sheet__row',
  fieldFrame: '.channel-list__create',
  field: '.channel-list__create-input',
  fieldError: '.channel-list__create-error',
  sectionMore: '.channel-list__section-header[data-open] .channel-list__section-more',
  sectionMenu: `[role="menu"][aria-label^="${LIST.sectionOptions('')}"]`,
  sectionMenuItem: `[aria-label^="${LIST.sectionOptions('')}"] .conversation-menu__item`,
  sectionMenuDisabled: `[aria-label^="${LIST.sectionOptions('')}"] .conversation-menu__item[aria-disabled="true"]`,
  sectionMenuDanger: '.conversation-menu__item--danger',
  sectionMenuSeparator: `[aria-label^="${LIST.sectionOptions('')}"] [role="separator"]`,
  sectionSheetRow: `[aria-label^="${LIST.sectionOptions('')}"] .message-sheet__row`,
  sectionSheetDanger: `[aria-label^="${LIST.sectionOptions('')}"] .message-sheet__row--danger`,
  renameFrame: '.channel-list__rename',
  renameField: '.channel-list__rename .channel-list__create-input',
  renameError: '.channel-list__rename .channel-list__create-error',
  deleteBox: '[role="alertdialog"]',
  deleteDot: '[role="alertdialog"] .manage-dialog__dot',
  deleteTitle: '[role="alertdialog"] h3',
  deleteBody: '[role="alertdialog"] .manage-dialog__body',
  deleteCancel: '[role="alertdialog"] .ui-button[data-variant="secondary"]',
  deleteAction: '[role="alertdialog"] .ui-button[data-variant="danger-fill"]',
  dragGhost: '.channel-drag-ghost',
  dragOrigin: '.channel-row[data-dragging] > .channel',
  dragTarget: '.channel-list__section[data-drop-target]',
}
const fields = [
  'width', 'height', 'min-height', 'padding', 'margin', 'gap', 'border-radius', 'outline-offset',
  'background-color', 'color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing',
  'text-transform', 'transform', 'max-width', 'max-height', 'overflow-y', 'border-color', 'border-width',
  'min-width', 'box-shadow', 'outline-color', 'outline-width', 'display', 'flex', 'z-index', 'cursor',
]
const folder = 'fidelity-results/sections'

async function capture(page: Page, state: string, sweep: Record<string, unknown>): Promise<void> {
  const width = page === widePage ? 'wide' : 'narrow'
  const root = page.locator('html')
  const original = await root.getAttribute('data-theme')
  try {
    for (const theme of ['light', 'dark'] as const) {
      const name = `${width}-${theme}-${state}`
      await root.evaluate((element, theme) => {
        if (theme === 'dark') element.setAttribute('data-theme', 'dark')
        else element.removeAttribute('data-theme')
      }, theme)
      const options = { path: `${folder}/${name}.png`, scale: 'css', caret: 'hide', animations: 'disabled' } as const
      if (width === 'wide' && !['move-menu', 'section-menu', 'delete', 'drag'].includes(state)) await page.locator('.sidebar').screenshot(options)
      else await page.screenshot(options)
      sweep[name] = {
        viewport: page.viewportSize(),
        parts: await page.evaluate(({ parts, fields }) => {
          const styles: Record<string, Record<string, string>> = {}
          for (const [part, selector] of Object.entries(parts)) {
            const element = document.querySelector(selector)
            if (!element) continue
            const style = getComputedStyle(element)
            styles[part] = Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)]))
          }
          return styles
        }, { parts: captureParts, fields }),
      }
    }
  } finally {
    await root.evaluate((element, theme) => {
      if (theme === null) element.removeAttribute('data-theme')
      else element.setAttribute('data-theme', theme)
    }, original)
  }
}

test('35. capture section lists, failures, options, name fields, delete confirms and drag in both themes', async () => {
  test.setTimeout(240_000)
  await mkdir(folder, { recursive: true })
  const heading = widePage.getByRole('main').getByRole('heading', { level: 2 })
  const sweep: Record<string, unknown> = {}
  const shoot = async (state: string) => {
    for (const page of devices()) await capture(page, state, sweep)
  }
  try {
    await orgChannel(widePage).click()
    await expect(heading).toHaveText(LIST.orgChannel, { timeout })
    await widePage.mouse.move(0, 0)
    await expect(conversations(narrowPage)).toBeVisible({ timeout })
    await expectStored([])
    await shoot('personal')

    try {
      await dragRow(channelRow(widePage, solto), section(widePage, clientes), { release: false })
      await expect(dragGhost()).toBeVisible()
      await expect(dropTargets()).toHaveAttribute('aria-label', clientes)
      await capture(widePage, 'drag', sweep)
    } finally {
      await widePage.mouse.up()
    }
    await expect(movedRow(narrowPage, clientes, `#${solto}`)).toBeVisible({ timeout })
    await seedForMove()

    const token = await sessionToken(ednaPage)
    await expect(heading).toHaveText(LIST.orgChannel, { timeout })
    await sendMention(token, cliRoom, protocolUserId('telma'), `telma, clientes ${ts}`)
    await sendText(token, soltoRoom, `Canal com mensagem ${ts}`)
    await toggle(widePage, clientes).click()
    await expectExpanded(clientes, false)
    await toggle(widePage, LIST.channels).click()
    await expectExpanded(LIST.channels, false)
    for (const page of devices()) {
      await expect(pill(page, clientes)).toBeVisible({ timeout })
      await expect(dot(page, LIST.channels)).toBeVisible({ timeout })
    }
    await widePage.mouse.move(0, 0)
    await shoot('collapsed')

    const remaining = { ...seed.conversations }
    delete remaining[cliRoom]
    await putSections({ ...seed, conversations: remaining })
    await expectExpanded(clientes, true)
    await expectExpanded(LIST.channels, true)
    for (const page of devices()) {
      await expect(section(page, clientes).getByText(LIST.empty, { exact: true })).toBeVisible({ timeout })
    }
    await shoot('empty')

    await putSections(seed)
    for (const page of devices()) {
      await expect(movedRow(page, clientes, `#${cli}`)).toBeVisible({ timeout })
      await failedToggle(page)
      if (page === widePage) await widePage.mouse.move(0, 0)
      await capture(page, 'failed', sweep)
    }
    await toggle(widePage, projeto).click()
    await expectExpanded(projeto, false)
    await toggle(narrowPage, projeto).tap()
    await expectExpanded(projeto, true)
    await seedForMove()
    await openMoves(channelRow(widePage, solto), solto)
    await capture(widePage, 'move-menu', sweep)
    await widePage.keyboard.press('Tab')

    await openPhoneMoves(channelRow(narrowPage, solto), solto)
    await capture(narrowPage, 'move-sheet', sweep)
    await narrowPage.keyboard.press('Escape')

    for (const page of devices()) {
      const field = await openCreate(channelRow(page, solto), solto, page === narrowPage)
      await capture(page, 'create', sweep)
      await field.fill('clientes')
      await field.press('Enter')
      await expect(conversations(page).getByRole('alert')).toHaveText(LIST.sectionNameTaken)
      await capture(page, 'create-error', sweep)
      await field.press('Escape')
      await expect(field).toHaveCount(0)
    }
    const sectionMenuOpen = await openSectionMenu(clientes)
    await capture(widePage, 'section-menu', sweep)
    await widePage.keyboard.press('Escape')
    await expect(sectionMenuOpen).toHaveCount(0)

    const sectionSheetOpen = await openSectionSheet(clientes)
    await capture(narrowPage, 'section-sheet', sweep)
    await narrowPage.keyboard.press('Escape')
    await expect(sectionSheetOpen).toHaveCount(0)

    for (const page of devices()) {
      await pickSectionCommand(page, projeto, LIST.renameSection)
      const field = sectionName(page)
      await expect(field).toBeFocused()
      await expect.poll(() => field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, projeto.length])
      await capture(page, 'rename', sweep)
      await field.fill(clientes)
      await field.press('Enter')
      await expect(section(page, projeto).getByRole('alert')).toHaveText(LIST.sectionNameTaken)
      await capture(page, 'rename-error', sweep)
      await field.press('Escape')
      await expect(field).toHaveCount(0)

      await pickSectionCommand(page, projeto, LIST.deleteSection)
      const dialog = deleteConfirm(page, projeto)
      await expect(dialog.getByText(LIST.deleteSectionBody(2), { exact: true })).toBeVisible()
      await capture(page, 'delete', sweep)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
    await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2) + '\n')
  } finally {
    await putSections(seed)
  }
})
