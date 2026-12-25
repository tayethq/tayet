import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test'
import { mintOidcSession } from '../test/support/mint-oidc'
import { joinOrgChannel } from '../test/support/org-membership'
import { escapeRegExp } from '../test/support/stack-env'
import { DALVA, ESTER, FABIO } from './fixtures/users'
import { adminNav, openAdminOverview } from './support/admin'
import { expectNoProtocolLeak } from './support/assertions'
import { ConsoleLedger } from './support/console'
import { ADMIN, ADMIN_AGENTS_PAGE, ADMIN_GROUPS as GROUPS, ADMIN_ORG, PEOPLE } from './support/labels'
import { APP, signIn } from './support/login'
import { orgChannel } from './support/workspace'

const tag = Math.random().toString(36).slice(2, 7)
const name = `Plantão ${tag}`
const handle = `plantao-${tag}`
const editRoute = '**/v1/org/groups/*'
const activeRoute = '**/v1/org/groups/*/active'
const sync = { timeout: 60_000 }

let context: BrowserContext | undefined
let page: Page
const button = (parent: Page | Locator, name: string) => parent.getByRole('button', { name, exact: true })
const table = () => page.getByRole('table', { name: GROUPS.nav })
const row = () => table().getByRole('row').filter({ has: page.getByText(`@${handle}`, { exact: true }) })
const more = () => button(row(), GROUPS.actionsFor(handle))
const menu = () => page.getByRole('menu', { name: GROUPS.actionsFor(handle) })
const create = () => button(page.getByRole('main'), GROUPS.create)
const dialog = (title: string) => page.getByRole('dialog', { name: title, exact: true })
const confirm = () => page.getByRole('alertdialog', { name: GROUPS.deactivateTitle(handle) })
const input = (surface: Locator, label: string) => surface.getByRole('textbox', { name: label, exact: true })
const picker = (surface: Locator) => surface.getByRole('combobox', { name: GROUPS.membersLabel })

async function action(item: string): Promise<void> {
  await more().click()
  await menu().getByRole('menuitem', { name: item, exact: true }).click()
}

async function openCreate(): Promise<Locator> {
  await create().click()
  const surface = dialog(GROUPS.create)
  await expect(surface).toBeVisible()
  return surface
}

async function openEdit(): Promise<Locator> {
  await action(GROUPS.edit)
  const surface = dialog(GROUPS.editTitle(handle))
  await expect(surface).toBeVisible()
  return surface
}

async function addMember(surface: Locator, term: string, name: RegExp): Promise<void> {
  const field = picker(surface)
  await expect(field).toHaveAttribute('placeholder', GROUPS.peoplePlaceholder)
  await field.fill(term)
  const list = surface.getByRole('listbox', { name: GROUPS.people })
  const option = list.getByRole('option', { name })
  await expect(option).toBeVisible(sync)
  await option.click()
  await expect(list).toHaveCount(0)
  await expect(field).toHaveValue('')
  await expect(field).toBeFocused()
}

async function withFailedPut(pattern: string, run: () => Promise<void>): Promise<void> {
  await page.route(pattern, (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 500 }) : route.continue())
  try {
    await run()
  } finally {
    await page.unrouteAll({ behavior: 'wait' })
  }
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  const ester = await mintOidcSession('ester', ESTER.password)
  const fabio = await mintOidcSession('fabio', FABIO.password)
  await joinOrgChannel(ester.accessToken)
  await joinOrgChannel(fabio.accessToken)
  context = await browser.newContext({ baseURL: APP, viewport: { width: 1280, height: 900 } })
  page = await context.newPage()
  await signIn(page, DALVA)
  await expect(orgChannel(page)).toBeVisible(sync)
  await openAdminOverview(page)
})

test.afterEach(async () => {
  if (page) await expectNoProtocolLeak(page)
})

test.afterAll(async () => {
  await context?.close()
})

test('1. the navigation and the groups page', async () => {
  test.setTimeout(90_000)
  const nav = adminNav(page)
  await expect(nav.getByRole('button')).toHaveText([ADMIN.overview, PEOPLE.title, ADMIN_AGENTS_PAGE.nav, GROUPS.nav, ADMIN_ORG.page])
  const groups = button(nav, GROUPS.nav)
  await groups.click()
  await expect(groups).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { level: 2, name: GROUPS.nav })).toBeFocused()
  await expect(page.getByText(GROUPS.subtitle, { exact: true })).toBeVisible()
  await expect(create()).toBeVisible()
  await expect(table().or(page.getByText(GROUPS.empty, { exact: true }))).toBeVisible()
})

test('2. create a group with two people', async () => {
  test.setTimeout(180_000)
  const surface = await openCreate()
  await expect(input(surface, GROUPS.name)).toBeFocused()
  await input(surface, GROUPS.name).fill(name)
  await expect(input(surface, GROUPS.handle)).toHaveValue(handle)
  await input(surface, GROUPS.description).fill('Escala da organização')
  await addMember(surface, 'ester', /^ester/i)
  const chosen = surface.getByRole('list', { name: GROUPS.chosen(1) })
  await expect(chosen.getByRole('listitem')).toHaveCount(1)
  await expect(chosen.getByRole('button', { name: new RegExp(`^${GROUPS.removeMember('ester')}`, 'i') })).toBeVisible()
  await addMember(surface, 'fabio', /^fabio/i)
  await expect(surface.getByRole('list', { name: GROUPS.chosen(2) }).getByRole('listitem')).toHaveCount(2)
  await button(surface, GROUPS.create).click()
  await expect(surface).toHaveCount(0)
  await expect(create()).toBeFocused()
  await expect(row().getByRole('cell', { name: GROUPS.members(2), exact: true })).toBeVisible(sync)
})

test('3. handle filtering, conflicts and name length', async () => {
  test.setTimeout(90_000)
  const surface = await openCreate()
  const field = input(surface, GROUPS.handle)
  await field.pressSequentially('@Ab_c')
  await expect(field).toHaveValue('abc')
  await field.press('ControlOrMeta+a')
  await field.press('Backspace')
  await field.pressSequentially(handle)
  await expect(surface.getByRole('alert')).toHaveText(GROUPS.handleTaken)
  await expect(button(surface, GROUPS.create)).toHaveAttribute('aria-disabled', 'true')
  await field.pressSequentially('-x')
  await expect(surface.getByRole('alert')).toHaveCount(0)
  await input(surface, GROUPS.name).fill('a'.repeat(41))
  await expect(surface.getByRole('alert')).toHaveText(GROUPS.nameTooLong)
  await button(surface, GROUPS.cancel).click()
  await expect(surface).toHaveCount(0)
})

test('4. edit the saved group', async () => {
  test.setTimeout(90_000)
  await more().click()
  await expect(menu().getByRole('menuitem')).toHaveText([GROUPS.edit, GROUPS.deactivate])
  await menu().getByRole('menuitem', { name: GROUPS.edit, exact: true }).click()
  const surface = dialog(GROUPS.editTitle(handle))
  await expect(input(surface, GROUPS.name)).toHaveValue(name)
  await expect(input(surface, GROUPS.handle)).toHaveValue(handle)
  const chosen = surface.getByRole('list', { name: GROUPS.chosen(2) })
  await chosen.getByRole('button', { name: new RegExp(`^${GROUPS.removeMember('fabio')}`, 'i') }).click()
  await expect(surface.getByRole('list', { name: GROUPS.chosen(1) })).toBeVisible()
  await input(surface, GROUPS.description).fill('Escala semanal')
  await button(surface, GROUPS.save).click()
  await expect(surface).toHaveCount(0)
  await expect(more()).toBeFocused()
  await expect(row().getByRole('cell', { name: GROUPS.members(1), exact: true })).toBeVisible(sync)
})

test('5. retry a failed save', async () => {
  test.setTimeout(90_000)
  const surface = await openEdit()
  await input(surface, GROUPS.description).fill('Escala atualizada')
  const ledger = new ConsoleLedger('dalva', [{
    url: editRoute, pattern: new RegExp(`^${escapeRegExp(APP)}/escrow/v1/org/groups/[^/?]+$`),
    status: 500, max: 1, per: 'page', why: 'the held edit fails once before the retry',
  }])
  ledger.watch(page, 'dalva')
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const failSave = async (route: Route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    await held
    await route.fulfill({ status: 500 })
  }
  await page.route(editRoute, failSave)
  try {
    const save = button(surface, GROUPS.save)
    await save.click()
    await expect(button(surface, GROUPS.saving)).toBeDisabled()
    await expect(surface).toBeFocused()
    release()
    await expect(surface.getByRole('alert')).toHaveText(GROUPS.saveFailed, sync)
    await expect(save).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(surface).toHaveCount(0)
    await expect(more()).toBeFocused()
  } finally {
    release()
    await page.unroute(editRoute, failSave)
  }
  await openEdit()
  await input(surface, GROUPS.description).fill('Escala atualizada')
  await button(surface, GROUPS.save).click()
  ledger.expectClean()
  await expect(surface).toHaveCount(0)
  await expect(row().getByText('Escala atualizada', { exact: true })).toBeVisible(sync)
})

test('6. retry deactivation and see the inactive row and menu', async () => {
  test.setTimeout(120_000)
  await action(GROUPS.deactivate)
  const surface = confirm()
  await expect(button(surface, GROUPS.cancel)).toBeFocused()
  await withFailedPut(activeRoute, async () => {
    await button(surface, GROUPS.deactivate).click()
    await expect(surface.getByRole('alert')).toHaveText(GROUPS.actionFailed, sync)
    await expect(surface).toBeVisible()
  })
  await button(surface, GROUPS.deactivate).click()
  await expect(surface).toHaveCount(0)
  await expect(more()).toBeFocused()
  await expect(row().getByText(GROUPS.inactive, { exact: true })).toBeVisible(sync)
  await expect(async () => {
    const statuses = await table().evaluate((root, id) => {
      const rows = [...root.querySelectorAll('[role="rowgroup"] [role="row"]')]
      const index = rows.findIndex((entry) => entry.querySelector('.admin-groups__handle')?.textContent === id)
      if (index < 0) throw new Error(`Missing group row for ${id}`)
      return rows.slice(index + 1).map((entry) => entry.querySelector('.admin-groups__off')?.textContent)
    }, `@${handle}`)
    expect(statuses.every((status) => status === GROUPS.inactive)).toBe(true)
  }).toPass(sync)
  await more().click()
  await expect(menu().getByRole('menuitem')).toHaveText([GROUPS.reactivate])
  await page.keyboard.press('Escape')
})

test('7. retry reactivation and clear the failure line', async () => {
  test.setTimeout(120_000)
  const alert = page.getByRole('main').getByRole('alert')
  await withFailedPut(activeRoute, async () => {
    await action(GROUPS.reactivate)
    await expect(alert).toHaveText(GROUPS.actionFailed, sync)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  })
  await action(GROUPS.reactivate)
  await expect(row().getByRole('cell', { name: GROUPS.members(1), exact: true })).toBeVisible(sync)
  await expect(alert).toHaveCount(0)
})

const parts = {
  'grid-header': '.admin-groups__grid.admin-people__header',
  row: '.admin-groups__grid.admin-people__row',
  tile: '.admin-groups__tile',
  name: '.admin-groups__grid .admin-people__name',
  handle: '.admin-groups__handle',
  desc: '.admin-groups__desc',
  members: '.admin-groups__members',
  off: '.admin-groups__off',
  menu: '.admin-people__menu',
  dialog: '.admin-groups__dialog',
  label: '.admin-groups__dialog .ui-field__label',
  input: '.admin-groups__input',
  control: '.admin-groups__control',
  at: '.admin-groups__at',
  hint: '.admin-groups__dialog .ui-field__hint',
  'field-error': '.admin-groups__dialog .ui-field__error',
  chosen: '.admin-groups__chosen',
  'chosen-row': '.admin-groups__chosen li',
  remove: '.admin-groups__remove',
  options: '.admin-groups__dialog .operator-picker__options',
  option: '.admin-groups__dialog .operator-picker__option',
  'save-error': '.admin-groups__error--save',
  commit: '.admin-groups__dialog .org-admin__commit',
  confirm: '.ui-dialog[role="alertdialog"]',
  'confirm-error': '.ui-dialog[role="alertdialog"] .compose-dialog__error',
  'reactivate-error': '.admin-agents__error',
}

const fields = [
  'width', 'height', 'min-width', 'min-height', 'padding', 'margin', 'gap', 'border-radius', 'border-width',
  'border-color', 'background-color', 'box-shadow', 'color', 'opacity', 'font-family', 'font-size', 'font-weight',
  'line-height', 'outline-offset',
]
const rowParts = ['row', 'tile', 'name', 'handle', 'desc', 'members', 'off', 'menu']

test('8. capture the groups page in both themes', async () => {
  test.setTimeout(240_000)
  const folder = 'fidelity-results/org-groups'
  await mkdir(folder, { recursive: true })
  const sweep: Record<string, unknown> = {}
  const html = page.locator('html')
  const original = await html.getAttribute('data-theme')

  async function capture(state: string): Promise<void> {
    await row().scrollIntoViewIfNeeded(sync)
    try {
      for (const theme of ['light', 'dark']) {
        await html.evaluate((element, dark) => {
          if (dark) element.setAttribute('data-theme', 'dark')
          else element.removeAttribute('data-theme')
        }, theme === 'dark')
        const file = `${state}-${theme}`
        await page.screenshot({ path: `${folder}/${file}.png`, scale: 'css', caret: 'hide', animations: 'disabled' })
        sweep[file] = {
          viewport: page.viewportSize(),
          parts: await row().evaluate((entry, { parts, fields, rowParts }) => {
            const out: Record<string, Record<string, string>> = {}
            for (const [part, selector] of Object.entries(parts)) {
              const element = rowParts.includes(part)
                ? entry.matches(selector) ? entry : entry.querySelector(selector)
                : document.querySelector(selector)
              if (!element) continue
              const style = getComputedStyle(element)
              out[part] = Object.fromEntries(fields.map((field) => [field, style.getPropertyValue(field)]))
            }
            return out
          }, { parts, fields, rowParts }),
        }
      }
    } finally {
      await html.evaluate((element, theme) => {
        if (theme === null) element.removeAttribute('data-theme')
        else element.setAttribute('data-theme', theme)
      }, original)
    }
  }

  await capture('page')
  await more().click()
  await expect(menu()).toBeVisible()
  await capture('menu-active')
  await page.keyboard.press('Escape')

  const creating = await openCreate()
  await input(creating, GROUPS.name).fill(name)
  await addMember(creating, 'ester', /^ester/i)
  await capture('dialog-create')
  await picker(creating).fill('a')
  await expect(creating.getByRole('listbox', { name: GROUPS.people }).getByRole('option').first()).toBeVisible(sync)
  await capture('dialog-picker')
  await picker(creating).press('Escape')
  await input(creating, GROUPS.handle).fill(handle)
  await expect(creating.getByRole('alert')).toHaveText(GROUPS.handleTaken)
  await capture('dialog-handle-taken')
  await button(creating, GROUPS.cancel).click()

  const editing = await openEdit()
  await capture('dialog-edit')
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(editRoute, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    await held
    await route.fulfill({ status: 500 })
  })
  try {
    await button(editing, GROUPS.save).click()
    await expect(editing).toHaveAttribute('aria-busy', 'true')
    await expect(button(editing, GROUPS.saving)).toHaveAttribute('aria-busy', 'true')
    await capture('dialog-saving')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
  await expect(editing.getByRole('alert')).toHaveText(GROUPS.saveFailed, sync)
  await capture('dialog-failed')
  await button(editing, GROUPS.cancel).click()

  await action(GROUPS.deactivate)
  const surface = confirm()
  await expect(surface).toBeVisible()
  await capture('confirm')
  await withFailedPut(activeRoute, async () => {
    await button(surface, GROUPS.deactivate).click()
    await expect(surface.getByRole('alert')).toHaveText(GROUPS.actionFailed, sync)
    await capture('confirm-failed')
  })
  await button(surface, GROUPS.deactivate).click()
  await expect(surface).toHaveCount(0)
  await expect(row().getByText(GROUPS.inactive, { exact: true })).toBeVisible(sync)
  await withFailedPut(activeRoute, async () => {
    await action(GROUPS.reactivate)
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(GROUPS.actionFailed, sync)
    await capture('reactivate-failed')
  })
  await more().click()
  await expect(menu().getByRole('menuitem')).toHaveText([GROUPS.reactivate])
  await capture('menu-inactive')
  await page.keyboard.press('Escape')

  await writeFile(`${folder}/sweep.json`, JSON.stringify(sweep, null, 2))
})
