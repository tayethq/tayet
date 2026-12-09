import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { VITO, ZARA } from './fixtures/users'
import { signIn } from './support/login'
import { installMicrophone } from './support/microphone'
import { channelRow, mainComposer, messages, orgChannel, row, send, threadPanel } from './support/workspace'
import { expectNoProtocolLeak } from './support/assertions'
import { addMember, createChannel, deleteChannelsNamed, deleteSharedRooms, openManage } from './support/rooms'
import { COMPOSER, MANAGE, THREAD, TIMELINE, VOICE } from './support/labels'
import { channelFacts, roomsNamed } from './support/server-facts'
import { HOMESERVER } from '../test/support/synapse'

const prefix = 'voice-d2-'
const channel = `${prefix}${Date.now()}`
const rootText = 'Gravação na thread'
const previewTime = /^0:00 \/ (0:0[1-9])$/

let phone: BrowserContext
let wide: BrowserContext
let narrowPage: Page
let widePage: Page
let roomId: string
let displayedDuration: string

const composer = (page: Page, thread = false) =>
  (thread ? threadPanel(page) : page.getByRole('main')).locator('.composer-region')
const button = (region: Locator, name: string) => region.getByRole('button', { name, exact: true })
const mic = (region: Locator) => button(region, COMPOSER.recordVoice)
const timer = (region: Locator) => region.getByRole('timer')
const stop = (region: Locator) => button(region, VOICE.stop)
const discard = (region: Locator) => button(region, VOICE.discard)
const shortNote = (region: Locator) => region.getByRole('status').filter({ hasText: VOICE.short })
const voices = (region: Locator) => region.getByRole('group', { name: /^Mensagem de voz, / })
const replies = (page: Page) => threadPanel(page).getByRole('log', { name: THREAD.replies })
const sessionToken = (page: Page): Promise<string> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }).accessToken ?? '')

async function clearComposer(page: Page): Promise<void> {
  const editor = mainComposer(page)
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await expect(editor).toHaveText('')
}

async function cleanRooms(): Promise<void> {
  try {
    await deleteSharedRooms('vito', 'zara')
  } finally {
    await deleteChannelsNamed(prefix)
  }
}

const wideContext = (browser: Browser) =>
  browser.newContext({ viewport: { width: 1180, height: 720 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })

async function record(region: Locator, start: () => Promise<void> = () => mic(region).click()) {
  await start()
  await expect(region.getByRole('timer', { name: VOICE.timer('0:03') })).toBeVisible({ timeout: 20_000 })
  await stop(region).click()
  await expect(region.getByText(previewTime)).toBeVisible()
}

async function playToEnd(region: Locator) {
  await button(region, VOICE.play).click()
  await expect(button(region, VOICE.pause)).toBeVisible()
  await expect(button(region, VOICE.play)).toBeVisible({ timeout: 15_000 })
}

async function closeThread(page: Page) {
  if (page === narrowPage) await page.goBack()
  else await button(threadPanel(page), THREAD.close).click()
  await expect(threadPanel(page)).toHaveCount(0)
}

async function openExistingThread(page: Page) {
  const summary = row(page, rootText).getByRole('button', { name: TIMELINE.replies(1) })
  await expect(summary).toBeVisible({ timeout: 60_000 })
  await summary.click()
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await cleanRooms()
  phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  wide = await wideContext(browser)
  await Promise.all([phone.addInitScript(installMicrophone), wide.addInitScript(installMicrophone)])
  narrowPage = await phone.newPage()
  widePage = await wide.newPage()
  await signIn(narrowPage, VITO)
  await signIn(widePage, ZARA)
})

test.afterAll(async () => {
  try {
    await Promise.all([phone?.close(), wide?.close()])
  } finally {
    await cleanRooms()
  }
})

test('the microphone sits next to send on wide and takes its slot when empty on narrow', async () => {
  test.setTimeout(150_000)
  await createChannel(widePage, { name: channel, kind: 'public' })
  await openManage(widePage, channel)
  await addMember(widePage, 'vito')
  await widePage.getByRole('button', { name: MANAGE.close }).click()
  await expect(channelRow(narrowPage, channel)).toBeVisible({ timeout: 60_000 })
  await channelRow(narrowPage, channel).tap()
  await expect.poll(async () => {
    const { membership } = await channelFacts(channel)
    return [membership.vito, membership.zara]
  }, { timeout: 60_000 }).toEqual(['join', 'join'])
  const rooms = await roomsNamed(channel)
  expect(rooms).toHaveLength(1)
  roomId = rooms[0]!

  const desktop = composer(widePage)
  const mobile = composer(narrowPage)
  await expect(mic(desktop)).toBeVisible()
  await expect(button(desktop, COMPOSER.send)).toBeVisible()
  await expect(mic(mobile)).toBeVisible()
  await expect(button(mobile, COMPOSER.send)).toHaveCount(0)
  await mainComposer(narrowPage).fill('rascunho')
  await expect(button(mobile, COMPOSER.send)).toBeVisible()
  await expect(mic(mobile)).toHaveCount(0)
  await clearComposer(narrowPage)
  await expect(mic(mobile)).toBeVisible()
})

test('wide composer records, previews and sends the same voice to both pages', async () => {
  const region = composer(widePage)
  await record(region)
  await expect(discard(region)).toBeVisible()
  await expect(region.getByRole('slider', { name: VOICE.position })).toBeVisible()
  displayedDuration = previewTime.exec((await region.getByText(previewTime).textContent())!)![1]!
  await expect(button(region, COMPOSER.send)).toBeEnabled()
  await playToEnd(region)
  await button(region, COMPOSER.send).click()
  await expect(mainComposer(widePage)).toBeVisible()
  for (const page of [widePage, narrowPage]) {
    await expect(voices(messages(page))).toHaveCount(1)
    await expect(messages(page).getByRole('group', { name: VOICE.group(displayedDuration), exact: true })).toBeVisible()
  }
})

test('the public message carries the voice mark and exactly the duration shown by the preview', async () => {
  const token = await sessionToken(widePage)
  const url = `${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=20`
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error(`Timeline read failed with HTTP ${response.status}`)
  const { chunk } = await response.json() as { chunk: { type: string; content: Record<string, unknown> }[] }
  const content = chunk.find((event) => event.type === 'm.room.message')?.content
  expect(content).toMatchObject({
    msgtype: 'm.audio',
    body: VOICE.filename('webm'),
    info: { mimetype: 'audio/webm' },
  })
  const mark = content?.['org.matrix.msc3245.voice']
  expect(mark).toEqual({})
  const duration = (content?.info as { duration: number }).duration
  expect(Number.isInteger(duration)).toBe(true)
  expect(duration).toBeGreaterThanOrEqual(1000)
  expect(content?.['org.matrix.msc1767.audio']).toMatchObject({ duration })
  expect(`0:0${Math.floor(duration / 1000)}`).toBe(displayedDuration)
})

test('narrow page plays the received voice', async () => {
  await playToEnd(voices(messages(narrowPage)))
})

test('narrow composer discards locally and sends only the next preview', async () => {
  const region = composer(narrowPage)
  await record(region, () => mic(region).tap())
  await discard(region).tap()
  await expect(mainComposer(narrowPage)).toBeVisible()
  await expect(voices(messages(narrowPage))).toHaveCount(1)
  await record(region, () => mic(region).tap())
  await button(region, COMPOSER.send).tap()
  for (const page of [widePage, narrowPage]) await expect(voices(messages(page))).toHaveCount(2)
})

test('a recording stopped immediately shows the short note until typing', async () => {
  const region = composer(widePage)
  await mic(region).click()
  await stop(region).click()
  await expect(shortNote(region)).toHaveText(VOICE.short)
  await expect(voices(messages(widePage))).toHaveCount(2)
  await mainComposer(widePage).fill('a')
  await expect(shortNote(region)).toHaveCount(0)
  await clearComposer(widePage)
})

test('the wide thread sends a voice and narrow thread has its own microphone', async () => {
  test.setTimeout(120_000)
  await send(widePage, rootText)
  const root = row(widePage, rootText)
  await root.hover()
  await button(root, TIMELINE.replyInThread).click()
  const region = composer(widePage, true)
  await record(region)
  await button(region, COMPOSER.send).click()
  await expect(voices(replies(widePage))).toBeVisible()
  await openExistingThread(narrowPage)
  await expect(voices(replies(narrowPage))).toBeVisible()
  await expect(mic(composer(narrowPage, true))).toBeVisible()
  await closeThread(widePage)
  await closeThread(narrowPage)
})

test('changing conversation discards the recording', async () => {
  const region = composer(widePage)
  await mic(region).click()
  await expect(timer(region)).toBeVisible()
  await orgChannel(widePage).click()
  await channelRow(widePage, channel).click()
  await expect(mainComposer(widePage)).toBeVisible()
  await expect(timer(region)).toHaveCount(0)
  await expect(voices(messages(widePage))).toHaveCount(2)
})

test('denied microphone leaves a normal composer and typing dismisses the alert', async () => {
  for (const page of [widePage, narrowPage]) {
    const region = composer(page)
    await page.evaluate(() => { window.__voiceMic = 'deny' })
    await mic(region).click()
    await expect(region.getByRole('alert')).toHaveText(VOICE.denied)
    await expect(mainComposer(page)).toBeVisible()
    await mainComposer(page).fill('a')
    await expect(region.getByRole('alert')).toHaveCount(0)
    await clearComposer(page)
    if (page === narrowPage) await expect(mic(region)).toBeVisible()
    await page.evaluate(() => { delete window.__voiceMic })
  }
})

test('the narrow controls meet the touch floor and the page fits', async () => {
  const region = composer(narrowPage)
  await expect(mic(region)).toBeVisible()
  expect((await mic(region).boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await mic(region).tap()
  await expect(stop(region)).toBeVisible()
  for (const control of [stop(region), discard(region)]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  expect(await narrowPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await discard(region).tap()
})

test('both pages keep protocol details out of the DOM', async () => {
  await expectNoProtocolLeak(widePage, narrowPage)
})

const fields = [
  'width', 'height', 'min-width', 'min-height', 'padding', 'margin', 'gap', 'border-radius', 'border-width',
  'border-color', 'background-color', 'color', 'font-family', 'font-size', 'font-weight', 'line-height',
]
const parts = {
  mic: '.composer-voice__mic', bar: '.composer-voice__bar', discard: '.composer-voice__discard',
  dot: '.composer-voice__dot', timer: '.composer-voice__timer', limit: '.composer-voice__limit',
  stop: '.composer-voice__stop', play: '.voice-player__play', disc: '.voice-player__disc',
  track: '.voice-player__track', trackBar: '.voice-player__bar', filled: '.voice-player__filled',
  thumb: '.voice-player__thumb', time: '.voice-player__time', send: '.composer__send:not(.composer-voice__mic)',
  note: '.composer-voice__note',
}

test('capture the composer at both widths and appearances', async () => {
  test.setTimeout(240_000)
  const folder = 'fidelity-results/voice-record'
  await mkdir(folder, { recursive: true })
  const sweep: Record<string, unknown> = {}
  for (const [width, page] of [['wide', widePage], ['narrow', narrowPage]] as const) {
    const region = composer(page)
    const originalTheme = await page.locator('html').getAttribute('data-theme')
    const setTheme = (theme: string | null) => page.evaluate((value) => {
      if (value === null) document.documentElement.removeAttribute('data-theme')
      else document.documentElement.setAttribute('data-theme', value)
    }, theme)
    const capture = async (state: string, target = region) => {
      for (const theme of ['light', 'dark']) {
        await setTheme(theme === 'dark' ? 'dark' : null)
        const name = `${width}-${theme}-${state}`
        await target.screenshot({ path: `${folder}/${name}.png`, scale: 'css', caret: 'hide' })
        sweep[name] = {
          viewport: page.viewportSize(),
          parts: await target.evaluate((box, { parts, fields }) => Object.fromEntries(
            Object.entries(parts).flatMap(([part, selector]) => {
              const element = box.querySelector(selector)
              if (!element?.getClientRects().length) return []
              const style = getComputedStyle(element)
              return [[part, Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)]))]]
            }),
          ), { parts, fields }),
        }
      }
      await setTheme(originalTheme)
    }

    try {
      await capture('idle')
      await mic(region).click()
      await expect(timer(region)).toBeVisible()
      await capture('recording')
      await discard(region).click()
      await record(region)
      await capture('preview')
      await discard(region).click()
      if (width === 'wide') {
        await mic(region).click()
        await stop(region).click()
        await expect(shortNote(region)).toHaveText(VOICE.short)
        await capture('short')
      }
      await page.evaluate(() => { window.__voiceMic = 'deny' })
      await mic(region).click()
      await expect(region.getByRole('alert')).toHaveText(VOICE.denied)
      await capture('denied')
      await page.evaluate(() => { delete window.__voiceMic })
      await mainComposer(page).fill('a')
      await clearComposer(page)
      if (width === 'narrow') await expect(mic(region)).toBeVisible()
      await openExistingThread(page)
      const thread = composer(page, true)
      await mic(thread).click()
      await expect(timer(thread)).toBeVisible()
      await capture('thread-recording', thread)
      await discard(thread).click()
      await closeThread(page)
    } finally {
      await setTheme(originalTheme)
    }
  }
  await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
})
