import { test, expect, type Locator, type Page } from '@playwright/test'
import { mintOidcSession } from '../test/support/mint-oidc'
import { ESCROW_URL, escapeRegExp } from '../test/support/stack-env'
import { CORA, LENA, LEO } from './fixtures/users'
import { ACCOUNT_PHONE, ADMIN, ADMIN_GROUPS, ADMIN_ORG, APP } from './support/labels'
import { adminNav, openAdminOverview } from './support/admin'
import { expectNoProtocolLeak } from './support/assertions'
import { png } from './support/media'
import { signIn } from './support/login'
import { conversations, title } from './support/workspace'

// The organization's mark, subslice 4a-2a (PLANO-ADMIN §8; ADR-118 Proposto dec. 7, E4; workspace.md §38; K2). An
// admin saves the profile through the `org` API (the page is 4a-2b); leo, a member with the session open, sees the
// mark on top of the sidebar and the tab title change without a reload, in the wide and then in the narrow window
// (the same session, resized below the 728px break), and still sees the logo after he reloads the app (the profile
// state #all hands to the first sync, read again when the org client is born); lena, a guest, sees nothing change
// live and reads the new mark after a reload (the public read when the app opens).
//
// The profile is global state of the stack and a saved one cannot be taken back (the `org` takes no null name): the
// spec leaves its last save behind, as the `org` gate does. Every other spec reads the sidebar's h1 by place and the
// tab title against that h1 (support/workspace.ts), so the name left behind changes none of them.

const tag = Math.random().toString(36).slice(2, 7)
const NAME = `Vega ${tag}`
const LOGO_NAME = `Estúdio Vega ${tag}`
// 40 code points, the most the `org` takes: the name cuts with an ellipsis in both widths (prop `logoNomeLongo`).
const LONG_NAME = `Estúdio Vega Arquitetura e Interiores ${tag}`.slice(0, 40)

const org = (method: string, path: string, token: string, body?: BodyInit, type = 'application/json'): Promise<Response> =>
  fetch(`${ESCROW_URL}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': type } : {}) }, body })

async function save(admin: string, name: string, logo: string | null): Promise<void> {
  const res = await org('PUT', '/v1/org/profile', admin, JSON.stringify({ name, logo }))
  expect(res.status).toBe(200)
}

// The mark a page opens with now: the public read of the profile (the one a guest's app makes when it opens), or the
// app's name when the stack has no profile. Read from the server, not from a page whose own read may not have
// answered yet.
async function publicName(): Promise<string> {
  let name: string | null = null
  await expect
    .poll(async () => {
      const res = await fetch(`${ESCROW_URL}/v1/org/profile`)
      if (res.status !== 200) return res.status
      name = ((await res.json()) as { name: string | null }).name
      return 200
    })
    .toBe(200)
  return name ?? APP.title
}

// Below the break the shell is a stack (workspace.md §23.1): a page left on a conversation goes back to the list,
// where the mark is. The decision waits for the narrow shell itself: `data-stack` on `.workspace` exists only below
// the break (useNarrowWindow follows the matchMedia `change`, after setViewportSize returns) and names the screen in
// front. Deciding on the list's visibility before that read the wide layout and left a conversation selected at the
// wide boot to cover the list once the stack applied (#7, run 47347184811 attempt 4).
const STACK_SCREENS = /^(list|search|awaiting|chat|thread)$/
const stackDepth = (page: Page) => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0)

async function narrowToList(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 })
  const shell = page.locator('.workspace')
  await expect(shell).toHaveAttribute('data-stack', STACK_SCREENS, { timeout: 60_000 })
  // Back one screen at a time (thread → conversation → list; the search and "Aguardando você" → list).
  for (let i = 0; i < 3; i++) {
    const front = await shell.getAttribute('data-stack')
    if (front === 'list') break
    await page.getByRole('button', { name: ACCOUNT_PHONE.back, exact: true }).first().click()
    await expect(shell).not.toHaveAttribute('data-stack', front ?? '')
  }
  // One read of the final state (ARQUITETO.md, "Leitura única depois de troca de largura"): the list in front, the
  // stack at its root and the list on screen.
  await expect(async () => {
    expect(await shell.getAttribute('data-stack')).toBe('list')
    expect(await stackDepth(page)).toBe(0)
    expect(await conversations(page).isVisible()).toBe(true)
  }).toPass({ timeout: 30_000 })
}

const tile = (page: Page): Locator => page.locator('.sidebar__brand-tile:visible')

async function expectMark(page: Page, name: string, logo: boolean): Promise<void> {
  await expect(title(page)).toHaveText(name, { timeout: 60_000 })
  if (logo) {
    const img = tile(page).locator('img')
    await expect(img).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
  } else {
    await expect(tile(page).locator('img')).toHaveCount(0)
    await expect(tile(page)).toHaveText([...name][0]!.toLocaleUpperCase('pt-BR'))
  }
  await expect(page).toHaveTitle(new RegExp(`^(\\(\\d+\\) )?${escapeRegExp(name)}$`))
}

test('org brand: a member sees the mark change live in both widths; a guest after a reload', async ({ browser }) => {
  test.setTimeout(300_000)
  const admin = (await mintOidcSession('lara', 'larapass123')).accessToken
  const ctxL = await browser.newContext()
  const ctxN = await browser.newContext()
  try {
    const pageL = await ctxL.newPage()
    const pageN = await ctxN.newPage()

    await test.step('1. leo (member) and lena (guest) sign in: the mark the stack has now', async () => {
      await signIn(pageL, LEO)
      await signIn(pageN, LENA)
    })

    await test.step('2. a name, no logo: leo gets the monogram and the title live; lena only after a reload', async () => {
      const before = await publicName()
      await expect(title(pageN)).toHaveText(before, { timeout: 60_000 })
      await save(admin, NAME, null)
      await expectMark(pageL, NAME, false)
      // No live delivery to a guest (E4): her mark is still the one she opened with.
      await pageN.waitForTimeout(3_000)
      await expect(title(pageN)).toHaveText(before)
      await pageN.reload()
      await expectMark(pageN, NAME, false)
    })

    await test.step('3. a logo: leo gets the image on the neutral tile live and keeps it after a reload; lena after a reload', async () => {
      const upload = await org('POST', '/v1/org/logo', admin, new Uint8Array(png(64, 40)), 'image/png')
      expect(upload.status).toBe(200)
      const { logo } = (await upload.json()) as { logo: string }
      await save(admin, LOGO_NAME, logo)
      await expectMark(pageL, LOGO_NAME, true)
      await pageL.reload()
      await expectMark(pageL, LOGO_NAME, true)
      await pageN.reload()
      await expectMark(pageN, LOGO_NAME, true)
    })

    await test.step('4. the narrow window: the same session below the break gets the next change live, the long name cut', async () => {
      await narrowToList(pageL)
      await expectMark(pageL, LOGO_NAME, true)
      await save(admin, LONG_NAME, null)
      await expectMark(pageL, LONG_NAME, false)
      // At 390 the 40 code points still fit; at 320, the narrowest width the track checks, the name is cut.
      await pageL.setViewportSize({ width: 320, height: 844 })
      const cut = await title(pageL).evaluate((el) => ({ ws: getComputedStyle(el).whiteSpace, to: getComputedStyle(el).textOverflow, over: el.scrollWidth > el.clientWidth }))
      expect(cut).toEqual({ ws: 'nowrap', to: 'ellipsis', over: true })
      await pageN.reload()
      await narrowToList(pageN)
      await expectMark(pageN, LONG_NAME, false)
    })

    await test.step('5. no protocol identifier, no service path in either page', async () => {
      await expectNoProtocolLeak(pageL, pageN)
    })
  } finally {
    await ctxL.close()
    await ctxN.close()
  }
})

// Subslice 4a-2b (PLANO-ADMIN §8.27; organization-admin.md §2.1 and §2.4): cora, an admin, edits "Informações básicas"
// through the page — the errors (empty name, format, size), the preview, the save — while leo, a member with the
// session open, sees the mark change live; then "Remover logo" brings the monogram back. The Admin's top shows the
// organization's mark (T1), and its foot the "Tayet" signature, one file per theme (N4, S1). Same file as the test
// above (F3): both write the organization's single profile, and the tests of one file run in order.

const PAGE_NAME = `Vereda ${tag}`
const form = (page: Page): Locator => page.getByRole('form', { name: ADMIN_ORG.page })
const saveButton = (page: Page): Locator => form(page).getByRole('button', { name: ADMIN_ORG.save, exact: true })
const discard = (page: Page): Locator => form(page).getByRole('button', { name: ADMIN_ORG.discard })
const fileInput = (page: Page): Locator => form(page).locator('input[type="file"]')
const signature = (page: Page): Locator => adminNav(page).getByRole('img', { name: ADMIN_ORG.signature })

async function openBasicInfo(page: Page): Promise<void> {
  await openAdminOverview(page)
  await adminNav(page).getByRole('button', { name: ADMIN_ORG.page }).click()
  await expect(adminNav(page).getByRole('button', { name: ADMIN_ORG.page })).toHaveAttribute('aria-current', 'page')
  await expect(form(page)).toBeVisible()
}

test('org brand: an admin saves Informações básicas through the page; a member sees it live', async ({ browser }) => {
  test.setTimeout(300_000)
  const ctxA = await browser.newContext()
  const ctxM = await browser.newContext()
  try {
    const pageA = await ctxA.newPage()
    const pageM = await ctxM.newPage()

    await test.step('1. cora (admin) and leo (member) sign in', async () => {
      await signIn(pageA, CORA)
      await signIn(pageM, LEO)
    })

    await test.step('2. the Admin: the organization\'s mark on top (T1), the navigation in order, the signature at the foot', async () => {
      const current = (await title(pageA).textContent())!.trim()
      await openAdminOverview(pageA)
      const nav = adminNav(pageA)
      await expect(nav.locator('.org-admin__brand-name')).toHaveText(current)
      await expect(nav.getByRole('button')).toHaveText([ADMIN.overview, 'Pessoas', 'Agentes', ADMIN_GROUPS.nav, ADMIN_ORG.page])
      await expect(signature(pageA)).toHaveCount(1)
      await expect(signature(pageA)).toHaveAttribute('src', '/brand/tayet-mark-light.svg')
      await expect.poll(() => signature(pageA).evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
      await nav.getByRole('button', { name: ADMIN_ORG.page }).click()
      await expect(form(pageA)).toBeVisible()
      await expect(saveButton(pageA)).toBeDisabled()
    })

    await test.step('3. the errors: empty name, a GIF, a file past 1 MB; with an error only "Descartar" counts', async () => {
      const name = form(pageA).getByLabel(ADMIN_ORG.name)
      await name.fill('')
      await expect(form(pageA).getByRole('alert')).toHaveText(ADMIN_ORG.nameEmpty)
      await expect(name).toHaveAttribute('aria-invalid', 'true')
      await expect(saveButton(pageA)).toBeDisabled()
      await discard(pageA).click()

      await fileInput(pageA).setInputFiles({ name: 'logo.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1') })
      await saveButton(pageA).click()
      await expect(form(pageA).getByRole('alert')).toHaveText(ADMIN_ORG.format)
      await expect(saveButton(pageA)).toBeDisabled()
      await expect(discard(pageA)).toBeEnabled()
      await discard(pageA).click()

      await fileInput(pageA).setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(1024 * 1024 + 1) })
      await saveButton(pageA).click()
      await expect(form(pageA).getByRole('alert')).toHaveText(ADMIN_ORG.tooLarge)
      await expect(saveButton(pageA)).toBeDisabled()
      await discard(pageA).click()
      await expect(form(pageA).getByRole('alert')).toHaveCount(0)
    })

    await test.step('4. a new name and a PNG: the preview in both appearances, "Salvo.", and leo gets it live', async () => {
      await form(pageA).getByLabel(ADMIN_ORG.name).fill(PAGE_NAME)
      await fileInput(pageA).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png(64, 40) })
      for (const label of [ADMIN_ORG.previewLight, ADMIN_ORG.previewDark]) {
        const card = pageA.getByRole('img', { name: label })
        await expect(card).toContainText(PAGE_NAME)
        await expect(card.locator('img')).toHaveAttribute('src', /^blob:/)
      }
      await saveButton(pageA).click()
      await expect(form(pageA).getByRole('status')).toHaveText(ADMIN_ORG.saved, { timeout: 30_000 })
      await expectMark(pageM, PAGE_NAME, true)
      await expect(adminNav(pageA).locator('.org-admin__brand-name')).toHaveText(PAGE_NAME)
      await expect(adminNav(pageA).locator('.org-admin__brand img')).toHaveAttribute('src', /^blob:/)
    })

    await test.step('5. "Remover logo" and save: the monogram, for cora and live for leo', async () => {
      await form(pageA).getByRole('button', { name: ADMIN_ORG.remove }).click()
      await expect(form(pageA).getByRole('status')).toHaveCount(0)
      await expect(form(pageA).getByRole('button', { name: ADMIN_ORG.upload })).toBeVisible()
      await saveButton(pageA).click()
      await expect(form(pageA).getByRole('status')).toHaveText(ADMIN_ORG.saved, { timeout: 30_000 })
      await expectMark(pageM, PAGE_NAME, false)
      await expect(adminNav(pageA).locator('.org-admin__brand .sidebar__brand-tile')).toHaveText('V')
    })

    await test.step('6. the dark theme: the signature is the other file, still one image', async () => {
      await pageA.evaluate(() => localStorage.setItem('tayet.theme', 'dark'))
      await pageA.reload()
      await expect(pageA.locator('html')).toHaveAttribute('data-theme', 'dark')
      await openBasicInfo(pageA)
      await expect(signature(pageA)).toHaveCount(1)
      await expect(signature(pageA)).toHaveAttribute('src', '/brand/tayet-mark-dark.svg')
      await expect.poll(() => signature(pageA).evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
      await pageA.evaluate(() => localStorage.setItem('tayet.theme', 'light'))
    })

    await test.step('7. no protocol identifier, no service path in either page', async () => {
      await expectNoProtocolLeak(pageA, pageM)
    })
  } finally {
    await ctxA.close()
    await ctxM.close()
  }
})
