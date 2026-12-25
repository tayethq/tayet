import { readFile } from 'node:fs/promises'
import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { DAN, EVA } from './fixtures/users'
import { expectNoProtocolLeak } from './support/assertions'
import {
  expectLinkHover,
  expectNoSidewaysScroll,
  FIDELITY_VIEWPORT,
  fileCardEvidence,
  heightOf,
  hoverOn,
  linkInComposer,
  sizeOf,
} from './support/file-card-fidelity'
import { COMPOSER, TIMELINE, VIEWER } from './support/labels'
import { signIn } from './support/login'
import { attach, holdMedia, MEDIA_DOWNLOAD, MEDIA_UPLOAD, pdf, pdfOf, png } from './support/media'
import { deleteSharedRooms } from './support/rooms'
import { dmWith, mainComposer, messages, row, send, startDm } from './support/workspace'

// Phone project (PLANO-MOBILE §0.14, M4; workspace.md §23.3 items 12 and 13, §23.5 item 2, §25.2 item 7): dan
// at 390×844 with touch, eva on a wide window. A tap on the thumbnail opens the image screen, an entry of the
// stack: the system's back closes it and the history depth comes back. A long press on the thumbnail opens the
// action sheet, not the image (T5). The file is downloaded on the tap. Touch targets of 44 are measured. Taps
// and the long press are driven by CDP (Input.dispatchTouchEvent, Med-1). The file card (docs/PLANO-CARTAO.md
// §8.17; workspace.md §58.1, §65) in its states, the person's own file while sending and after a failed send, and
// the 44 retry also on a wide window with the coarse pointer; no hover style where the device cannot hover. The
// PNGs and the sweep go to fidelity-results/card-file.

const DAN_NAME = 'dan'
const EVA_NAME = 'eva'
const ts = Date.now()
const photo = { name: `foto-${ts}.png`, mime: 'image/png', bytes: png(800, 600) }
const doc = { name: `nota-${ts}.pdf`, mime: 'application/pdf', bytes: pdf(`eva para dan ${ts}`) }
const pdfNamed = (name: string, size: number) => ({ name, mime: 'application/pdf', bytes: pdfOf(`${name} ${ts}`, size) })
// The names and sizes of the artboards.
const boardDoc = pdfNamed('nota-porto-print.pdf', 1_200_000)
const ownDoc = pdfNamed('pedido-1482.pdf', 84_000)
const coarseDoc = pdfNamed(`largo-${ts}.pdf`, 2_000)
const HOLD_MS = 650
const TAP_MS = 40
const TOUCH_FLOOR = 44

let ctxDan: BrowserContext
let ctxEva: BrowserContext
let dan: Page
let eva: Page
let capture: ReturnType<typeof fileCardEvidence>

const fileLink = (page: Page, name: string) => messages(page).getByRole('link', { name: TIMELINE.fileLink(name), exact: true })
// The card itself, by its class, for geometry; the controls inside it go by role and name.
const fileCard = (page: Page, name: string) => row(page, name).locator('.file-card')

const depth = (page: Page) => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0)
const screen = (page: Page) => page.getByRole('dialog', { name: VIEWER.dialog(photo.name) })
const thumb = (page: Page) => messages(page).getByRole('button', { name: VIEWER.open(photo.name), exact: true })

// One touch through CDP at the centre of `at`, held for `ms`.
async function touch(page: Page, at: Locator, ms: number): Promise<void> {
  const box = (await at.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await page.waitForTimeout(ms)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

async function wideContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await deleteSharedRooms(DAN_NAME, EVA_NAME)
  ctxDan = await browser.newContext()
  ctxEva = await wideContext(browser)
  dan = await ctxDan.newPage()
  eva = await ctxEva.newPage()
  capture = fileCardEvidence(dan, 'media.narrow')
  await signIn(dan, DAN)
  await signIn(eva, EVA)
})

test.afterAll(async () => {
  await ctxDan?.close()
  await ctxEva?.close()
  await deleteSharedRooms(DAN_NAME, EVA_NAME)
})

test("1. a tap on the thumbnail opens the image screen; the system's back closes it and the depth comes back", async () => {
  test.setTimeout(150_000)
  await startDm(eva, DAN_NAME)
  await attach(eva, photo)
  await expect(messages(eva).getByRole('button', { name: VIEWER.open(photo.name), exact: true })).toBeVisible({ timeout: 60_000 })

  await expect(dmWith(dan, EVA_NAME)).toBeVisible({ timeout: 60_000 })
  await dmWith(dan, EVA_NAME).click()
  await expect(thumb(dan)).toBeVisible({ timeout: 60_000 })
  // The thumbnail at 4:3, up to 320 wide (§23.10).
  const box = (await thumb(dan).boundingBox())!
  expect(box.width).toBeLessThanOrEqual(320)
  expect(Math.abs(box.width / box.height - 4 / 3)).toBeLessThan(0.02)

  const before = await depth(dan)
  await touch(dan, thumb(dan), TAP_MS)
  await expect(screen(dan)).toBeVisible()
  await expect.poll(() => depth(dan)).toBe(before + 1)
  // Close and "Baixar" on the touch target; the image across the screen's width.
  for (const name of [VIEWER.close, VIEWER.download]) {
    const b = (await screen(dan).getByRole('button', { name, exact: true }).boundingBox())!
    expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(TOUCH_FLOOR)
  }
  const img = screen(dan).locator('img')
  await expect(img).toBeVisible({ timeout: 60_000 })
  expect((await img.boundingBox())!.width).toBeCloseTo(390, 0)
  expect(await screen(dan).getByRole('button', { name: VIEWER.actualSize }).count()).toBe(0) // no zoom
  expect(await dan.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  await expectNoProtocolLeak(dan)

  await dan.goBack()
  await expect(screen(dan)).toHaveCount(0)
  await expect.poll(() => depth(dan)).toBe(before)
  await expect(messages(dan)).toBeVisible()
})

test('2. a long press on the thumbnail opens the action sheet, not the image (T5)', async () => {
  await touch(dan, thumb(dan), HOLD_MS)
  const sheet = dan.getByRole('dialog', { name: TIMELINE.actionsSheet })
  await expect(sheet).toBeVisible()
  await dan.waitForTimeout(500)
  await expect(screen(dan)).toHaveCount(0)
  await dan.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
})

test('3. "Baixar" on the image screen hands over the image; the close takes the stack back', async () => {
  const before = await depth(dan)
  await touch(dan, thumb(dan), TAP_MS)
  const download = screen(dan).getByRole('button', { name: VIEWER.download, exact: true })
  await expect(download).toBeEnabled({ timeout: 60_000 })
  const [saved] = await Promise.all([dan.waitForEvent('download'), download.click()])
  expect(saved.suggestedFilename()).toBe(photo.name)
  expect((await readFile(await saved.path())).equals(photo.bytes)).toBe(true)
  await screen(dan).getByRole('button', { name: VIEWER.close, exact: true }).click()
  await expect(screen(dan)).toHaveCount(0)
  await expect.poll(() => depth(dan)).toBe(before)
})

test('4. the file is downloaded on the tap; the link is a 44 target', async () => {
  test.setTimeout(120_000)
  await attach(eva, doc)
  const link = messages(dan).getByRole('link', { name: TIMELINE.fileLink(doc.name), exact: true })
  await expect(link).toBeVisible({ timeout: 60_000 })
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH_FLOOR)
  await expect(link).not.toHaveAttribute('download')
  const [saved] = await Promise.all([dan.waitForEvent('download'), touch(dan, link, TAP_MS)])
  expect(saved.suggestedFilename()).toBe(doc.name)
  expect((await readFile(await saved.path())).equals(doc.bytes)).toBe(true)
  await expect(link).toHaveAttribute('download', doc.name)
  await expectNoProtocolLeak(dan)
})

test('5. the file card at rest, downloading and failed: one height, the retry a 44 target, the spinner at 10', async () => {
  test.setTimeout(150_000)
  await attach(eva, boardDoc)
  const link = fileLink(dan, boardDoc.name)
  await expect(link).toBeVisible({ timeout: 60_000 })
  await expect(link).toHaveAccessibleDescription(/^PDF · 1,2\sMB$/)
  const card = fileCard(dan, boardDoc.name)
  const rest = await heightOf(card)
  expect(rest).toBeGreaterThanOrEqual(TOUCH_FLOOR)
  const sameHeight = async () => expect(Math.abs((await heightOf(card)) - rest)).toBeLessThanOrEqual(1)
  await capture('arquivo', 'narrow', card, link)
  const retry = card.getByRole('button', { name: TIMELINE.retry, exact: true })
  const media = await holdMedia(dan, MEDIA_DOWNLOAD, 'abort')
  try {
    await link.tap()
    await media.reached()
    await expect(card.getByRole('status')).toHaveText(VIEWER.downloading)
    await expect(link).toHaveCount(0)
    await sameHeight()
    const spinner = card.locator('.message__spinner')
    // Computed, not measured: the box of a turning element changes with the angle.
    for (const [property, value] of [
      ['box-sizing', 'border-box'], ['width', '10px'], ['height', '10px'], ['border-top-width', '2px'],
      ['animation-name', 'message-spin'], ['animation-iteration-count', 'infinite'],
    ] as const) await expect(spinner).toHaveCSS(property, value)
    await capture('baixando', 'narrow', card)
    await dan.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await expect(spinner).toHaveCSS('animation-iteration-count', '1')
      await expect(spinner).toHaveCSS('animation-duration', '0.001s')
    } finally {
      await dan.emulateMedia({ reducedMotion: null })
    }
    media.settle()
    await expect(card.getByRole('alert')).toHaveText(VIEWER.downloadFailed)
    expect(await sizeOf(retry)).toEqual([TOUCH_FLOOR, TOUCH_FLOOR])
    await sameHeight()
    await capture('falhou', 'narrow', card, retry)
    await expectNoProtocolLeak(dan)
  } finally {
    await media.remove()
  }
  const [saved] = await Promise.all([dan.waitForEvent('download'), retry.tap()])
  expect(saved.suggestedFilename()).toBe(boardDoc.name)
  expect((await readFile(await saved.path())).equals(boardDoc.bytes)).toBe(true)
  await expect(link).toHaveAttribute('download', boardDoc.name)
  await sameHeight()
})

test("6. the person's own file while sending and after a failed send: the state under the card, the retry as text", async () => {
  test.setTimeout(120_000)
  const own = row(dan, ownDoc.name)
  const card = fileCard(dan, ownDoc.name)
  // The state line sits below the card, not in it.
  const under = async (text: string) => {
    const line = own.getByText(text, { exact: true })
    await expect(line).toBeVisible({ timeout: 30_000 })
    await expect(card.getByText(text, { exact: true })).toHaveCount(0)
    const [above, below] = [(await card.boundingBox())!, (await line.boundingBox())!]
    expect(below.y).toBeGreaterThanOrEqual(above.y + above.height)
  }
  const media = await holdMedia(dan, MEDIA_UPLOAD, 'abort')
  try {
    await attach(dan, ownDoc)
    await media.reached()
    await expect(fileLink(dan, ownDoc.name)).toHaveAccessibleDescription(/^PDF · 84\skB$/)
    await under(TIMELINE.sending)
    await capture('proprio-enviando', 'narrow', card, fileLink(dan, ownDoc.name))
    media.settle()
    await under(TIMELINE.failed)
    await capture('proprio-falhou', 'narrow', card, fileLink(dan, ownDoc.name))
    await expectNoProtocolLeak(dan)
  } finally {
    await media.remove()
  }
  const again = own.getByRole('button', { name: TIMELINE.retry, exact: true })
  await expect(again).toHaveText(TIMELINE.retry)
  await again.tap()
  await expect(fileLink(eva, ownDoc.name)).toBeVisible({ timeout: 60_000 })
  await expect(own.getByText(TIMELINE.failed, { exact: true })).toHaveCount(0)
})

test('7. a wide window with the coarse pointer: the retry stays a 44 target and the card keeps its height (TF6)', async () => {
  test.setTimeout(120_000)
  await attach(eva, coarseDoc)
  await expect(fileLink(dan, coarseDoc.name)).toBeVisible({ timeout: 60_000 })
  const before = dan.viewportSize()!
  const media = await holdMedia(dan, MEDIA_DOWNLOAD, 'abort')
  try {
    await dan.setViewportSize(FIDELITY_VIEWPORT.wide)
    expect(await dan.evaluate(() => matchMedia('(pointer: coarse) and (width >= 728px)').matches)).toBe(true)
    await expect(fileLink(dan, coarseDoc.name)).toBeVisible()
    const card = fileCard(dan, coarseDoc.name)
    const rest = await heightOf(card)
    await fileLink(dan, coarseDoc.name).tap()
    await media.reached()
    media.settle()
    await expect(card.getByRole('alert')).toHaveText(VIEWER.downloadFailed)
    expect(await sizeOf(card.getByRole('button', { name: TIMELINE.retry, exact: true }))).toEqual([TOUCH_FLOOR, TOUCH_FLOOR])
    expect(Math.abs((await heightOf(card)) - rest)).toBeLessThanOrEqual(1)
    await expectNoSidewaysScroll(dan, card)
  } finally {
    await media.remove()
    await dan.setViewportSize(before)
  }
})

test('8. a device that cannot hover: the file name and the links of a message and of the editor keep their look', async () => {
  test.setTimeout(120_000)
  const name = fileCard(dan, boardDoc.name).getByText(boardDoc.name, { exact: true })
  await hoverOn(dan, fileLink(dan, boardDoc.name), false)
  await expect(name).toHaveCSS('text-decoration-line', 'none')

  const address = `https://vega.example/publicacoes/${ts}`
  await send(eva, `A comparação está em ${address}`)
  const written = messages(dan).getByRole('link', { name: address, exact: true })
  await expect(written).toBeVisible({ timeout: 60_000 })
  await expectLinkHover(dan, written, false)

  const format = dan.getByRole('main').getByRole('button', { name: COMPOSER.formatting, exact: true })
  await format.click()
  await expectLinkHover(dan, await linkInComposer(dan, `rascunho ${ts}`, address), false)
  await mainComposer(dan).fill('')
  await format.click()
  await expectNoProtocolLeak(dan)
})
