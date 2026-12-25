import { expect, type Locator, type Page } from '@playwright/test'
import { LIST } from './labels'
import { conversations } from './workspace'

export const options = (page: Page, name: string) =>
  conversations(page).getByRole('button', { name: LIST.options(name), exact: true })
export const menu = (page: Page, name: string) => page.getByRole('menu', { name: LIST.options(name), exact: true })
export const sheet = (page: Page, name: string) => page.getByRole('dialog', { name: LIST.options(name), exact: true })

export async function openRowMenu(page: Page, row: Locator, name: string): Promise<Locator> {
  // Scroll before opening: a scroll of the conversation list dismisses the menu.
  await row.scrollIntoViewIfNeeded()
  await row.hover()
  const trigger = options(page, name)
  await expect(trigger).toBeInViewport({ ratio: 1 })
  await trigger.click()
  const opened = menu(page, name)
  await expect(opened).toBeVisible()
  return opened
}

// Keep the touch down until the sheet opens. Bring the target into view before reading its coordinates.
export async function holdTouch(page: Page, target: Locator, opened: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error('the press target has no touch coordinates')
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    try {
      await expect(opened).toBeVisible()
    } finally {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
  } finally {
    await cdp.detach()
  }
}

export async function longPress(page: Page, row: Locator, name: string): Promise<Locator> {
  const opened = sheet(page, name)
  await holdTouch(page, row, opened)
  return opened
}

export const sectionOptions = (page: Page, name: string): Locator =>
  conversations(page).getByRole('button', { name: LIST.sectionOptions(name), exact: true })
export const sectionMenu = (page: Page, name: string): Locator =>
  page.getByRole('menu', { name: LIST.sectionOptions(name), exact: true })
export const sectionSheet = (page: Page, name: string): Locator =>
  page.getByRole('dialog', { name: LIST.sectionOptions(name), exact: true })

export async function longPressSection(page: Page, label: Locator, name: string): Promise<Locator> {
  const opened = sectionSheet(page, name)
  await holdTouch(page, label, opened)
  return opened
}
