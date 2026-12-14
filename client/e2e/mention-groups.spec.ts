import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { mintOidcSession, type OidcSession } from '../test/support/mint-oidc'
import { joinOrgChannel } from '../test/support/org-membership'
import { ESCROW_URL, MAS_URL, SPA_CLIENT_ID } from '../test/support/stack-env'
import { GILDA, HELIO, NILO } from './fixtures/users'
import { ConsoleLedger, FIRST_LOGIN_404, recognizedSet404 } from './support/console'
import { COMPOSER, MENTION_GROUPS as GROUP, TIMELINE } from './support/labels'
import { signIn } from './support/login'
import { deleteSharedRooms } from './support/rooms'
import { protocolUserId } from './support/server-facts'
import { dmWith, mainComposer, messages, orgChannel, row, startDm } from './support/workspace'

const viewport = { wide: { width: 1180, height: 720 }, narrow: { width: 390, height: 844 } }
type Width = keyof typeof viewport
type State = 'sugestao' | 'escolhido' | 'mensagem' | 'detalhe' | 'desativado'
const sync = { timeout: 60_000 }
const tag = Math.random().toString(36).slice(2, 7)
const handle = `backend-${tag}`
const label = `@${handle}`
const folder = 'fidelity-results/mention-groups'
const description = 'Quem cuida da API.'
// Each page has its own browser context, so each gets its own first-login allowance.
const expectedConsole = [
  ...FIRST_LOGIN_404.map((rule) => ({ ...rule, per: 'page' as const })),
  ...recognizedSet404(1),
]

let contexts: BrowserContext[] = []
let helio: Page
let nilo: Page
let gildaSession: OidcSession | undefined
let groupId: string | undefined
let deactivated = false
let ledger: ConsoleLedger

const pill = (page: Page) => row(page, label).getByRole('button', { name: label, exact: true })
const highlight = (page: Page) => row(page, label).getByText(TIMELINE.mentionsYou, { exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: GROUP.detail(handle) })
const choice = (page: Page) => page.getByRole('listbox', { name: COMPOSER.mention })
  .getByRole('option').filter({ hasText: label })

const parts = {
  composer: '.composer-region > .composer',
  pill: '.group-mention',
  suggestion: '[role="option"]:has(.composer__group-tile)',
  suggestionTile: '.composer__group-tile',
  suggestionHandle: '.composer__group-handle',
  suggestionName: '.composer__group-name',
  suggestionCount: '.composer__group-count',
  warning: '.composer__group-warning',
  detail: '.group-mention__popover, .ui-sheet:has(.group-detail)',
  detailContent: '.group-detail',
  detailHeader: '.group-detail__header',
  detailTile: '.group-detail__tile',
  detailName: '.group-detail__name',
  detailDescription: '.group-detail__description',
  detailDivider: '.group-detail__divider',
  detailCount: '.group-detail > .group-detail__meta',
  detailMember: '.group-detail li',
}
const fields = [
  'display', 'visibility', 'position', 'color', 'background-color', 'font-size', 'font-weight', 'line-height',
  'padding', 'margin', 'margin-bottom', 'gap', 'width', 'height', 'min-height', 'max-height', 'overflow-y', 'border-radius',
  'border-color', 'border-width', 'border-style', 'box-shadow', 'cursor', 'text-decoration-line',
  'flex-direction', 'box-sizing', 'outline-width', 'outline-color', 'outline-offset', 'top', 'bottom', 'left', 'z-index',
]
const sweep: Record<string, {
  viewport: ReturnType<Page['viewportSize']>
  parts: Record<string, Record<string, string>>
  warningLayout?: Awaited<ReturnType<typeof measureWarning>>
}> = {}

async function resize(page: Page, width: Width): Promise<void> {
  await page.setViewportSize(viewport[width])
  await expect(async () => {
    const mode = await mainComposer(page).evaluate((field) => field.closest('.composer')?.classList.contains('composer--narrow'), undefined, { timeout: 1500 })
    expect(mode).toBe(width === 'narrow')
  }).toPass({ timeout: 15_000 })
}

async function measureWarning(warning: Locator) {
  return warning.evaluate((element) => {
    const composer = element.previousElementSibling
    const line = element.firstElementChild
    if (!composer?.matches('.composer') || !line) throw new Error('Expected a warning line below the composer')
    const composerBox = composer.getBoundingClientRect()
    const warningBox = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return {
      composerLeft: composerBox.left,
      warningLeft: warningBox.left,
      textLeft: line.getBoundingClientRect().left,
      gapAbove: warningBox.top - composerBox.bottom,
      expectedTextInset: parseFloat(style.getPropertyValue('--space-4')),
      expectedGapAbove: parseFloat(style.getPropertyValue('--space-8')),
    }
  })
}

async function capture(page: Page, width: Width, state: State, target: Locator): Promise<void> {
  expect(page.viewportSize()).toEqual(viewport[width])
  const html = page.locator('html')
  const original = await html.getAttribute('data-theme')
  try {
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => {
        if (theme === 'light') document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', theme)
      }, theme)
      if (theme === 'light') await expect(page.locator('html[data-theme]')).toHaveCount(0)
      else await expect(html).toHaveAttribute('data-theme', 'dark')
      await expect(target).toBeVisible()
      const name = `${width}-${theme}-${state}`
      const entry: (typeof sweep)[string] = {
        viewport: page.viewportSize(),
        parts: await page.evaluate(({ parts, fields }) => Object.fromEntries(
          Object.entries(parts).flatMap(([part, selector]) => {
            const element = document.querySelector(selector)
            if (!element) return []
            const style = getComputedStyle(element)
            return [[part, Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)]))]]
          }),
        ), { parts, fields }),
      }
      if (state === 'escolhido') {
        const layout = await measureWarning(target)
        const { composerLeft, warningLeft, textLeft, gapAbove, expectedTextInset, expectedGapAbove } = layout
        expect(warningLeft).toBeCloseTo(composerLeft)
        expect(textLeft - composerLeft).toBeCloseTo(expectedTextInset)
        expect(gapAbove).toBeCloseTo(expectedGapAbove)
        const originalBottomMargin = sweep[`${width}-${theme}-sugestao`]?.parts.composer?.['margin-bottom']
        expect(originalBottomMargin).toMatch(/px$/)
        expect(entry.parts.composer?.['margin-bottom']).toBe('0px')
        expect(entry.parts.warning?.['margin-bottom']).toBe(originalBottomMargin)
        entry.warningLayout = layout
      }
      sweep[name] = entry
      await page.screenshot({ path: `${folder}/${name}.png`, scale: 'css', caret: 'hide', animations: 'disabled' })
      await writeFile(`${folder}/computed-styles.json`, JSON.stringify(sweep, null, 2) + '\n')
    }
  } finally {
    await page.evaluate((theme) => {
      if (theme === null) document.documentElement.removeAttribute('data-theme')
      else document.documentElement.setAttribute('data-theme', theme)
    }, original)
  }
}

async function orgWrite(path: string, method: string, body: unknown): Promise<Response> {
  if (!gildaSession) throw new Error('Gilda’s session has not been minted')
  return fetch(`${ESCROW_URL}/v1/org/groups${path}`, {
    method,
    headers: { Authorization: `Bearer ${gildaSession.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function deactivate(): Promise<void> {
  const response = await orgWrite(`/${encodeURIComponent(groupId!)}/active`, 'PUT', { active: false })
  expect(response.status).toBe(200)
  deactivated = true
}

// Gilda has an OIDC grant issued by MAS. Revoke both tokens of that grant (ADR-062).
async function revokeGildaSession(session: OidcSession): Promise<void> {
  const tokens = { refresh_token: session.refreshToken, access_token: session.accessToken }
  const responses = await Promise.all(Object.entries(tokens).map(([hint, token]) =>
    fetch(`${MAS_URL}/oauth2/revoke`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: SPA_CLIENT_ID, token, token_type_hint: hint }),
    }),
  ))
  expect(responses.map((response) => response.status), 'MAS revocation of Gilda’s refresh and access tokens').toEqual([200, 200])
}

test.describe.configure({ mode: 'serial' })
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  await mkdir(folder, { recursive: true })
  await deleteSharedRooms('helio', 'nilo')
  gildaSession = await mintOidcSession('gilda', GILDA.password)
  await joinOrgChannel(gildaSession.accessToken)
  const setupLedger = new ConsoleLedger('mention groups sign-in', expectedConsole)
  contexts = []
  for (const name of ['helio', 'nilo'] as const) {
    const context = await browser.newContext({ viewport: viewport.wide, deviceScaleFactor: 1, locale: 'pt-BR' })
    contexts.push(context)
    const page = await context.newPage()
    if (name === 'helio') helio = page
    else nilo = page
    setupLedger.watch(page, name)
    await signIn(page, name === 'helio' ? HELIO : NILO)
    await expect(orgChannel(page)).toBeVisible(sync)
  }
  await startDm(helio, 'nilo')
  await expect(dmWith(nilo, 'helio')).toBeVisible(sync)
  await dmWith(nilo, 'helio').click()
  const created = await orgWrite('', 'POST', {
    name: `Backend ${tag}`, handle, description,
    members: ['helio', 'nilo', 'gilda'].map(protocolUserId),
  })
  expect(created.status).toBe(200)
  const result = await created.json() as { id: string }
  groupId = result.id
  expect(groupId).toBeTruthy()
  setupLedger.expectClean()
})

test.beforeEach(() => {
  ledger = new ConsoleLedger(test.info().title, expectedConsole)
  ledger.watch(helio, 'helio')
  ledger.watch(nilo, 'nilo')
})
test.afterEach(() => ledger?.expectClean())

test.afterAll(async () => {
  try {
    if (groupId && !deactivated) await deactivate()
  } finally {
    try {
      if (gildaSession) await revokeGildaSession(gildaSession)
    } finally {
      await Promise.all(contexts.map((context) => context.close()))
    }
  }
})

test('1. group suggestion, chip and one person outside the DM', async () => {
  test.setTimeout(150_000)
  const composer = mainComposer(helio)
  const openPicker = async () => {
    await expect(async () => {
      await composer.press('ControlOrMeta+a')
      await composer.press('Backspace')
      await expect(composer).toHaveText('', { timeout: 1500 })
      await composer.pressSequentially('@backend-')
      await expect(choice(helio)).toContainText(GROUP.members(3), { timeout: 3000 })
    }).toPass(sync)
  }
  await openPicker()
  await capture(helio, 'wide', 'sugestao', choice(helio))
  await resize(helio, 'narrow')
  if (!(await choice(helio).isVisible())) await openPicker()
  await capture(helio, 'narrow', 'sugestao', choice(helio))
  await choice(helio).click()
  const chip = composer.locator('.mention')
  const warning = helio.getByRole('status').filter({ hasText: GROUP.outside(1, handle) })
  await expect(chip).toHaveText(label)
  await expect(warning).toBeVisible(sync) // Nilo must already be joined before sending.
  await capture(helio, 'narrow', 'escolhido', warning)
  await resize(helio, 'wide')
  await expect(chip).toHaveText(label)
  await capture(helio, 'wide', 'escolhido', warning)
  await helio.getByRole('main').getByRole('button', { name: COMPOSER.send }).click()
  await expect(composer).toHaveText('')
})

test('2. the recipient is highlighted and both message rows have the pill', async () => {
  test.setTimeout(150_000)
  await expect(pill(nilo)).toHaveAttribute('aria-haspopup', 'dialog', sync)
  await expect(highlight(nilo)).toBeVisible()
  await expect(pill(helio)).toBeVisible(sync)
  await expect(highlight(helio)).toHaveCount(0)
  await capture(nilo, 'wide', 'mensagem', pill(nilo))
  await resize(nilo, 'narrow')
  await capture(nilo, 'narrow', 'mensagem', pill(nilo))
  await resize(nilo, 'wide')
})

test('3. the wide detail opens, Escape restores focus and native Tab leaves', async () => {
  test.setTimeout(100_000)
  await resize(nilo, 'wide')
  await pill(nilo).click()
  await expect(dialog(nilo)).toBeFocused()
  await expect(dialog(nilo).getByText(GROUP.members(3), { exact: true })).toBeVisible()
  for (const member of [/gilda/i, /helio/i, /nilo/i]) {
    await expect(dialog(nilo).getByRole('listitem').filter({ hasText: member })).toHaveCount(1)
  }
  await expect(dialog(nilo).getByText(GROUP.more(1))).toHaveCount(0)
  await capture(nilo, 'wide', 'detalhe', dialog(nilo))
  await nilo.keyboard.press('Escape')
  await expect(dialog(nilo)).toHaveCount(0)
  await expect(pill(nilo)).toBeFocused()
  await pill(nilo).click()
  await expect(dialog(nilo)).toBeFocused()
  await nilo.keyboard.press('Tab')
  await expect(dialog(nilo)).toHaveCount(0)
  await expect(pill(nilo)).not.toBeFocused()
})

test('4. the narrow detail opens as a sheet and the scrim closes it', async () => {
  test.setTimeout(100_000)
  await resize(nilo, 'narrow')
  await pill(nilo).click()
  await expect(dialog(nilo)).toHaveAttribute('aria-modal', 'true')
  await expect(dialog(nilo)).toBeFocused()
  await expect(dialog(nilo).getByText(description)).toBeVisible()
  await capture(nilo, 'narrow', 'detalhe', dialog(nilo))
  await nilo.locator('.ui-sheet__scrim').click({ position: { x: 5, y: 5 } })
  await expect(dialog(nilo)).toHaveCount(0)
  await expect(pill(nilo)).toBeFocused()
  await resize(nilo, 'wide')
})

test('5. deactivation leaves text and preserves the recipient highlight', async () => {
  test.setTimeout(150_000)
  await deactivate()
  const off = (page: Page) => row(page, label).locator('.group-mention--off').filter({ hasText: label })
  for (const page of [helio, nilo]) {
    await expect(off(page)).toBeVisible(sync)
    await expect(pill(page)).toHaveCount(0)
  }
  await expect(highlight(nilo)).toBeVisible()
  await expect(row(nilo, label)).toHaveClass(/message--mentions-me/)
  await capture(helio, 'wide', 'desativado', off(helio))
  await resize(helio, 'narrow')
  await capture(helio, 'narrow', 'desativado', off(helio))
  await resize(helio, 'wide')
  expect(Object.keys(sweep)).toHaveLength(20)
})

test('6. an edit keeps the recipient highlight', async () => {
  test.setTimeout(150_000)
  const sent = row(helio, label)
  await sent.hover()
  await sent.getByRole('button', { name: TIMELINE.edit, exact: true }).click()
  const timeline = messages(helio)
  const editor = timeline.getByRole('textbox', { name: COMPOSER.editor, exact: true })
  const last = editor.locator('p').last()
  await expect(last).toHaveText(label)
  const box = (await last.boundingBox())!
  await last.click({ position: { x: box.width - 2, y: box.height / 2 } })
  const revised = ' revisado'
  await editor.pressSequentially(revised)
  await timeline.getByRole('button', { name: COMPOSER.save, exact: true }).click()
  await expect(editor).toHaveCount(0)

  const received = row(nilo, label)
  await expect(received).toContainText(TIMELINE.edited, sync)
  await expect(received).toContainText(revised, sync)
  await expect(highlight(nilo)).toBeVisible()
  await expect(received).toHaveClass(/message--mentions-me/)
  await expect(sent).toContainText(revised, sync)
  await expect(highlight(helio)).toHaveCount(0)
})

test('7. group and person pills keep chip order on both widths', async () => {
  test.setTimeout(150_000)
  const mixedHandle = `mixed-${tag}`
  const mixedLabel = `@${mixedHandle}`
  const created = await orgWrite('', 'POST', {
    name: `Mixed ${tag}`, handle: mixedHandle, description,
    members: ['helio', 'nilo'].map(protocolUserId),
  })
  expect(created.status).toBe(200)
  const mixed = await created.json() as { id: string }
  try {
    const composer = mainComposer(helio)
    const picker = helio.getByRole('listbox', { name: COMPOSER.mention })
    const groupOption = picker.getByRole('option').filter({ hasText: mixedLabel })
    await expect(async () => {
      await composer.press('ControlOrMeta+a')
      await composer.press('Backspace')
      await composer.pressSequentially(`@${mixedHandle}`)
      await expect(groupOption).toBeVisible({ timeout: 2500 })
    }).toPass(sync)
    await groupOption.click()
    await composer.pressSequentially('@nilo')
    const personOption = picker.getByRole('option').filter({ hasText: /nilo/i })
    await expect(personOption).toBeVisible(sync)
    const personName = (await personOption.locator('.composer__suggest-name').innerText()).trim()
    await personOption.click()
    await expect(composer.locator('.mention')).toHaveText([mixedLabel, `@${personName}`])
    await helio.getByRole('main').getByRole('button', { name: COMPOSER.send }).click()

    for (const width of ['wide', 'narrow'] as const) {
      await resize(nilo, width)
      const received = row(nilo, mixedLabel)
      const mentions = received.locator('.group-mention, .person-mention')
      await expect(mentions).toHaveText([mixedLabel, `@${personName}`], sync)
      await expect(received.getByRole('button', { name: mixedLabel, exact: true })).toBeVisible()
      const person = received.locator('span.person-mention')
      await expect(person).toBeVisible()
      const style = await person.evaluate((element) => {
        const computed = getComputedStyle(element)
        return {
          color: computed.color, weight: computed.fontWeight, background: computed.backgroundColor,
          medium: computed.getPropertyValue('--font-weight-medium').trim(),
          attributes: element.getAttributeNames(),
        }
      })
      // CSSOM can normalize token color syntax. Compare with an applied token in the same scope.
      const accent = await person.evaluate((element) => {
        const reference = document.createElement('span')
        reference.style.color = 'var(--color-accent)'
        element.append(reference)
        const color = getComputedStyle(reference).color
        reference.remove()
        return color
      })
      expect(style.color).toBe(accent)
      expect(style.weight).toBe(style.medium)
      expect(style.background).toBe('rgba(0, 0, 0, 0)')
      expect(style.attributes).toEqual(['class'])
      const html = await received.locator('.rich').innerHTML()
      expect(html).not.toContain(mixed.id)
      expect(html).not.toContain(protocolUserId('nilo'))
      expect(html).not.toContain('data-tayet-mention')
      await nilo.screenshot({ path: `${folder}/${width}-person-and-group.png`, scale: 'css', animations: 'disabled' })
    }
  } finally {
    const stopped = await orgWrite(`/${encodeURIComponent(mixed.id)}/active`, 'PUT', { active: false })
    expect(stopped.status).toBe(200)
  }
})
