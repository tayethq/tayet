import { mkdir, writeFile } from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'
import { COMPOSER, LINK_DIALOG } from './labels'
import { mainComposer, messages } from './workspace'

// Evidence of the file card and of the voice player's frame (ADR-055; workspace.md §65): the PNGs of the product
// in both themes and the computed values of the §58.9 table. One sweep per spec, rewritten at each capture from
// what this run measured, so nothing of an earlier run survives. The artboards are not rendered here (CB1).

const folder = 'fidelity-results/card-file'
export const FIDELITY_VIEWPORT = { wide: { width: 1180, height: 1060 }, narrow: { width: 390, height: 844 } } as const
type Width = keyof typeof FIDELITY_VIEWPORT

const box = 'display alignItems justifyContent gap width height boxSizing marginTop padding backgroundColor borderTop borderRadius color'
const measurements = {
  ':scope': `${box} maxWidth textDecorationLine`,
  '.file-card__tile': `${box} flexShrink`,
  '.file-card__tile svg': 'width height',
  '.file-card__text': 'display flexDirection flexGrow minWidth lineHeight',
  '.file-card__name': 'fontSize fontWeight lineHeight overflow textOverflow whiteSpace',
  '.file-card__meta': 'display alignItems gap fontSize lineHeight color',
  '.file-card__line': 'overflow textOverflow whiteSpace',
  '.file-card .message__spinner': 'width height boxSizing borderTop borderRight animationName animationDuration animationIterationCount',
  '.file-card__download': 'flexShrink color',
  '.file-card__download svg': 'width height',
  '.file-card__retry': `${box} margin flexShrink`,
  '.file-card__retry svg': 'width height',
  '.voice-player__disc': 'width height borderRadius backgroundColor',
}
type Part = keyof typeof measurements

// The parts each state draws: a sweep that lost one of them, or gained one of another state, fails the capture.
const CARD: Part[] = [':scope', '.file-card__tile', '.file-card__tile svg', '.file-card__text', '.file-card__name', '.file-card__meta', '.file-card__line']
const LINK_CARD: Part[] = [...CARD, '.file-card__download', '.file-card__download svg']
const PARTS = {
  arquivo: LINK_CARD,
  baixando: [...CARD, '.file-card .message__spinner'],
  falhou: [...CARD, '.file-card__retry', '.file-card__retry svg'],
  'proprio-enviando': LINK_CARD,
  'proprio-falhou': LINK_CARD,
  voz: [':scope', '.voice-player__disc'],
} satisfies Record<string, Part[]>
const TOKENS = {
  surface: ['background-color', '--color-surface'],
  raised: ['background-color', '--color-surface-raised'],
  border: ['background-color', '--color-border'],
  text: ['background-color', '--color-text'],
  muted: ['background-color', '--color-muted'],
  accent: ['background-color', '--color-accent'],
  accentPressed: ['background-color', '--color-accent-pressed'],
  danger: ['background-color', '--color-danger'],
  radiusSm: ['border-top-left-radius', '--radius-sm'],
  radiusLg: ['border-top-left-radius', '--radius-lg'],
} as const

/** A token as the browser computes it on this page, in the theme on screen. */
export async function tokens(page: Page): Promise<Record<keyof typeof TOKENS, string>> {
  return page.evaluate((entries) => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const read = Object.entries(entries).map(([key, [property, token]]) => {
      probe.style.setProperty(property, `var(${token})`)
      return [key, getComputedStyle(probe).getPropertyValue(property)]
    })
    probe.remove()
    return Object.fromEntries(read) as Record<string, string>
  }, TOKENS) as Promise<Record<keyof typeof TOKENS, string>>
}

/** No horizontal scroll: in the object, in the scroller of the conversation, in the document. */
export async function expectNoSidewaysScroll(page: Page, object: Locator): Promise<void> {
  const over = (el: Element): number => el.scrollWidth - el.clientWidth
  expect(await object.evaluate(over), 'the object').toBeLessThanOrEqual(0)
  expect(await messages(page).evaluate(over), 'the timeline').toBeLessThanOrEqual(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'the document').toBeLessThanOrEqual(0)
}

export const heightOf = (object: Locator): Promise<number> => object.evaluate((el) => el.getBoundingClientRect().height)
/** The laid-out size, whole px: a box read from the screen can carry the fraction of its position. */
export const sizeOf = (object: Locator): Promise<number[]> =>
  object.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])

/** The pointer on `target`, with :hover holding: what makes the absence of a hover style mean something. */
export async function hoverOn(page: Page, target: Locator, canHover: boolean): Promise<void> {
  expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(canHover)
  await target.hover()
  await expect.poll(() => target.evaluate((el) => el.matches(':hover'))).toBe(true)
}

/** A link of a message or of the editor: the pressed colour under a pointer that hovers, the same accent without one. */
export async function expectLinkHover(page: Page, link: Locator, canHover: boolean): Promise<void> {
  const { accent, accentPressed } = await tokens(page)
  expect(accentPressed).not.toBe(accent)
  await page.mouse.move(0, 0)
  await expect(link).toHaveCSS('color', accent)
  await hoverOn(page, link, canHover)
  await expect(link).toHaveCSS('color', canHover ? accentPressed : accent)
  await page.mouse.move(0, 0)
  await expect(link).toHaveCSS('color', accent)
}

/** Puts a link in the main composer through its dialog; the formatting toolbar is already on screen. */
export async function linkInComposer(page: Page, text: string, href: string): Promise<Locator> {
  const composer = mainComposer(page)
  await composer.click()
  await composer.pressSequentially('ver ')
  await page.getByRole('main').getByRole('toolbar', { name: COMPOSER.formatting }).getByRole('button', { name: COMPOSER.link, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: LINK_DIALOG.dialog })
  await dialog.getByLabel(LINK_DIALOG.text, { exact: true }).fill(text)
  await dialog.getByLabel(LINK_DIALOG.url, { exact: true }).fill(href)
  await dialog.getByRole('button', { name: LINK_DIALOG.insert, exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const link = composer.getByRole('link', { name: text, exact: true })
  await expect(link).toHaveAttribute('href', href)
  return link
}

async function outline(control: Locator) {
  return control.evaluate((el) => {
    const { outlineWidth, outlineStyle, outlineColor, outlineOffset } = getComputedStyle(el)
    return { outlineWidth, outlineStyle, outlineColor, outlineOffset }
  })
}

export function fileCardEvidence(page: Page, spec: 'viewer' | 'media.narrow') {
  const records: Record<string, unknown> = {}
  const root = page.locator('html')
  const setTheme = (theme: string | null) =>
    root.evaluate((el, value) => {
      if (value === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', value)
    }, theme)

  // The control of the card, focused by the keyboard so that :focus-visible holds.
  async function focusOf(control: Locator, accent: string) {
    await control.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(control).toBeFocused()
    const focus = await outline(control)
    await control.blur()
    expect(focus).toEqual({ outlineWidth: '2px', outlineStyle: 'solid', outlineColor: accent, outlineOffset: '2px' })
    return focus
  }

  /**
   * `object` is the card or the player: PNG of the window in each theme, and its values in the sweep. `control` is
   * the link or the icon button of that state, by role and name (ADR-060), for the focus ring.
   */
  return async function capture(state: keyof typeof PARTS, width: Width, object: Locator, control?: Locator): Promise<void> {
    await mkdir(folder, { recursive: true })
    const before = page.viewportSize()
    const theme = await root.getAttribute('data-theme')
    try {
      await page.setViewportSize(FIDELITY_VIEWPORT[width])
      await expect(object).toBeVisible()
      for (const name of ['light', 'dark'] as const) {
        await setTheme(name === 'light' ? null : 'dark')
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const token = await tokens(page)
        const values = await object.evaluate((el, entries) => {
          const read = (node: Element, properties: string) => {
            const styles = getComputedStyle(node)
            return Object.fromEntries(properties.split(' ').map((p) => [p, styles[p as keyof CSSStyleDeclaration]]))
          }
          const { width, height } = el.getBoundingClientRect()
          const parts = Object.entries(entries).flatMap(([selector, properties]) => {
            const node = selector === ':scope' ? el : el.querySelector(selector)
            return node ? [[selector, read(node, properties)]] : []
          })
          const send = el.closest('article')?.querySelector('.message__status--send')
          return {
            box: { width, height },
            parts: Object.fromEntries(parts) as Record<string, Record<string, string>>,
            sendState: send ? { text: send.textContent, ...read(send, 'gap marginTop fontSize color') } : undefined,
          }
        }, measurements)
        expect(Object.keys(values.parts).sort(), `the parts of ${state}`).toEqual([...PARTS[state]].sort())
        // The send line belongs to the person's own file (MO10, EX10): there in those states, and only there.
        expect(values.sendState !== undefined, `the send line of ${state}`).toBe(state.startsWith('proprio-'))
        // The common frame (MO1, MO2, MO3): raised, a border of 1, the large radius.
        expect(values.parts[':scope']).toMatchObject({
          backgroundColor: token.raised,
          borderTop: `1px solid ${token.border}`,
          borderRadius: token.radiusLg,
        })
        for (const part of ['.file-card__tile', '.file-card__retry']) {
          if (values.parts[part]) expect(values.parts[part], part).toMatchObject({ alignItems: 'center', justifyContent: 'center' })
        }
        const focus = control && (await focusOf(control, token.accent))
        records[`${state}-${width}-${name}`] = { viewport: page.viewportSize(), token, ...values, focus }
        await object.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
        await page.mouse.move(0, 0)
        await page.screenshot({ path: `${folder}/${state}-${width}-${name}.png`, animations: 'disabled', caret: 'hide', scale: 'css' })
      }
      await expectNoSidewaysScroll(page, object)
    } finally {
      await setTheme(theme)
      if (before) await page.setViewportSize(before)
    }
    await writeFile(`${folder}/sweep-${spec}.json`, JSON.stringify(records, null, 2) + '\n')
  }
}
