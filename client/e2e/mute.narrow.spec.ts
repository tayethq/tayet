import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { LINO, RUTE } from './fixtures/users'
import { signIn } from './support/login'
import { channelRow, conversations, dmWith, expectTabTitle, messages, orgChannel, send, startDm, unreadOf } from './support/workspace'
import { expectNoProtocolLeak } from './support/assertions'
import { addMember, createChannel, deleteChannelsNamed, deleteSharedRooms, openManage } from './support/rooms'
import { LIST, MANAGE } from './support/labels'
import { longPress, menu, openRowMenu, options, sheet } from './support/row-options'
import { protocolUserId, roomsNamed, sharedRoomsBesidesOrgChannel } from './support/server-facts'
import { HOMESERVER, sendMention, sendText } from '../test/support/synapse'

// Phone project: muting a conversation. rute mutes on a wide window, from the row's options menu; lino mutes on
// the phone, from the sheet a long press opens. The server's push rule and its counts are read raw, and every
// zero is read after a witness (the control channel's unread) and with the three checks of a row at zero.

const prefix = 'mute-a1-'
const ts = Date.now()
const channel = `${prefix}${ts}`
const control = `${prefix}ctl-${ts}`
// Long enough to be cut on the wide header (1180) as on the phone's; no length limit in the client.
const long = `${prefix}long-${ts}-${'a-channel-name-long-enough-to-be-cut-'.repeat(4)}end`
const TOUCH_FLOOR = 44
const MUTE_TWEAK = 'io.tayet.mute'
const PUSH_TWEAK = 'io.tayet.push'
const partSelectors: Record<string, string[]> = {
  'row-button': ['.channel[data-muted]'],
  name: ['.channel[data-muted] .channel__name'],
  'row-bell': ['.channel__muted'],
  more: ['.channel-row[data-open] .channel-row__more', '.channel-row:hover .channel-row__more', '.channel-row:focus-within .channel-row__more'],
  pill: ['.channel[data-muted] .badge'],
  menu: ['.conversation-menu'],
  'menu-item': ['.conversation-menu__item'],
  'sheet-row': ['.message-sheet__row'],
  'sheet-icon': ['.message-sheet__row svg'],
  'header-title': ['.channel-header__name', '.ui-screen-header__title'],
  'header-bell': ['.channel-header__muted'],
  'header-name': ['.channel-header__title-text'],
  'error-note': ['.channel-row__note'],
}
const fields = [
  'width', 'height', 'min-width', 'min-height', 'padding', 'margin', 'gap', 'border-radius', 'border-width',
  'border-color', 'background-color', 'box-shadow', 'color', 'opacity', 'font-family', 'font-size', 'font-weight',
  'line-height', 'outline-offset',
]

let phone: BrowserContext
let wide: BrowserContext
let narrowPage: Page
let widePage: Page
let mutedRoom: string
let controlRoom: string
let dmRoom: string

const sessionToken = (page: Page): Promise<string> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }).accessToken ?? '')

const mutedMark = (row: Locator) => row.getByRole('img', { name: LIST.muted, exact: true })
const headerMark = (page: Page) =>
  page.getByRole('main').getByRole('heading', { level: 2 }).getByRole('img', { name: LIST.muted, exact: true })

// The row button's accessible name, read the way unreadOf reads it; an empty name throws, never reads as zero.
async function rowName(row: Locator): Promise<string> {
  const snapshot = await row.ariaSnapshot()
  const name = /^- button "(.*?)"(?::|$)/m.exec(snapshot)?.[1] ?? ''
  if (name === '') throw new Error('the row has no accessible name')
  return name
}

// A row at zero: the name holds the conversation's name and no unread label, and no dot nor badge is in the row.
async function expectRowAtZero(row: Locator, name: string): Promise<void> {
  await expect(async () => {
    const spoken = await rowName(row)
    expect(spoken).toContain(name)
    expect(spoken).not.toMatch(LIST.unreadSuffix)
    expect(spoken).not.toMatch(LIST.mentionsSuffix)
    expect(await row.locator('.channel__unread-dot').count()).toBe(0)
    expect(await row.locator('.badge').count()).toBe(0)
  }).toPass({ timeout: 30_000 })
}

// rute's counts of one room, by a fresh /sync of her own session (a nonce in the filter keeps it fresh). A room
// missing from the joined rooms, or a count that is not a number, throws: neither is ever read as zero.
async function serverCounts(roomId: string): Promise<{ notification: number; highlight: number }> {
  const token = await sessionToken(widePage)
  const filter = JSON.stringify({
    room: { rooms: [roomId], timeline: { limit: 1 }, state: { limit: 0 } },
    account_data: { types: [`nonce.${Date.now()}`] },
    presence: { types: [] },
  })
  const res = await fetch(`${HOMESERVER}/_matrix/client/v3/sync?timeout=0&filter=${encodeURIComponent(filter)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(`sync answered ${res.status}`)
  const body = (await res.json()) as { rooms?: { join?: Record<string, { unread_notifications?: Record<string, unknown> }> } }
  const room = body.rooms?.join?.[roomId]
  if (!room) throw new Error('the room is not among the joined rooms of the answer')
  const notification = room.unread_notifications?.['notification_count']
  const highlight = room.unread_notifications?.['highlight_count']
  if (typeof notification !== 'number' || typeof highlight !== 'number') throw new Error('a count is not a number')
  return { notification, highlight }
}

// rute's push rule of one room, read raw. Only the status and the actions leave this function.
async function ruleOf(roomId: string): Promise<{ status: number; actions: unknown[] }> {
  const token = await sessionToken(widePage)
  const res = await fetch(`${HOMESERVER}/_matrix/client/v3/pushrules/global/room/${encodeURIComponent(roomId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (res.status !== 200) return { status: res.status, actions: [] }
  const { actions } = (await res.json()) as { actions?: unknown[] }
  return { status: 200, actions: actions ?? [] }
}
const tweak = (actions: unknown[], name: string): Record<string, unknown> | undefined =>
  actions.find((a): a is Record<string, unknown> => typeof a === 'object' && a !== null && (a as Record<string, unknown>)['set_tweak'] === name)
// A digest of a rule for one retrying comparison.
async function ruleShape(roomId: string): Promise<{ status: number; mute: boolean; notify: boolean; push: unknown }> {
  const { status, actions } = await ruleOf(roomId)
  return {
    status,
    mute: tweak(actions, MUTE_TWEAK)?.['value'] === true,
    notify: actions.includes('notify'),
    push: tweak(actions, PUSH_TWEAK)?.['value'] ?? null,
  }
}

async function pickFromMenu(page: Page, row: Locator, name: string, item: string): Promise<void> {
  const open = await openRowMenu(page, row, name)
  await expect(open.getByRole('menuitem')).toHaveCount(2)
  await expect(open.getByRole('menuitem').first()).toHaveText(item)
  await open.getByRole('menuitem', { name: item, exact: true }).click()
  await expect(open).toHaveCount(0)
}

async function cleanRooms(): Promise<void> {
  try {
    await deleteSharedRooms('lino', 'rute')
  } finally {
    await deleteChannelsNamed(prefix)
  }
}

async function wideContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ viewport: { width: 1180, height: 720 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await cleanRooms()
  phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  wide = await wideContext(browser)
  narrowPage = await phone.newPage()
  widePage = await wide.newPage()
  await signIn(narrowPage, LINO)
  await signIn(widePage, RUTE)
})

test.afterAll(async () => {
  try {
    await Promise.all([phone?.close(), wide?.close()])
  } finally {
    await cleanRooms()
  }
})

test('1. rute creates the two channels with lino and stays on the organization channel', async () => {
  test.setTimeout(180_000)
  for (const name of [channel, control]) {
    await createChannel(widePage, { name, kind: 'public' })
    await openManage(widePage, name)
    await addMember(widePage, 'lino')
    await widePage.getByRole('button', { name: MANAGE.close }).click()
    await expect(channelRow(narrowPage, name)).toBeVisible({ timeout: 60_000 })
  }
  const [muted] = await roomsNamed(channel)
  const [ctl] = await roomsNamed(control)
  expect([muted, ctl].every(Boolean)).toBe(true)
  mutedRoom = muted!
  controlRoom = ctl!
  await orgChannel(widePage).click()
})

test('2. wide: the row menu mutes; the row and the header show the crossed bell; the menu then offers unmute', async () => {
  test.setTimeout(60_000)
  const row = channelRow(widePage, channel)
  await pickFromMenu(widePage, row, channel, LIST.mute)
  await expect(mutedMark(row)).toBeVisible()
  await row.click()
  await expect(headerMark(widePage)).toBeVisible()
  await orgChannel(widePage).click()
  const open = await openRowMenu(widePage, row, channel)
  await expect(open.getByRole('menuitem')).toHaveCount(2)
  await expect(open.getByRole('menuitem').first()).toHaveText(LIST.unmute)
})

test('3. the open menu is not clipped by the conversation list', async () => {
  const open = menu(widePage, channel)
  const facts = await open.evaluate((m, nav) => {
    let scroller: Element | null = nav
    while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    const r = m.getBoundingClientRect()
    const n = (nav as Element).getBoundingClientRect()
    // Each corner is probed just inside its rounded edge: a corner of radius r curves r·(1 − 1/√2) in along the
    // diagonal, so the probe sits that far in plus 1px, and never less than 2px.
    const style = getComputedStyle(m)
    const inset = (corner: string): number =>
      Math.max(2, (parseFloat(style.getPropertyValue(`border-${corner}-radius`)) || 0) * (1 - Math.SQRT1_2) + 1)
    const [tl, tr, bl, br] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(inset) as [number, number, number, number]
    const points = [
      [r.left + tl, r.top + tl], [r.right - tr, r.top + tr], [r.left + bl, r.bottom - bl], [r.right - br, r.bottom - br],
      [(r.left + r.right) / 2, (r.top + r.bottom) / 2],
    ]
    return {
      scroller: scroller !== null,
      contained: scroller?.contains(m) ?? true,
      beyond: r.right > n.right,
      inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      hits: points.map(([x, y]) => {
        const hit = document.elementFromPoint(x!, y!)
        return hit !== null && m.contains(hit)
      }),
    }
  }, await conversations(widePage).elementHandle())
  expect(facts).toEqual({ scroller: true, contained: false, beyond: true, inside: true, hits: [true, true, true, true, true] })
  await widePage.keyboard.press('Escape')
  await expect(open).toHaveCount(0)
})

test('4. the server holds the mute rule: the tweak, no notify, no push tweak', async () => {
  const { status, actions } = await ruleOf(mutedRoom)
  expect(status).toBe(200)
  expect(tweak(actions, MUTE_TWEAK)).toBeDefined()
  expect(actions.includes('notify')).toBe(false)
  expect(tweak(actions, PUSH_TWEAK)).toBeUndefined()
})

test('5. a common message does not mark the muted row', async () => {
  test.setTimeout(90_000)
  const token = await sessionToken(narrowPage)
  await sendText(token, mutedRoom, `comum ${ts}`)
  await sendText(token, controlRoom, `controle ${ts}`)
  await expect.poll(() => unreadOf(channelRow(widePage, control)), { timeout: 60_000 }).toBe(1)
  await expectRowAtZero(channelRow(widePage, channel), channel)
  await expect.poll(async () => (await serverCounts(mutedRoom)).notification, { timeout: 30_000 }).toBe(0)
})

test('6. a mention still marks it: the pill, the name not bold, the highlight and the tab title', async () => {
  test.setTimeout(90_000)
  const row = channelRow(widePage, channel)
  const weight = await row.locator('.channel__name').evaluate((e) => getComputedStyle(e).fontWeight)
  await sendMention(await sessionToken(narrowPage), mutedRoom, protocolUserId('rute'), `rute, veja ${ts}`)
  await expect.poll(async () => LIST.mentionsSuffix.exec(await rowName(row))?.[1] ?? '', { timeout: 60_000 }).toBe('1')
  expect(await rowName(row)).toMatch(new RegExp(`${LIST.mentions(1)}$`))
  await expect(row.locator('.badge')).toBeVisible()
  expect(await row.locator('.channel__name').evaluate((e) => getComputedStyle(e).fontWeight)).toBe(weight)
  await expect.poll(async () => (await serverCounts(mutedRoom)).highlight, { timeout: 30_000 }).toBe(1)
  await expectTabTitle(widePage, 1)
})

test('7. the mute survives a reload', async () => {
  test.setTimeout(120_000)
  await widePage.reload()
  await expect(mutedMark(channelRow(widePage, channel))).toBeVisible({ timeout: 90_000 })
})

test('8. unmute: the rule is gone and a common message marks the row again', async () => {
  test.setTimeout(120_000)
  const row = channelRow(widePage, channel)
  await row.click()
  await expect(headerMark(widePage)).toBeVisible()
  await orgChannel(widePage).click()
  await expectRowAtZero(row, channel)
  await expect.poll(() => serverCounts(mutedRoom), { timeout: 30_000 }).toEqual({ notification: 0, highlight: 0 })
  await expectTabTitle(widePage, 0)
  await pickFromMenu(widePage, row, channel, LIST.unmute)
  await expect(mutedMark(row)).toHaveCount(0)
  await expect.poll(async () => (await ruleOf(mutedRoom)).status, { timeout: 15_000 }).toBe(404)
  await sendText(await sessionToken(narrowPage), mutedRoom, `de volta ${ts}`)
  await expect.poll(() => rowName(row), { timeout: 60_000 }).toMatch(LIST.unreadSuffix)
  expect(await unreadOf(row)).toBe(1)
  await expect.poll(async () => (await serverCounts(mutedRoom)).notification, { timeout: 30_000 }).toBe(1)
})

test('9. a direct conversation: mute over the push rule, silence, and unmute back to it', async () => {
  test.setTimeout(240_000)
  await startDm(widePage, 'lino')
  const linoRow = dmWith(narrowPage, 'rute')
  await expect(linoRow).toBeVisible({ timeout: 90_000 })
  await linoRow.click()
  await expect(messages(narrowPage)).toBeVisible()
  const named = new Set(await roomsNamed(prefix))
  const dms = (await sharedRoomsBesidesOrgChannel('lino', 'rute')).filter((id) => !named.has(id))
  expect(dms).toHaveLength(1)
  dmRoom = dms[0]!
  await expect.poll(() => ruleShape(dmRoom), { timeout: 60_000 }).toEqual({ status: 200, mute: false, notify: true, push: 'direct' })
  await orgChannel(widePage).click()
  const row = dmWith(widePage, 'lino')
  await pickFromMenu(widePage, row, 'lino', LIST.mute)
  await expect(mutedMark(row)).toBeVisible()
  await row.click()
  await expect(headerMark(widePage)).toBeVisible()
  await orgChannel(widePage).click()
  await expect.poll(() => ruleShape(dmRoom), { timeout: 15_000 }).toEqual({ status: 200, mute: true, notify: false, push: null })
  const before = await unreadOf(channelRow(widePage, control))
  await send(narrowPage, `na conversa ${ts}`)
  await sendText(await sessionToken(narrowPage), controlRoom, `controle de novo ${ts}`)
  await expect.poll(() => unreadOf(channelRow(widePage, control)), { timeout: 60_000 }).toBeGreaterThan(before)
  await expectRowAtZero(row, 'lino')
  await expect.poll(async () => (await serverCounts(dmRoom)).notification, { timeout: 30_000 }).toBe(0)
  await expectTabTitle(widePage, 0)
  await pickFromMenu(widePage, row, 'lino', LIST.unmute)
  await expect(mutedMark(row)).toHaveCount(0)
  await expect.poll(() => ruleShape(dmRoom), { timeout: 15_000 }).toEqual({ status: 200, mute: false, notify: true, push: 'direct' })
})

test('10. narrow: a long press opens the sheet; mute and unmute from it', async () => {
  test.setTimeout(120_000)
  await narrowPage.goBack()
  await expect(conversations(narrowPage)).toBeVisible()
  const row = channelRow(narrowPage, channel)
  await longPress(narrowPage, row, channel)
  const opened = sheet(narrowPage, channel)
  await expect(opened).toBeVisible()
  await expect(opened.getByRole('button')).toHaveCount(2)
  const button = opened.getByRole('button', { name: LIST.mute, exact: true })
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(TOUCH_FLOOR)
  await button.tap()
  await expect(opened).toHaveCount(0)
  await expect(mutedMark(row)).toBeVisible()
  await expect(conversations(narrowPage)).toBeVisible()
  await expect(messages(narrowPage)).toBeHidden()
  await row.click()
  await expect(headerMark(narrowPage)).toBeVisible()
  await narrowPage.goBack()
  await expect(conversations(narrowPage)).toBeVisible()
  await longPress(narrowPage, row, channel)
  await expect(opened.getByRole('button')).toHaveCount(2)
  await opened.getByRole('button', { name: LIST.unmute, exact: true }).tap()
  await expect(opened).toHaveCount(0)
  await expect(mutedMark(row)).toHaveCount(0)
  expect(await narrowPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('11. wide: a failed mute leaves the row and a note; the next try mutes', async () => {
  test.setTimeout(90_000)
  const row = channelRow(widePage, control)
  await widePage.route('**/pushrules/global/room/**', (r) => (r.request().method() === 'PUT' ? r.abort() : r.continue()))
  try {
    await pickFromMenu(widePage, row, control, LIST.mute)
    await expect(conversations(widePage).getByRole('status')).toHaveText(LIST.muteFailed, { timeout: 30_000 })
    await expect(mutedMark(row)).toHaveCount(0)
  } finally {
    await widePage.unrouteAll({ behavior: 'wait' })
  }
  const open = await openRowMenu(widePage, row, control)
  await expect(conversations(widePage).getByRole('status')).toHaveCount(0)
  await expect(open.getByRole('menuitem')).toHaveCount(2)
  await expect(open.getByRole('menuitem').first()).toHaveText(LIST.mute)
  await open.getByRole('menuitem', { name: LIST.mute, exact: true }).click()
  await expect(mutedMark(row)).toBeVisible({ timeout: 30_000 })
})

test('12. the mute surfaces keep protocol details out of the DOM', async () => {
  await expectNoProtocolLeak(widePage)
  await expectNoProtocolLeak(narrowPage)
})

// The header's facts with a long muted title: the name's box cuts (scrollWidth > clientWidth), the bell's box is
// whole inside the header's, and the point at the bell's centre hits the bell.
async function longHeaderFacts(page: Page, narrow: boolean): Promise<{ cut: boolean; inside: boolean; hit: boolean }> {
  return page.evaluate((header) => {
    const box = document.querySelector(header)!
    const heading = box.querySelector('h2')!
    const name = heading.querySelector('.channel-header__title-text')
    const bell = heading.querySelector('.channel-header__muted')
    if (!name || !bell) throw new Error('the long muted title is not on screen')
    const h = box.getBoundingClientRect()
    const b = bell.getBoundingClientRect()
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
    return {
      cut: name.scrollWidth > name.clientWidth,
      inside: b.width > 0 && b.left >= h.left && b.right <= h.right && b.top >= h.top && b.bottom <= h.bottom,
      hit: hit !== null && bell.contains(hit),
    }
  }, narrow ? '.channel-screen-header' : '.channel-header')
}

test('13. a long muted title: the name cuts with the ellipsis and the header bell stays whole, at both widths', async () => {
  test.setTimeout(180_000)
  await createChannel(widePage, { name: long, kind: 'public' })
  await openManage(widePage, long)
  await addMember(widePage, 'lino')
  await widePage.getByRole('button', { name: MANAGE.close }).click()
  const wideRow = channelRow(widePage, long)
  await pickFromMenu(widePage, wideRow, long, LIST.mute)
  await wideRow.click()
  await expect(headerMark(widePage)).toBeVisible()
  expect(await longHeaderFacts(widePage, false)).toEqual({ cut: true, inside: true, hit: true })

  const narrowRow = channelRow(narrowPage, long)
  await expect(narrowRow).toBeVisible({ timeout: 60_000 })
  await longPress(narrowPage, narrowRow, long)
  await sheet(narrowPage, long).getByRole('button', { name: LIST.mute, exact: true }).tap()
  await expect(mutedMark(narrowRow)).toBeVisible()
  await narrowRow.click()
  await expect(headerMark(narrowPage)).toBeVisible()
  expect(await longHeaderFacts(narrowPage, true)).toEqual({ cut: true, inside: true, hit: true })
})

test('14. capture the muted states and their computed styles at both widths and themes', async () => {
  test.setTimeout(240_000)
  const folder = 'fidelity-results/mute'
  await mkdir(folder, { recursive: true })
  const sweep: Record<string, unknown> = {}
  const shoot = async (page: Page, width: 'wide' | 'narrow', state: string): Promise<void> => {
    const original = await page.locator('html').getAttribute('data-theme')
    try {
      for (const theme of ['light', 'dark'] as const) {
        const name = `${width}-${theme}-${state}`
        await page.evaluate((dark) => {
          if (dark) document.documentElement.setAttribute('data-theme', 'dark')
          else document.documentElement.removeAttribute('data-theme')
        }, theme === 'dark')
        if (width === 'wide') {
          // The sidebar and the header, with the menu when it is open.
          const boxes: Array<{ x: number; y: number; width: number; height: number }> = []
          for (const selector of ['.sidebar', '.channel-header', '.conversation-menu']) {
            const part = page.locator(selector).first()
            const box = (await part.count()) > 0 ? await part.boundingBox() : null
            if (box) boxes.push(box)
          }
          const left = Math.min(...boxes.map((b) => b.x))
          const top = Math.min(...boxes.map((b) => b.y))
          const right = Math.max(...boxes.map((b) => b.x + b.width))
          const bottom = Math.max(...boxes.map((b) => b.y + b.height))
          await page.screenshot({ path: `${folder}/${name}.png`, clip: { x: left, y: top, width: right - left, height: bottom - top }, scale: 'css', caret: 'hide', animations: 'disabled' })
        } else {
          await page.screenshot({ path: `${folder}/${name}.png`, scale: 'css', caret: 'hide', animations: 'disabled' })
        }
        sweep[name] = {
          viewport: page.viewportSize(),
          parts: await page.evaluate(({ parts, fields }) => {
            const out: Record<string, Record<string, string>> = {}
            for (const [part, selectors] of Object.entries(parts)) {
              const element = selectors.map((s) => document.querySelector(s)).find((e) => e !== null)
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

  // Both headers with the long muted title (left open by case 13); then the long channel is unmuted on both, so the
  // states below are as they were.
  await expect(headerMark(widePage)).toBeVisible()
  await widePage.mouse.move(0, 0)
  await shoot(widePage, 'wide', 'header-long-muted')
  await expect(headerMark(narrowPage)).toBeVisible()
  await shoot(narrowPage, 'narrow', 'header-long-muted')
  await pickFromMenu(widePage, channelRow(widePage, long), long, LIST.unmute)
  await expect(mutedMark(channelRow(widePage, long))).toHaveCount(0)
  await orgChannel(widePage).click()
  await narrowPage.goBack()
  await expect(conversations(narrowPage)).toBeVisible()
  await longPress(narrowPage, channelRow(narrowPage, long), long)
  await sheet(narrowPage, long).getByRole('button', { name: LIST.unmute, exact: true }).tap()
  await expect(mutedMark(channelRow(narrowPage, long))).toHaveCount(0)

  // Wide: the control channel muted with no mark, the test channel muted with the pill, the direct conversation muted.
  const mutedRow = channelRow(widePage, channel)
  const dmRow = dmWith(widePage, 'lino')
  await pickFromMenu(widePage, mutedRow, channel, LIST.mute)
  await expect(mutedMark(mutedRow)).toBeVisible()
  await pickFromMenu(widePage, dmRow, 'lino', LIST.mute)
  await expect(mutedMark(dmRow)).toBeVisible()
  await sendMention(await sessionToken(narrowPage), mutedRoom, protocolUserId('rute'), `rute, mais uma ${ts}`)
  await expect(mutedRow.locator('.badge')).toBeVisible({ timeout: 60_000 })
  await widePage.mouse.move(0, 0)
  await widePage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await shoot(widePage, 'wide', 'list-muted')
  await mutedRow.click()
  await expect(headerMark(widePage)).toBeVisible()
  await shoot(widePage, 'wide', 'selected-muted')
  await openRowMenu(widePage, mutedRow, channel)
  await shoot(widePage, 'wide', 'menu-open')
  await widePage.keyboard.press('Escape')
  await dmRow.click()
  await expect(headerMark(widePage)).toBeVisible()
  await shoot(widePage, 'wide', 'dm-header-muted')
  await widePage.route('**/pushrules/global/room/**', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()))
  try {
    await pickFromMenu(widePage, channelRow(widePage, control), control, LIST.unmute)
    await expect(conversations(widePage).getByRole('status')).toHaveText(LIST.unmuteFailed, { timeout: 30_000 })
  } finally {
    await widePage.unrouteAll({ behavior: 'wait' })
  }
  await widePage.mouse.move(0, 0)
  await shoot(widePage, 'wide', 'error-note')

  // Narrow: lino mutes the test channel from the sheet; the list, the sheet and the header.
  const row = channelRow(narrowPage, channel)
  await longPress(narrowPage, row, channel)
  await sheet(narrowPage, channel).getByRole('button', { name: LIST.mute, exact: true }).tap()
  await expect(mutedMark(row)).toBeVisible()
  await shoot(narrowPage, 'narrow', 'list-muted')
  await longPress(narrowPage, row, channel)
  await expect(sheet(narrowPage, channel)).toBeVisible()
  await shoot(narrowPage, 'narrow', 'sheet-open')
  await narrowPage.keyboard.press('Escape')
  await expect(sheet(narrowPage, channel)).toHaveCount(0)
  await row.click()
  await expect(headerMark(narrowPage)).toBeVisible()
  await shoot(narrowPage, 'narrow', 'header-muted')
  await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
})

test('15. row options reveal on focus or on hover with a hover-capable pointer', async () => {
  test.setTimeout(90_000)
  await narrowPage.goBack()
  await expect(conversations(narrowPage)).toBeVisible()
  expect(await narrowPage.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)

  const row = channelRow(narrowPage, channel)
  const narrowOptions = options(narrowPage, channel)
  await narrowPage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await row.hover()
  await expect(narrowOptions).toBeHidden()
  expect(await row.evaluate((button) => getComputedStyle(button, '::after').content)).toBe('none')
  for (const mark of await row.locator('.channel__unread-dot, .badge').all()) {
    await expect(mark).toHaveCSS('opacity', '1')
  }

  await row.focus()
  await expect(narrowOptions).toBeVisible()
  await row.tap()
  const heading = narrowPage.getByRole('main').getByRole('heading', { level: 2 })
  await expect(heading).toContainText(channel)
  await narrowPage.goBack()
  await expect(conversations(narrowPage)).toBeVisible()

  const wideOptions = options(widePage, channel)
  await widePage.mouse.move(0, 0)
  await widePage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(wideOptions).toBeHidden()
  await channelRow(widePage, channel).hover()
  await expect(wideOptions).toBeVisible()
})
