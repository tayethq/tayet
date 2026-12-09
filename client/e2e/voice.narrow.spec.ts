import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { ALBA, NUNO } from './fixtures/users'
import { signIn } from './support/login'
import { VISIBILITY_SHIM } from './support/visibility'
import { channelRow, messages, row, threadPanel } from './support/workspace'
import { expectNoProtocolLeak } from './support/assertions'
import { addMember, createChannel, deleteChannelsNamed, deleteSharedRooms, openManage } from './support/rooms'
import { MANAGE, THREAD, TIMELINE, VOICE } from './support/labels'
import { channelFacts, roomsNamed } from './support/server-facts'
import { wav } from './support/media'
import { HOMESERVER, sendText, uploadMedia } from '../test/support/synapse'

const prefix = 'voice-d1-'
const channel = `${prefix}${Date.now()}`
const rootText = 'Uma conversa na thread'
const partNames = ['play', 'disc', 'track', 'bar', 'filled', 'thumb', 'time', 'chip', 'speed', 'retry', 'retry-disc', 'failure']
const fields = [
  'width', 'height', 'min-width', 'padding', 'margin', 'gap', 'border-radius', 'border-width',
  'border-color', 'background-color', 'color', 'font-family', 'font-size', 'font-weight', 'line-height',
]

let phone: BrowserContext
let wide: BrowserContext
let narrowPage: Page
let widePage: Page
let roomId: string
let downloads = 0

const voice = (region: Locator) => region.getByRole('group', { name: VOICE.group('0:03'), exact: true })
const player = (page: Page, index: number) => voice(messages(page)).nth(index)
const play = (group: Locator) => group.getByRole('button', { name: VOICE.play, exact: true })
const pause = (group: Locator) => group.getByRole('button', { name: VOICE.pause, exact: true })
const speed = (group: Locator, value: string) => group.getByRole('button', { name: VOICE.speed(value), exact: true })
const track = (group: Locator) => group.getByRole('slider', { name: VOICE.position, exact: true })
const replies = (page: Page) => threadPanel(page).getByRole('log', { name: THREAD.replies })

const sessionToken = (page: Page): Promise<string> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }).accessToken ?? '')

async function sendAudio(page: Page, name: string, { marked = true, duration = true, broken = false, root }: {
  marked?: boolean; duration?: boolean; broken?: boolean; root?: string
} = {}): Promise<void> {
  const token = await sessionToken(page)
  const bytes = broken ? Buffer.alloc(2000, 42) : wav(3)
  const mimetype = broken ? 'audio/ogg' : 'audio/wav'
  const url = await uploadMedia(token, bytes, mimetype, name)
  const content = {
    msgtype: 'm.audio',
    body: name,
    url,
    info: { mimetype, size: bytes.length, ...(duration ? { duration: 3000 } : {}) },
    ...(duration ? { 'org.matrix.msc1767.audio': { duration: 3000 } } : {}),
    ...(marked ? { 'org.matrix.msc3245.voice': {} } : {}),
    ...(root ? {
      'm.relates_to': { rel_type: 'm.thread', event_id: root, is_falling_back: true, 'm.in_reply_to': { event_id: root } },
    } : {}),
  }
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${randomUUID()}`
  const response = await fetch(`${HOMESERVER}${path}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(content),
  })
  if (!response.ok) throw new Error(`Fixture message send failed with HTTP ${response.status}`)
}

async function cleanRooms(): Promise<void> {
  try {
    await deleteSharedRooms('alba', 'nuno')
  } finally {
    await deleteChannelsNamed(prefix)
  }
}

async function wideContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ viewport: { width: 1180, height: 720 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
}

async function openThread(page: Page): Promise<void> {
  await row(page, rootText).getByRole('button', { name: TIMELINE.replies(1) }).click()
  await expect(voice(replies(page))).toBeVisible()
}

async function showFailure(page: Page): Promise<void> {
  const broken = player(page, 2)
  const alert = broken.getByRole('alert')
  if ((await alert.count()) === 0) await play(broken).click()
  await expect(alert).toHaveText(VOICE.failed)
  await expect(broken.getByRole('button', { name: TIMELINE.retry })).toBeVisible()
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await cleanRooms()
  phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await phone.addInitScript(VISIBILITY_SHIM)
  wide = await wideContext(browser)
  narrowPage = await phone.newPage()
  widePage = await wide.newPage()
  for (const page of [narrowPage, widePage]) {
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path.includes('/media/') && path.includes('/download/')) downloads++
    })
  }
  await signIn(narrowPage, ALBA)
  await signIn(widePage, NUNO)
})

test.afterAll(async () => {
  try {
    await Promise.all([phone?.close(), wide?.close()])
  } finally {
    await cleanRooms()
  }
})

test('both readers see the two voice messages without any download', async () => {
  test.setTimeout(150_000)
  await createChannel(widePage, { name: channel, kind: 'public' })
  await openManage(widePage, channel)
  await addMember(widePage, 'alba')
  await widePage.getByRole('button', { name: MANAGE.close }).click()
  await expect(channelRow(narrowPage, channel)).toBeVisible({ timeout: 60_000 })
  await channelRow(narrowPage, channel).click()
  await expect.poll(async () => {
    const { membership } = await channelFacts(channel)
    return [membership.alba, membership.nuno]
  }, { timeout: 60_000 }).toEqual(['join', 'join'])
  const rooms = await roomsNamed(channel)
  expect(rooms).toHaveLength(1)
  roomId = rooms[0]!
  await sendAudio(narrowPage, 'alba.wav')
  await sendAudio(widePage, 'nuno.wav')
  for (const page of [narrowPage, widePage]) await expect(voice(messages(page))).toHaveCount(2)
  expect(downloads).toBe(0)
})

test('playback advances and returns to zero at the end', async () => {
  const first = player(widePage, 0)
  await play(first).click()
  await expect(pause(first)).toBeVisible()
  await expect(first.getByText(/^0:0[12] \/ 0:03$/)).toBeVisible()
  await expect(play(first)).toBeVisible({ timeout: 15_000 })
  await expect(first.getByText('0:00 / 0:03', { exact: true })).toBeVisible()
})

test('the three speeds cycle and are shared', async () => {
  const first = player(widePage, 0)
  await speed(first, '1×').click()
  await expect(speed(player(widePage, 1), '1,5×')).toBeVisible()
  await speed(first, '1,5×').click()
  await speed(first, '2×').click()
  await expect(speed(first, '1×')).toBeVisible()
})

test('playing the second player pauses the first', async () => {
  const first = player(widePage, 0)
  const second = player(widePage, 1)
  await play(first).click()
  await expect(pause(first)).toBeVisible()
  await play(second).click()
  await expect(pause(second)).toBeVisible()
  await expect(play(first)).toBeVisible()
  await expect(play(second)).toBeVisible({ timeout: 15_000 })
  // Reset both to zero for the later idle and speed captures.
  await track(first).press('Home')
})

test('unmarked audio and marked audio without duration are files', async () => {
  await sendAudio(narrowPage, 'unmarked.wav', { marked: false })
  await sendAudio(widePage, 'no-duration.wav', { duration: false })
  for (const page of [narrowPage, widePage]) {
    for (const name of ['unmarked.wav', 'no-duration.wav']) {
      await expect(messages(page).getByRole('link', { name: TIMELINE.fileLink(name), exact: true })).toBeVisible()
    }
    await expect(voice(messages(page))).toHaveCount(2)
  }
})

test('invalid audio has an alert and retry', async () => {
  await sendAudio(widePage, 'broken.ogg', { broken: true })
  await showFailure(widePage)
})

test('the same voice reply appears in both thread panels', async () => {
  const root = await sendText(await sessionToken(widePage), roomId, rootText)
  await sendAudio(narrowPage, 'reply.wav', { root })
  await openThread(widePage)
  await openThread(narrowPage)
  await threadPanel(widePage).getByRole('button', { name: THREAD.close }).click()
  await narrowPage.goBack()
  await expect(threadPanel(narrowPage)).toHaveCount(0)
  await expect(messages(narrowPage)).toBeVisible()
})

test('the narrow targets are at least 44 high and the page fits', async () => {
  const first = player(narrowPage, 0)
  for (const target of [play(first), track(first), speed(first, '1×')]) {
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  expect(await narrowPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('the voice surfaces keep protocol details out of the DOM', async () => {
  await expectNoProtocolLeak(widePage)
  await expectNoProtocolLeak(narrowPage)
})

test('capture the player and its computed geometry at both widths and themes', async () => {
  test.setTimeout(90_000)
  const folder = 'fidelity-results/voice'
  await mkdir(folder, { recursive: true })
  const sweep: Record<string, unknown> = {}
  for (const [width, page] of [['wide', widePage], ['narrow', narrowPage]] as const) {
    const originalTheme = await page.locator('html').getAttribute('data-theme')
    const capture = async (state: string, region: Locator, target: Locator) => {
      await target.scrollIntoViewIfNeeded()
      for (const theme of ['light', 'dark']) {
        const name = `${width}-${theme}-${state}`
        await page.evaluate((dark) => {
          if (dark) document.documentElement.setAttribute('data-theme', 'dark')
          else document.documentElement.removeAttribute('data-theme')
        }, theme === 'dark')
        await region.screenshot({ path: `${folder}/${name}.png`, scale: 'css', caret: 'hide' })
        sweep[name] = {
          viewport: page.viewportSize(),
          players: await voice(region).evaluateAll((groups, { parts, fields }) =>
            groups.map((box) => Object.fromEntries(
              [['box', box] as const, ...parts.map((part) => [part, box.querySelector(`.voice-player__${part}`)] as const)]
                .flatMap(([part, element]) => {
                  if (!element) return []
                  const style = getComputedStyle(element)
                  return [[part, Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)]))]]
                }),
            )), { parts: partNames, fields }),
        }
      }
    }
    try {
      const first = player(page, 0)
      await capture('idle', messages(page), first)
      await speed(first, '1×').click()
      await track(first).press('ArrowRight')
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await capture('speed', messages(page), first)
      await showFailure(page)
      await capture('failed', messages(page), player(page, 2))
      await openThread(page)
      await capture('thread', replies(page), voice(replies(page)))
    } finally {
      await page.evaluate((theme) => {
        if (theme === null) document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', theme)
      }, originalTheme)
    }
  }
  await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
})
