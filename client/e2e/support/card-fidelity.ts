import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  approvalPlan, artboardApproval, artboardCards, APPROVAL_TITLE, APPROVE, PLAN_TITLE, planCards, SEEN, TASK_TITLE, taskCard,
  type Session,
} from './agent-card'
import { APPROVAL, CARD } from './labels'
import { finishSweep } from './sweep-file'
import { messages, row, send } from './workspace'

const folder = 'fidelity-results/card-blocks'
type Width = 'wide' | 'narrow'
type Theme = 'light' | 'dark'

const measurements = {
  ':scope': 'display flexDirection gap marginTop padding maxWidth width backgroundColor borderTop borderRadius',
  '.approval__label': 'fontFamily fontSize fontWeight lineHeight color',
  '.card__title': 'fontSize fontWeight lineHeight overflowWrap',
  '.card__heading': 'fontSize fontWeight lineHeight marginTop',
  '.card__text': 'fontSize lineHeight overflowWrap whiteSpace',
  '.rich': 'display',
  '.rich__ul, .rich__ol': 'marginTop marginBottom paddingLeft',
  '.rich__code': 'backgroundColor padding borderRadius fontFamily fontSize',
  '.rich__pre': 'backgroundColor borderTop borderRadius padding fontFamily lineHeight whiteSpace overflowWrap overflowX',
  '.card__fields': 'gridTemplateColumns gap fontSize lineHeight overflowWrap',
  '.card__field-name': 'display fontSize lineHeight color fontWeight',
  '.card__context': 'display flexWrap gap fontSize lineHeight color',
  '.card__context .message-link': 'color textDecorationLine textUnderlineOffset',
  '.card__alert': 'display gap padding borderRadius borderTop fontSize lineHeight backgroundColor color',
  '.card__alert svg': 'width height marginTop color',
  '.card__container-list': 'margin borderBottom',
  '.card__container': 'borderTop',
  '.card__container-line': 'width minHeight padding gap borderRadius outlineWidth outlineColor outlineOffset backgroundColor',
  '.card__container-line svg': 'transform transitionDuration color',
  '.card__container-label': 'flexDirection gap',
  '.card__container-title': 'fontWeight overflowWrap',
  '.card__container-subtitle': 'maxWidth textAlign fontSize lineHeight color',
  '.card__container-content': 'display flexDirection gap padding backgroundColor',
  '.card__plan': 'display flexDirection gap marginTop',
  '.card__plan-head': 'display alignItems justifyContent gap fontSize lineHeight',
  '.card__plan-title': 'fontSize fontWeight lineHeight overflowWrap minWidth',
  '.card__plan-count': 'flexShrink fontSize color',
  '.card__plan-bar': 'display gap height',
  '.card__plan-segment': 'flexGrow minWidth width borderRadius backgroundColor',
  '.card__steps': 'listStyleType margin padding',
  '.card__step-line': 'display alignItems gap minHeight height padding borderRadius fontSize lineHeight color backgroundColor',
  '.card__step-line > svg': 'width height marginTop color transform transitionDuration animationName',
  '.card__step-title': 'fontWeight color overflowWrap',
  '.card__step-content': 'display flexDirection gap padding fontSize lineHeight overflowWrap',
  '.card__output': 'margin backgroundColor borderRadius padding fontFamily fontSize lineHeight whiteSpace overflowWrap overflowX',
  '.card__plan-all': 'alignSelf minHeight marginLeft padding borderRadius backgroundColor color fontSize',
  '.approval__slot--blocks': 'gap margin padding borderTop',
  '.approval__options button': 'height minHeight fontSize color',
}

async function computed(card: Locator) {
  return card.evaluate((root, entries) => {
    return Object.fromEntries(Object.entries(entries).map(([selector, properties]) => {
      const nodes = selector === ':scope' ? [root] : Array.from(root.querySelectorAll(selector))
      return [selector, nodes.map((element) => {
        const styles = getComputedStyle(element)
        const names = properties.split(' ') as Array<keyof CSSStyleDeclaration>
        return Object.fromEntries(names.map((name) => [name, styles[name]]))
      })]
    }))
  }, measurements)
}

export function cardEvidence(page: Page, width: Width) {
  const records: Record<string, Partial<Record<Theme, unknown>>> = {}
  const root = page.locator('html')
  const viewport = width === 'wide' ? { width: 1180, height: 1060 } : { width: 390, height: 844 }
  return {
    async capture(state: string, card: Locator, screenshot = true) {
      await expect(card).toBeVisible({ timeout: SEEN })
      await expect(page.locator('[data-agent-credential]')).toHaveCount(0)
      await mkdir(folder, { recursive: true })
      const before = page.viewportSize()
      const original = await root.getAttribute('data-theme')
      await page.setViewportSize(viewport)
      try {
        for (const theme of ['light', 'dark'] as const) {
          await root.evaluate((el, value) => {
            if (value === null) el.removeAttribute('data-theme')
            else el.setAttribute('data-theme', value)
          }, theme === 'light' ? null : 'dark')
          await page.evaluate(() => document.fonts.ready.then(() => undefined))
          const normal = await computed(card)
          // The first line that opens of each kind: the container, the step (the first row of the whole list
          // has no disclosure) and the plan's list button.
          const interaction: Record<string, { focus: unknown; hover?: string }> = {}
          for (const selector of ['button.card__container-line', 'button.card__step-line', 'button.card__plan-all']) {
            const line = card.locator(selector).first()
            if (!await line.count()) continue
            // Focus with the keyboard so :focus-visible exposes the actual outline.
            await line.focus()
            await page.keyboard.press('Tab')
            await page.keyboard.press('Shift+Tab')
            const focus = await line.evaluate((element) => {
              const style = getComputedStyle(element)
              return { width: style.outlineWidth, offset: style.outlineOffset, color: style.outlineColor }
            })
            await line.blur()
            let hover: string | undefined
            if (selector !== 'button.card__plan-all' && await page.evaluate(() => matchMedia('(hover: hover)').matches)) {
              await line.hover()
              hover = await line.evaluate((element) => getComputedStyle(element).backgroundColor)
              await page.mouse.move(0, 0)
            }
            interaction[selector] = { focus, hover }
          }
          const { focus, hover } = interaction['button.card__container-line'] ?? {}
          const record = records[state] ??= {}
          record[theme] = { viewport, normal, focus, hover, interaction }
          if (screenshot) {
            await card.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
            await page.screenshot({ path: `${folder}/${state}-${width}-${theme}.png`, animations: 'disabled', scale: 'css' })
          }
        }
      } finally {
        await root.evaluate((el, value) => {
          if (value === null) el.removeAttribute('data-theme')
          else el.setAttribute('data-theme', value)
        }, original)
        if (before) await page.setViewportSize(before)
      }
    },
    async finish() {
      // Each Playwright worker writes its own width into the run's output folder; the sweep holds what this run
      // measured, combined when both widths ran (client/e2e/support/sweep-file.ts).
      const parts = join(test.info().project.outputDir, 'card-blocks')
      await finishSweep({ parts, folder, width, records })
    },
  }
}

export async function captureArtboardCards(
  session: Session, viewer: Page, width: Width, evidence: ReturnType<typeof cardEvidence>,
): Promise<void> {
  const { agent, marina, members, name } = session
  async function separate(state: string) {
    const text = `Conferência da publicação ${state}`
    await send(marina, text)
    await expect(row(viewer, text)).toBeVisible({ timeout: SEEN })
  }

  for (const { id, title, blocks } of artboardCards(width)) {
    await separate(id)
    const cards = messages(viewer).getByRole('group', { name: title ?? CARD.noticeFrom(name), exact: true })
    const count = await cards.count()
    await agent.card(blocks)
    await expect(cards).toHaveCount(count + 1, { timeout: SEEN })
    await evidence.capture(id, cards.last())
  }

  await separate('pedido')
  await agent.approval(artboardApproval, [members.marina, members.rafael])
  const named = (page: Page) => messages(page).getByRole('group', { name: APPROVAL.titled(APPROVAL_TITLE), exact: true }).last()
  await expect(named(viewer).locator('.approval__who')).toHaveText(APPROVAL.whoMany('Marina Alves e Rafael Souza'), { timeout: SEEN })
  await evidence.capture('obAprov', named(viewer))
  await named(marina).getByRole('button', { name: APPROVE, exact: true }).click({ timeout: SEEN })
  await expect(named(viewer).locator('.approval__pill')).toHaveText(APPROVE, { timeout: SEEN })
  await evidence.capture('obAprovSim', named(viewer))

  // C3b: the plan states, short and whole, the error, and the request the agent changed (AP6).
  for (const id of ['obPlano', 'obPlanoErro'] as const) {
    await separate(id)
    const cards = messages(viewer).getByRole('group', { name: PLAN_TITLE, exact: true })
    const count = await cards.count()
    await agent.card(planCards[id])
    await expect(cards).toHaveCount(count + 1, { timeout: SEEN })
    const card = cards.last()
    await evidence.capture(id, card)
    if (id !== 'obPlano') continue
    await card.getByRole('button', { name: CARD.planAll(19), exact: true }).click()
    await expect(card.locator('.card__steps > li')).toHaveCount(19)
    await expect(card.getByRole('button', { name: CARD.planLess, exact: true })).toBeVisible()
    await evidence.capture('obPlanoTodas', card)
  }

  await separate('pedido-plano')
  const asks = messages(viewer).getByRole('group', { name: APPROVAL.titled(APPROVAL_TITLE), exact: true })
  const before = await asks.count()
  const request = await agent.approval(approvalPlan('in_progress'), [members.marina, members.rafael])
  await expect(asks).toHaveCount(before + 1, { timeout: SEEN })
  const ask = asks.last()
  await expect(ask.locator('.card__step-line--running')).toHaveCount(1)
  await agent.editApproval(request, approvalPlan('complete'), [members.marina, members.rafael])
  await expect(ask.locator('.approval__changed')).toHaveText(new RegExp(`^${APPROVAL.changed('\\d{2}:\\d{2}')}$`), { timeout: SEEN })
  await expect(ask.locator('.card__plan-count > [aria-hidden]')).toHaveText(CARD.planCount(3, 5))
  await expect(ask.locator('.card__step-line--running')).toHaveCount(0)
  await evidence.capture('obAprovPlano', ask)
}

// obTarefa (workspace.md §58.6 item 5). Its title matches the `verify` pattern of findProtocolLeaksInText: agent
// content, not protocol (§58.11, EX11). Each spec calls this last, after its final expectNoProtocolLeak, so the
// fixture is on screen only for the PNG and the sweep; the leak scan itself is not loosened.
export async function captureArtboardTask(
  session: Session, viewer: Page, evidence: ReturnType<typeof cardEvidence>,
): Promise<void> {
  const text = 'Conferência da publicação obTarefa'
  await send(session.marina, text)
  await expect(row(viewer, text)).toBeVisible({ timeout: SEEN })
  await session.agent.card(taskCard)
  const card = messages(viewer).getByRole('group', { name: TASK_TITLE, exact: true })
  await expect(card.locator('.card__steps > li')).toHaveCount(2, { timeout: SEEN })
  await evidence.capture('obTarefa', card)
}
