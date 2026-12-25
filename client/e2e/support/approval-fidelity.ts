import { mkdir, writeFile } from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'

export async function captureChangedApproval(page: Page, card: Locator, width: 'wide' | 'narrow'): Promise<void> {
  const folder = 'fidelity-results/approval-changed'
  await mkdir(folder, { recursive: true })
  await expect(page.locator('[data-agent-credential]')).toHaveCount(0)
  const html = page.locator('html')
  const original = await html.getAttribute('data-theme')
  const viewport = page.viewportSize()
  try {
    if (width === 'wide') await page.setViewportSize({ width: 1180, height: 1060 })
    await card.scrollIntoViewIfNeeded()
    for (const theme of ['light', 'dark']) {
      await html.evaluate((el, value) => {
        if (value === 'light') el.removeAttribute('data-theme')
        else el.setAttribute('data-theme', value)
      }, theme)
      const styles = await card.evaluate((el) => {
        const read = (selector: string) => {
          const { fontSize, color, lineHeight } = getComputedStyle(el.querySelector(selector)!)
          return { fontSize, color, lineHeight }
        }
        return { who: read('.approval__who'), changed: read('.approval__changed') }
      })
      expect(styles.changed).toEqual(styles.who)
      const path = `${folder}/${width}-${theme}`
      await page.screenshot({ path: `${path}.png`, animations: 'disabled' })
      await card.screenshot({ path: `${path}-card.png`, animations: 'disabled' })
      await writeFile(`${path}.json`, JSON.stringify({ viewport: page.viewportSize(), ...styles }, null, 2) + '\n')
    }
  } finally {
    await html.evaluate((el, value) => {
      if (value === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', value)
    }, original)
    if (width === 'wide' && viewport) await page.setViewportSize(viewport)
  }
}
