import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { HOMESERVER, uploadMedia } from '../test/support/synapse'
import { GIL, HUGO } from './fixtures/users'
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
import { MANAGE, TIMELINE, VIEWER, VOICE } from './support/labels'
import { signIn } from './support/login'
import { attach, holdMedia, MEDIA_DOWNLOAD, MEDIA_UPLOAD, pdf, pdfOf, png, wav } from './support/media'
import { addMember, createChannel, deleteSharedRooms, openManage } from './support/rooms'
import { roomsNamed } from './support/server-facts'
import { channelRow, dmWith, mainComposer, messages, row, send, startDm } from './support/workspace'

// Desktop project (PLANO-MOBILE §0.14, M4; workspace.md §25.2, §23.3 item 12): the image viewer and the file
// downloaded on the click. hugo sends; gil opens. In their DM (encrypted) and in a public channel the ready
// thumbnail opens the viewer on the full image; the click toggles the real size and back; Esc closes with the
// focus back on the thumbnail; "Baixar" hands over the file under the image's name. The file is not fetched
// until the click; the click downloads it byte for byte, and a second click saves without fetching again.
// The file card (docs/PLANO-CARTAO.md §8.17; workspace.md §58.1, §65): its states with the download held or
// aborted by page.route, the focus that stays in the composer, the icon button of the failure, the own file, and
// the frame of the voice player. The PNGs and the sweep go to fidelity-results/card-file.

const GIL_NAME = 'gil'
const HUGO_NAME = 'hugo'
const ts = Date.now()
// Larger than the 1280×800 window, so the fitted image is smaller than the real one.
const big = { name: `print-${ts}.png`, mime: 'image/png', width: 2400, height: 1600, bytes: png(2400, 1600) }
const chImage = { name: `canal-${ts}.png`, mime: 'image/png', bytes: png(120, 90) }
const doc = { name: `nota-${ts}.pdf`, mime: 'application/pdf', bytes: pdf(`hugo para gil ${ts}`) }
const channelName = `vis-${ts}`
const pdfNamed = (name: string, size = 2_000) => ({ name, mime: 'application/pdf', bytes: pdfOf(`${name} ${ts}`, size) })
const heldDoc = pdfNamed(`enquanto-${ts}.pdf`)
const longDoc = pdfNamed(`${`relatorio-${ts}-`.padEnd(116, 'x')}.pdf`)
const fineDoc = pdfNamed(`estreito-${ts}.pdf`)
// The names and sizes of the artboards.
const boardDoc = pdfNamed('prototipo-pagina-de-entrada.pdf', 1_200_000)
const ownDoc = pdfNamed('pedido-1482.pdf', 84_000)

let ctxGil: BrowserContext
let ctxHugo: BrowserContext
let gil: Page
let hugo: Page
let capture: ReturnType<typeof fileCardEvidence>

const fileLink = (page: Page, name: string) => messages(page).getByRole('link', { name: TIMELINE.fileLink(name), exact: true })
// The card itself, by its class, for geometry; the controls inside it go by role and name.
const fileCard = (page: Page, name: string) => row(page, name).locator('.file-card')
const retryOf = (page: Page, name: string) => fileCard(page, name).getByRole('button', { name: TIMELINE.retry, exact: true })

// Clicks the retry with no route in the way: the file is saved under its name, byte for byte.
async function expectRetrySaves(page: Page, file: { name: string; bytes: Buffer }): Promise<void> {
  const [saved] = await Promise.all([page.waitForEvent('download'), retryOf(page, file.name).click()])
  expect(saved.suggestedFilename()).toBe(file.name)
  expect((await readFile(await saved.path())).equals(file.bytes)).toBe(true)
  await expect(fileLink(page, file.name)).toHaveAttribute('download', file.name)
}

const viewer = (page: Page, name: string) => page.getByRole('dialog', { name: VIEWER.dialog(name) })
const thumb = (page: Page, name: string) => messages(page).getByRole('button', { name: VIEWER.open(name), exact: true })

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await deleteSharedRooms(GIL_NAME, HUGO_NAME)
  ctxGil = await browser.newContext()
  ctxHugo = await browser.newContext()
  gil = await ctxGil.newPage()
  hugo = await ctxHugo.newPage()
  capture = fileCardEvidence(gil, 'viewer')
  await signIn(gil, GIL)
  await signIn(hugo, HUGO)
})

test.afterAll(async () => {
  await ctxGil?.close()
  await ctxHugo?.close()
  await deleteSharedRooms(GIL_NAME, HUGO_NAME)
})

test('1. encrypted DM: the thumbnail opens the viewer on the full image; the click toggles the real size and back', async () => {
  test.setTimeout(180_000)
  await startDm(hugo, GIL_NAME)
  await attach(hugo, big)
  await expect(thumb(hugo, big.name)).toBeVisible({ timeout: 60_000 })

  await expect(dmWith(gil, HUGO_NAME)).toBeVisible({ timeout: 60_000 })
  await dmWith(gil, HUGO_NAME).click()
  await expect(thumb(gil, big.name)).toBeVisible({ timeout: 60_000 })
  await thumb(gil, big.name).click()
  const dialog = viewer(gil, big.name)
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(HUGO_NAME, { exact: true })).toBeVisible()
  const toggle = dialog.getByRole('button', { name: VIEWER.actualSize, exact: true })
  await expect(toggle).toBeVisible({ timeout: 60_000 })
  // By its class: the toggle's name changes with the state.
  const image = dialog.locator('.image-viewer__image')
  await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth)).toBe(big.width)

  // Fitted: inside the window with the 24 margin, never past the real size.
  const fit = await image.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { w: r.width, left: r.left, right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom }
  })
  expect(fit.w).toBeLessThan(big.width)
  expect(Math.min(fit.left, fit.right, fit.bottom)).toBeGreaterThanOrEqual(24 - 1)

  await toggle.click()
  const back = dialog.getByRole('button', { name: VIEWER.fit, exact: true })
  await expect(back).toBeVisible()
  expect(await image.evaluate((el) => el.getBoundingClientRect().width)).toBe(big.width)
  // The real size scrolls inside the viewer.
  expect(await dialog.locator('.image-viewer__body').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  await back.click()
  await expect(dialog.getByRole('button', { name: VIEWER.actualSize, exact: true })).toBeVisible()
  await expectNoProtocolLeak(gil)
})

test('2. Esc closes with the focus back on the thumbnail; "Baixar" hands over the image under its name', async () => {
  const dialog = viewer(gil, big.name)
  await gil.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(thumb(gil, big.name)).toBeFocused()

  await thumb(gil, big.name).click()
  const download = dialog.getByRole('button', { name: VIEWER.download, exact: true })
  await expect(download).toBeEnabled({ timeout: 60_000 })
  const [saved] = await Promise.all([gil.waitForEvent('download'), download.click()])
  expect(saved.suggestedFilename()).toBe(big.name)
  expect((await readFile(await saved.path())).equals(big.bytes)).toBe(true)
  await dialog.getByRole('button', { name: VIEWER.close, exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(thumb(gil, big.name)).toBeFocused()
})

test('3. the file is fetched on the click, byte for byte; a second click saves without fetching again', async () => {
  test.setTimeout(120_000)
  const fetches: string[] = []
  gil.on('request', (r) => {
    if (MEDIA_DOWNLOAD.test(r.url())) fetches.push(r.url())
  })
  await attach(hugo, doc)
  const link = messages(gil).getByRole('link', { name: TIMELINE.fileLink(doc.name), exact: true })
  await expect(link).toBeVisible({ timeout: 60_000 })
  // At rest: no download attribute, no waiting line, nothing fetched for it.
  await expect(link).not.toHaveAttribute('download')
  await gil.waitForTimeout(1_000)
  const before = fetches.length

  const [first] = await Promise.all([gil.waitForEvent('download'), link.click()])
  expect(first.suggestedFilename()).toBe(doc.name)
  expect((await readFile(await first.path())).equals(doc.bytes)).toBe(true)
  expect(fetches.length).toBe(before + 1)
  await expect(link).toHaveAttribute('download', doc.name)

  const [second] = await Promise.all([gil.waitForEvent('download'), link.click()])
  expect(second.suggestedFilename()).toBe(doc.name)
  expect((await readFile(await second.path())).equals(doc.bytes)).toBe(true)
  expect(fetches.length).toBe(before + 1)
  await expectNoProtocolLeak(gil)
})

test('4. a held download: "Baixando…" and no link; the focus stays in the composer and the file is saved', async () => {
  test.setTimeout(120_000)
  await attach(hugo, heldDoc)
  const link = fileLink(gil, heldDoc.name)
  await expect(link).toBeVisible({ timeout: 60_000 })
  const composer = mainComposer(gil)
  const text = 'Escrevo enquanto baixa'
  const media = await holdMedia(gil, MEDIA_DOWNLOAD, 'continue')
  try {
    await link.click()
    await media.reached()
    await expect(fileCard(gil, heldDoc.name).getByRole('status')).toHaveText(VIEWER.downloading)
    await expect(link).toHaveCount(0)
    await composer.click()
    await gil.keyboard.type(text)
    const [saved] = await Promise.all([gil.waitForEvent('download'), media.settle()])
    expect(saved.suggestedFilename()).toBe(heldDoc.name)
    expect((await readFile(await saved.path())).equals(heldDoc.bytes)).toBe(true)
    // The ready link is the barrier: the focus was decided when it came back.
    await expect(link).toHaveAttribute('download', heldDoc.name)
    await expect(composer).toBeFocused()
    await expect(composer).toHaveText(text)
  } finally {
    await media.remove()
  }
  await composer.fill('')
  await expectNoProtocolLeak(gil)
})

test('5. an aborted download: the icon button at 28; one height in every state; a long name keeps the card at 320', async () => {
  test.setTimeout(120_000)
  expect(longDoc.name).toHaveLength(120)
  await attach(hugo, longDoc)
  await expect(fileLink(gil, longDoc.name)).toBeVisible({ timeout: 60_000 })
  const card = fileCard(gil, longDoc.name)
  const rest = await heightOf(card)
  const fits = async () => {
    expect((await sizeOf(card))[0]).toBe(320)
    expect(Math.abs((await heightOf(card)) - rest)).toBeLessThanOrEqual(1)
    await expectNoSidewaysScroll(gil, card)
  }
  await fits()
  const media = await holdMedia(gil, MEDIA_DOWNLOAD, 'abort')
  try {
    await fileLink(gil, longDoc.name).click()
    await media.reached()
    await expect(card.getByRole('status')).toHaveText(VIEWER.downloading)
    await fits()
    media.settle()
    await expect(card.getByRole('alert')).toHaveText(VIEWER.downloadFailed)
    await fits()
    expect(await sizeOf(retryOf(gil, longDoc.name))).toEqual([28, 28])
    await expect(retryOf(gil, longDoc.name)).toHaveText('')
    await expectNoProtocolLeak(gil)
  } finally {
    await media.remove()
  }
  await expectRetrySaves(gil, longDoc)
  await fits()
})

test('6. the file of the artboard in its three states, with hover; the links of a message and of the editor under the pointer', async () => {
  test.setTimeout(150_000)
  await attach(hugo, boardDoc)
  const link = fileLink(gil, boardDoc.name)
  await expect(link).toBeVisible({ timeout: 60_000 })
  await expect(link).toHaveAccessibleDescription(/^PDF · 1,2\sMB$/)
  const card = fileCard(gil, boardDoc.name)
  const name = card.getByText(boardDoc.name, { exact: true })
  await gil.mouse.move(0, 0)
  await expect(name).toHaveCSS('text-decoration-line', 'none')
  await hoverOn(gil, link, true)
  await expect(name).toHaveCSS('text-decoration-line', 'underline')
  await gil.mouse.move(0, 0)
  await capture('arquivo', 'wide', card, link)
  const media = await holdMedia(gil, MEDIA_DOWNLOAD, 'abort')
  try {
    await link.click()
    await media.reached()
    await expect(card.getByRole('status')).toHaveText(VIEWER.downloading)
    await capture('baixando', 'wide', card)
    media.settle()
    await expect(card.getByRole('alert')).toHaveText(VIEWER.downloadFailed)
    await capture('falhou', 'wide', card, retryOf(gil, boardDoc.name))
  } finally {
    await media.remove()
  }
  await expectRetrySaves(gil, boardDoc)

  const address = `https://vega.example/publicacoes/${ts}`
  await send(hugo, `A comparação está em ${address}`)
  const written = messages(gil).getByRole('link', { name: address, exact: true })
  await expect(written).toBeVisible({ timeout: 60_000 })
  await expect(written).toHaveCSS('unicode-bidi', 'isolate')
  await expectLinkHover(gil, written, true)
  // The editor's link has the same hover, and no isolation.
  const inEditor = await linkInComposer(gil, `rascunho ${ts}`, address)
  await expect(inEditor).not.toHaveCSS('unicode-bidi', 'isolate')
  await expectLinkHover(gil, inEditor, true)
  await mainComposer(gil).fill('')
  await expectNoProtocolLeak(gil)
})

test('7. the own file on the wide window: the card, with the failed send under it (EX10)', async () => {
  test.setTimeout(120_000)
  const own = row(gil, ownDoc.name)
  const media = await holdMedia(gil, MEDIA_UPLOAD, 'abort')
  try {
    await attach(gil, ownDoc)
    await media.reached()
    await expect(own.getByText(TIMELINE.sending, { exact: true })).toBeVisible()
    media.settle()
    await expect(own.getByText(TIMELINE.failed, { exact: true })).toBeVisible({ timeout: 30_000 })
  } finally {
    await media.remove()
  }
  await expect(fileLink(gil, ownDoc.name)).toHaveAccessibleDescription(/^PDF · 84\skB$/)
  await capture('proprio-falhou', 'wide', fileCard(gil, ownDoc.name), fileLink(gil, ownDoc.name))
  const again = own.getByRole('button', { name: TIMELINE.retry, exact: true })
  await expect(again).toHaveText(TIMELINE.retry)
  await again.click()
  await expect(fileLink(hugo, ownDoc.name)).toBeVisible({ timeout: 60_000 })
  await expect(own.getByText(TIMELINE.failed, { exact: true })).toHaveCount(0)
})

test('8. the narrow window with a fine pointer: the retry is a 44 target and the card keeps its height (TF6)', async () => {
  test.setTimeout(120_000)
  await attach(hugo, fineDoc)
  await expect(fileLink(gil, fineDoc.name)).toBeVisible({ timeout: 60_000 })
  const before = gil.viewportSize()!
  const media = await holdMedia(gil, MEDIA_DOWNLOAD, 'abort')
  try {
    await gil.setViewportSize(FIDELITY_VIEWPORT.narrow)
    await expect(gil.locator('.workspace')).toHaveAttribute('data-stack', 'chat')
    expect(await gil.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false)
    await expect(fileLink(gil, fineDoc.name)).toBeVisible()
    const card = fileCard(gil, fineDoc.name)
    const rest = await heightOf(card)
    await fileLink(gil, fineDoc.name).click()
    await media.reached()
    media.settle()
    await expect(card.getByRole('alert')).toHaveText(VIEWER.downloadFailed)
    expect(await sizeOf(retryOf(gil, fineDoc.name))).toEqual([44, 44])
    expect(Math.abs((await heightOf(card)) - rest)).toBeLessThanOrEqual(1)
    await expectNoSidewaysScroll(gil, card)
  } finally {
    await media.remove()
    await gil.setViewportSize(before)
  }
})

test('9. public channel: the thumbnail opens the viewer by the same rules', async () => {
  test.setTimeout(150_000)
  await createChannel(hugo, { name: channelName, kind: 'public' })
  await openManage(hugo, channelName)
  await addMember(hugo, GIL_NAME)
  await hugo.getByRole('button', { name: MANAGE.close }).click()
  await attach(hugo, chImage)
  await expect(thumb(hugo, chImage.name)).toBeVisible({ timeout: 60_000 })

  await expect(channelRow(gil, channelName)).toBeVisible({ timeout: 60_000 })
  await channelRow(gil, channelName).click()
  await thumb(gil, chImage.name).click()
  const dialog = viewer(gil, chImage.name)
  await expect(dialog.getByRole('button', { name: VIEWER.actualSize, exact: true }).locator('img')).toBeVisible({ timeout: 60_000 })
  // A click outside the image closes.
  await dialog.locator('.image-viewer__body').click({ position: { x: 5, y: 5 } })
  await expect(dialog).toHaveCount(0)
  await expectNoProtocolLeak(gil)
})

test('10. the voice player at rest wears the frame of the objects at both widths (MO2)', async () => {
  test.setTimeout(120_000)
  // A marked voice message through the API, in the channel of test 9 (in the clear), as voice.narrow.spec.ts sends it.
  const token = await hugo.evaluate(
    () => (JSON.parse(localStorage.getItem('tayet.session') ?? '{}') as { accessToken?: string }).accessToken ?? '',
  )
  const [roomId] = await roomsNamed(channelName)
  const bytes = wav(3)
  const url = await uploadMedia(token, bytes, 'audio/wav', 'voz.wav')
  const sent = await fetch(`${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId!)}/send/m.room.message/${randomUUID()}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      msgtype: 'm.audio',
      body: 'voz.wav',
      url,
      info: { mimetype: 'audio/wav', size: bytes.length, duration: 3000 },
      'org.matrix.msc1767.audio': { duration: 3000 },
      'org.matrix.msc3245.voice': {},
    }),
  })
  expect(sent.status).toBe(200)
  const player = messages(gil).getByRole('group', { name: VOICE.group('0:03'), exact: true })
  await expect(player).toBeVisible({ timeout: 60_000 })
  await expect(player.getByRole('button', { name: VOICE.play, exact: true })).toBeVisible()
  await capture('voz', 'wide', player)
  await capture('voz', 'narrow', player)
  await expectNoProtocolLeak(gil)
})
