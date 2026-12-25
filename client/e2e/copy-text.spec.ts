import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { PAT, ROS } from './fixtures/users'
import { signIn } from './support/login'
import { dmWith, mainComposer, messages, row, send, startDm } from './support/workspace'
import { expectNoProtocolLeak } from './support/assertions'
import { deleteSharedRooms } from './support/rooms'
import { COMPOSER, LINK_DIALOG, TIMELINE } from './support/labels'

// Desktop project (PLANO-MOBILE §0.12.2 R9, M3a): "Copiar texto" on the wide action bar
// (workspace.md §25.1). ros writes pat a formatted message from the toolbar; pat copies it from the bar
// and the clipboard holds its Markdown, with the mention as "@nome" and no protocol id; "Copiado" stands
// in for the button and goes back. Then the wide timeline without the narrow anchoring: a short
// conversation still starts at the top (T7 is narrow only). pat's context grants the clipboard.

const PAT_NAME = 'pat'
const ROS_NAME = 'ros'
const ts = Date.now()
const bold = `forte${ts}`
const italic = `leve${ts}`
const plain = `curta ${ts}`

let ctxPat: BrowserContext
let ctxRos: BrowserContext
let pat: Page
let ros: Page

async function toolbar(page: Page, name: string): Promise<void> {
  await page.getByRole('main').getByRole('toolbar', { name: COMPOSER.formatting }).getByRole('button', { name, exact: true }).click()
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  await deleteSharedRooms(PAT_NAME, ROS_NAME)
  ctxPat = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
  ctxRos = await browser.newContext()
  pat = await ctxPat.newPage()
  ros = await ctxRos.newPage()
  await signIn(pat, PAT)
  await signIn(ros, ROS)
})

test.afterAll(async () => {
  await ctxPat?.close()
  await ctxRos?.close()
})

test('1. a short conversation on the wide window starts at the top (no narrow anchoring)', async () => {
  await startDm(ros, PAT_NAME)
  await send(ros, plain)
  await expect(dmWith(pat, ROS_NAME)).toBeVisible({ timeout: 60_000 })
  await dmWith(pat, ROS_NAME).click()
  const timeline = messages(pat)
  await expect(timeline).toContainText(plain)
  // The first row hugs the top padding; the free space stays under the last one.
  const gap = await timeline.evaluate((el) => {
    const first = el.querySelector(':scope > :not(.timeline__jump, .timeline__older)') as HTMLElement
    const top = parseFloat(getComputedStyle(el).paddingTop)
    return { offset: first.getBoundingClientRect().top - el.getBoundingClientRect().top - top, margin: getComputedStyle(first).marginTop, scrolls: el.scrollHeight > el.clientHeight }
  })
  expect(gap.scrolls).toBe(false)
  expect(gap.margin).toBe('0px')
  expect(Math.abs(gap.offset)).toBeLessThanOrEqual(1)
})

test('2. copy a formatted message from the bar: Markdown on the clipboard, "Copiado" and back', async () => {
  const composer = mainComposer(ros)
  await composer.click()
  await composer.pressSequentially('oi ')
  await toolbar(ros, COMPOSER.bold)
  await composer.pressSequentially(bold)
  await toolbar(ros, COMPOSER.bold)
  await composer.pressSequentially(' e ')
  await toolbar(ros, COMPOSER.italic)
  await composer.pressSequentially(italic)
  await toolbar(ros, COMPOSER.italic)
  await ros.getByRole('main').getByRole('button', { name: COMPOSER.send }).click()

  const r = row(pat, bold)
  await expect(r.locator('strong')).toHaveText(bold, { timeout: 60_000 })
  await r.hover()
  const button = r.getByRole('button', { name: TIMELINE.copyText, exact: true })
  await expect(button).toBeVisible()
  await button.click()
  await expect(r.getByRole('status')).toHaveText(TIMELINE.copied)
  await expect(button).toHaveCount(0)
  const clip = await pat.evaluate(() => navigator.clipboard.readText())
  expect(clip).toBe(`oi **${bold}** e *${italic}*`)
  expect(clip).not.toMatch(/[@!$#][^\s:]+:[^\s]+/)
  // Back after about 1.5 s.
  await expect(r.getByRole('status')).toHaveCount(0, { timeout: 5_000 })
  await r.hover()
  await expect(r.getByRole('button', { name: TIMELINE.copyText, exact: true })).toBeVisible()
  await expectNoProtocolLeak(pat)
})

test('3. message addresses are styled links on receipt and copy keeps the original text', async () => {
  test.setTimeout(180_000)
  const address = 'https://example.com'
  const longAddress = `https://example.org/${'documentacao'.repeat(9)}`
  const plainText = `Veja ${address}.`
  const heading = `Guia ${ts}`
  const composer = mainComposer(ros)
  const sendButton = ros.getByRole('main').getByRole('button', { name: COMPOSER.send, exact: true })
  const exactLink = (scope: Locator, name: string) => scope.getByRole('link', { name, exact: true })
  async function checkStyle(link: Locator) {
    await expect(link).toHaveCSS('text-decoration-line', 'underline')
    await expect(link).toHaveCSS('text-underline-offset', '2px')
    await expect(link).toHaveCSS('overflow-wrap', 'anywhere')
  }
  async function checkEditor(editor: Locator) {
    const link = exactLink(editor, longAddress)
    await expect(link).toHaveAttribute('href', longAddress)
    await checkStyle(link)
    await expect(editor.locator('strong')).toHaveCSS('font-weight', '500')
  }

  await composer.click()
  await composer.pressSequentially(plainText)
  await expect(composer.getByRole('link')).toHaveCount(0)
  await sendButton.click()

  await composer.click()
  await toolbar(ros, COMPOSER.bold)
  await composer.pressSequentially(heading)
  await toolbar(ros, COMPOSER.bold)
  await composer.pressSequentially(' ')
  await toolbar(ros, COMPOSER.link)
  const dialog = ros.getByRole('dialog', { name: LINK_DIALOG.dialog })
  await dialog.getByLabel(LINK_DIALOG.text, { exact: true }).fill(longAddress)
  await dialog.getByLabel(LINK_DIALOG.url, { exact: true }).fill(longAddress)
  await dialog.getByRole('button', { name: LINK_DIALOG.insert, exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await checkEditor(composer)
  await sendButton.click()

  const plainRow = row(pat, plainText)
  const richRow = row(pat, heading)
  const plainLink = exactLink(plainRow, address)
  const richLink = exactLink(richRow, longAddress)
  const strong = richRow.locator('strong')
  for (const [link, href] of [[plainLink, address], [richLink, longAddress]] as const) {
    await expect(link).toHaveAttribute('href', href, { timeout: 60_000 })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow')
    await checkStyle(link)
  }
  await expect(strong).toHaveText(heading)
  await expect(strong).toHaveCSS('font-weight', '500')
  await plainRow.hover()
  await plainRow.getByRole('button', { name: TIMELINE.copyText, exact: true }).click()
  await expect(plainRow.getByRole('status')).toHaveText(TIMELINE.copied)
  expect(await pat.evaluate(() => navigator.clipboard.readText())).toBe(plainText)

  const own = row(ros, heading)
  await expect(own).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
  await own.hover()
  await own.getByRole('button', { name: TIMELINE.edit, exact: true }).click()
  await checkEditor(messages(ros).getByRole('textbox', { name: COMPOSER.editor, exact: true }))
  await own.getByRole('button', { name: 'Cancelar', exact: true }).click()

  const originalRos = ros.viewportSize()!
  const originalPat = pat.viewportSize()!
  const originalTheme = await pat.locator('html').getAttribute('data-theme')
  const folder = 'fidelity-results/message-links'
  const sweep: Record<string, unknown> = {}
  const narrow = { width: 390, height: 844 }
  await mkdir(folder, { recursive: true })
  try {
    await ros.setViewportSize(narrow)
    await expect(ros.locator('.workspace')).toHaveAttribute('data-stack', 'chat')
    await own.hover()
    await own.getByRole('button', { name: TIMELINE.moreActions, exact: true }).click()
    await ros.getByRole('dialog', { name: TIMELINE.actionsSheet }).getByRole('button', { name: TIMELINE.edit, exact: true }).click()
    await expect(ros.getByRole('status').filter({ hasText: COMPOSER.editing })).toBeVisible()
    await checkEditor(composer)
    await ros.getByRole('button', { name: COMPOSER.cancelEdit, exact: true }).click()

    for (const [state, viewport] of [['wide-1280', { width: 1280, height: 720 }], ['narrow-390', narrow]] as const) {
      await pat.setViewportSize(viewport)
      await pat.mouse.move(0, 0)
      await expect(async () => {
        if (state === 'narrow-390') await expect(pat.locator('.workspace')).toHaveAttribute('data-stack', 'chat', { timeout: 2_000 })
        await expect(plainRow).toBeInViewport({ ratio: 1, timeout: 2_000 })
        await expect(richRow).toBeInViewport({ ratio: 1, timeout: 2_000 })
      }).toPass({ timeout: 30_000 })

      // The short body still fits its text. The uninterrupted path wraps within the narrow timeline.
      const shortWidth = await plainRow.locator('.message__body').evaluate((body) => {
        const range = document.createRange()
        range.selectNodeContents(body)
        return Math.abs(body.getBoundingClientRect().width - range.getBoundingClientRect().width)
      })
      expect(shortWidth).toBeLessThanOrEqual(1)
      if (state === 'narrow-390') {
        const rects = await richLink.evaluate((element) => [...element.getClientRects()].map((rect) => rect.toJSON()))
        const bounds = (await messages(pat).boundingBox())!
        expect(rects.length).toBeGreaterThan(1)
        for (const rect of rects) expect(rect.right).toBeLessThanOrEqual(bounds.x + bounds.width)
      }

      for (const theme of ['light', 'dark']) {
        await pat.evaluate((dark) => {
          if (dark) document.documentElement.setAttribute('data-theme', 'dark')
          else document.documentElement.removeAttribute('data-theme')
        }, theme === 'dark')
        const shot = `${state}-${theme}`
        const parts = await Promise.all([plainLink, richLink, strong].map((part) => part.evaluate((el) => {
          const style = getComputedStyle(el)
          return {
            color: style.color,
            decoration: style.textDecorationLine,
            offset: style.textUnderlineOffset,
            weight: style.fontWeight,
            bounds: el.getBoundingClientRect().toJSON(),
          }
        })))
        sweep[shot] = { viewport, plainLink: parts[0], richLink: parts[1], strong: parts[2] }
        await pat.screenshot({ path: `${folder}/${shot}.png`, scale: 'css', caret: 'hide', animations: 'disabled' })
      }
    }
    await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
  } finally {
    await pat.evaluate((theme) => {
      if (theme === null) document.documentElement.removeAttribute('data-theme')
      else document.documentElement.setAttribute('data-theme', theme)
    }, originalTheme)
    await pat.setViewportSize(originalPat)
    await ros.setViewportSize(originalRos)
  }
  await expectNoProtocolLeak(pat)
})
