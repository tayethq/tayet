import { expect, test, type Locator, type Page } from '@playwright/test'
import { CARDRAFA, LIVIA, SAMUEL } from './fixtures/users'
import {
  arrivalBarrier, APPROVE, container, fiveAlerts, header, nineteenSteps, plan, RUNNING_STEP, section, SEEN, step, withCardChannel,
  type WireBlock,
} from './support/agent-card'
import { expectNoProtocolLeak } from './support/assertions'
import { cardEvidence, captureArtboardCards, captureArtboardTask } from './support/card-fidelity'
import { APPROVAL, CARD, THREAD, TIMELINE } from './support/labels'
import { messages, row, threadPanel } from './support/workspace'

// The agent credential is visible once. Capture evidence only after its dialog has gone.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

const report = 'Conferência dos blocos'
const details = 'Registro dos resultados'
const reportBlocks = (line: string, reduced = false): WireBlock[] => [
  header(report), ...fiveAlerts, section(line, `<p>${line}</p><pre><code>${'relatorio'.repeat(10)}</code></pre>`),
  { type: 'section', fields: [{ text: 'Produção' }, { text: 'Conferência' }] },
  { type: 'context', elements: [{ type: 'image', alt_text: 'Gráfico da publicação' }] },
  container('Primeira seção', 'Dois itens', [section(details)], true),
  ...(!reduced ? [container('Segunda seção', undefined, [section('Detalhes dos testes')], true)] : []),
  container('Terceira seção', undefined, [section('Registro final da publicação')], true),
]

const top = (line: Locator) => line.evaluate((el) => el.getBoundingClientRect().top)
// Run through the resize delivery before measuring the resulting position.
const settle = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

test('draws, edits and toggles an agent card in the timeline and thread, and answers a request with blocks', async ({ browser }) => {
  test.setTimeout(480_000)
  await withCardChannel(browser, 'wide', [LIVIA, SAMUEL, CARDRAFA], async (session) => {
    const { operator: page, agent, marina, members } = session
    const evidence = cardEvidence(page, 'wide')
    const timeline = messages(page)
    const card = timeline.getByRole('group', { name: report, exact: true })
    const first = card.getByRole('button', { name: /^Primeira seção/ })
    const third = card.getByRole('button', { name: 'Terceira seção', exact: true })

    await test.step('all blocks arrive before checking for the fallback', async () => {
      await agent.text(Array.from({ length: 28 }, (_, i) => `Registro anterior ${i + 1}`).join('\n'))
      await agent.card(reportBlocks('Conferência da versão'))
      await arrivalBarrier(agent, page, 'Recebimento da primeira conferência')
      const notes = card.getByRole('note')
      await expect(notes).toHaveCount(fiveAlerts.length)
      for (const [index, alert] of fiveAlerts.entries()) await expect(notes.nth(index)).toContainText(alert.text)
      for (const text of ['Conferência da versão', 'Produção', 'Conferência', 'Gráfico da publicação', 'Segunda seção']) {
        await expect(card.getByText(text, { exact: true })).toBeVisible()
      }
      await expect(card.getByRole('button', { name: /^Primeira seção/ })).toBeVisible()
      await expect(third).toBeVisible()
      await expect(timeline.getByText('Resumo da publicação', { exact: true })).toHaveCount(0)
      await evidence.capture('code', card, false)
    })

    await test.step('the last card holds its toggle line in place for mouse and keyboard', async () => {
      const anchorTitle = 'Conferência de rolagem'
      const target = timeline.getByRole('group', { name: anchorTitle, exact: true })
      await agent.card([header(anchorTitle), ...reportBlocks('Registro da rolagem').slice(1)])
      const line = target.getByRole('button', { name: /^Primeira seção/ })
      await expect(line).toBeVisible({ timeout: SEEN })
      for (const keyboard of [false, true]) {
        await timeline.evaluate((el) => { el.scrollTop = el.scrollHeight })
        await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1)
        await expect(line).toBeInViewport({ ratio: 1 })
        const y = await top(line)
        if (keyboard) {
          await line.evaluate((el) => (el as HTMLButtonElement).focus({ preventScroll: true }))
          await page.keyboard.press('Enter')
        } else {
          await line.click()
        }
        await expect(line).toHaveAttribute('aria-expanded', 'true')
        const opened = target.getByText(details, { exact: true })
        await expect(opened).toBeInViewport()
        expect(await top(opened)).toBeGreaterThan(y)
        // Run through the resize delivery before measuring the resulting position.
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        expect(Math.abs((await top(line)) - y)).toBeLessThanOrEqual(1)
        await line.click()
        await expect(line).toHaveAttribute('aria-expanded', 'false')
      }
    })

    await test.step('a text edit keeps the third choice and removing a container resets the choices', async () => {
      const title = 'Conferência editável'
      const editable = timeline.getByRole('group', { name: title, exact: true })
      const version = (text: string, reduced?: boolean) => [header(title), ...reportBlocks(text, reduced).slice(1)]
      const id = await agent.card(version('Conferência inicial'))
      const last = editable.getByRole('button', { name: 'Terceira seção', exact: true })
      await last.click({ timeout: SEEN })
      await agent.edit(id, version('Conferência revisada'))
      await arrivalBarrier(agent, page, 'Recebimento da revisão')
      await expect(editable.getByText('Conferência revisada')).toBeVisible({ timeout: SEEN })
      await expect(last).toHaveAttribute('aria-expanded', 'true')
      await expect(row(page, title).getByText(TIMELINE.edited, { exact: true })).toBeVisible()
      await agent.edit(id, version('Conferência reduzida', true))
      await arrivalBarrier(agent, page, 'Recebimento da redução')
      await expect(editable.getByText('Conferência reduzida')).toBeVisible({ timeout: SEEN })
      await expect(editable.getByRole('button', { name: 'Segunda seção', exact: true })).toHaveCount(0)
      await expect(editable.locator('.card__container-line[aria-expanded="false"]')).toHaveCount(2)
      await expect(first).toHaveAttribute('aria-expanded', 'false')
    })

    await test.step('the Tayet area follows the blocks and answering preserves the open section', async () => {
      const title = 'Liberar a publicação?'
      const ask = messages(marina).getByRole('group', { name: APPROVAL.titled(title), exact: true })
      await agent.approval([header(title), container('Escopo', undefined, [section('Home e navegação')], true)], [members.marina])
      await arrivalBarrier(agent, marina, 'Recebimento do pedido de aprovação')
      const toggle = ask.getByRole('button', { name: 'Escopo', exact: true })
      await expect(ask.locator('.card__approval-blocks + .approval__slot--blocks')).toBeVisible()
      await expect(messages(marina).getByText('Resumo da decisão', { exact: true })).toHaveCount(0)
      await toggle.click()
      await ask.getByRole('button', { name: APPROVE, exact: true }).click()
      await expect(ask.locator('.approval__pill')).toHaveText(APPROVE, { timeout: SEEN })
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await toggle.click()
      await expect(ask.getByText('Home e navegação')).toHaveCount(0)
    })

    await test.step('the thread card fills the panel’s message column', async () => {
      const rootText = 'Acompanhar a publicação em thread'
      const root = await agent.text(rootText)
      const title = 'Resumo da publicação na thread'
      await agent.card([header(title), section('Resultados da conferência')], undefined, root)
      await agent.text('Recebimento da resposta na thread', root)
      await row(page, rootText).getByRole('button', { name: TIMELINE.replies(2) }).click({ timeout: SEEN })
      const thread = threadPanel(page)
      const replies = thread.getByRole('log', { name: THREAD.replies })
      const reply = replies.getByRole('group', { name: title, exact: true })
      await expect(replies.getByText('Recebimento da resposta na thread')).toBeVisible({ timeout: SEEN })
      await expect(replies.getByText(TIMELINE.unsupported, { exact: true })).toHaveCount(0)
      expect(await reply.evaluate((el) => Math.abs(el.getBoundingClientRect().width -
        el.closest('.message__content')!.getBoundingClientRect().width))).toBeLessThanOrEqual(1)
      await evidence.capture('thread', reply)
      await expectNoProtocolLeak(page)
      await thread.getByRole('button', { name: THREAD.close }).click()
    })

    await test.step('a plan of 19 steps opens whole below its top and Ver menos brings the button back', async () => {
      const title = 'Conferência do plano'
      const planCard = timeline.getByRole('group', { name: title, exact: true })
      await agent.card([header(title), plan('Etapas', nineteenSteps())])
      await arrivalBarrier(agent, page, 'Recebimento do plano')
      await expect(planCard.locator('.card__plan-count > [aria-hidden]')).toHaveText(CARD.planCount(9, 19))
      await expect(planCard.locator('.card__plan-count > .card__hidden')).toHaveText(CARD.planCountSpoken(9, 19))
      const segments = planCard.locator('.card__plan-segment')
      await expect(segments).toHaveCount(19)
      expect(await segments.evaluateAll((els) => els.map((el) => el.className.split('--')[1])))
        .toEqual([...Array(9).fill('done'), 'running', ...Array(9).fill('pending')])
      const items = planCard.locator('.card__steps > li')
      await expect(items).toHaveCount(2)
      await expect(items.nth(0).locator('button')).toHaveAttribute('aria-expanded', 'true')
      await expect(items.nth(0)).toContainText(`${CARD.stepRunning} ${RUNNING_STEP}`)
      await expect(items.nth(0).getByText(/^Conferindo as três cópias do serviço\./)).toBeVisible()
      await expect(items.nth(1)).toHaveText(`${CARD.stepPending} Publicar em 10% da produção`)
      // The control under test by role and name (ADR-060): one button whose name follows the list.
      const all = planCard.getByRole('button', { name: CARD.planAll(19), exact: true })
      const button = planCard.getByRole('button', { name: CARD.planLess, exact: true })
      await expect(all).toHaveAttribute('aria-expanded', 'false')

      await expect(all).toBeInViewport({ ratio: 1 })
      const cardTop = await top(planCard)
      await all.click()
      await expect(items).toHaveCount(19)
      await expect(button).toHaveAttribute('aria-expanded', 'true')
      await settle(page)
      expect(Math.abs((await top(planCard)) - cardTop)).toBeLessThanOrEqual(1)
      await expect(button).toBeFocused()

      // 58.9 state colours: the pending title is muted and the running title medium; a done title is neither.
      const titleStyle = (item: Locator) => item.locator('.card__step-title').evaluate((el) => {
        const style = getComputedStyle(el)
        return { color: style.color, weight: style.fontWeight }
      })
      const token = (property: 'color' | 'font-weight', value: string) => page.evaluate(([name, raw]) => {
        const probe = document.createElement('span')
        probe.style.setProperty(name, raw)
        document.body.append(probe)
        const style = getComputedStyle(probe)
        const resolved = name === 'color' ? style.color : style.fontWeight
        probe.remove()
        return resolved
      }, [property, value] as const)
      const [done, running, pending] = await Promise.all([titleStyle(items.nth(0)), titleStyle(items.nth(9)), titleStyle(items.nth(10))])
      const muted = await token('color', 'var(--color-muted)')
      const medium = await token('font-weight', 'var(--font-weight-medium)')
      expect(pending.color).toBe(muted)
      expect(done.color).not.toBe(muted)
      expect(running.weight).toBe(medium)
      expect(done.weight).not.toBe(medium)
      expect(await button.evaluate((el) => el.previousElementSibling?.tagName)).toBe('UL')

      // Content below the card, so neither the scroll to 60 nor the collapse is clamped at the end of the
      // timeline: below the button's top there must be a viewport less 60, plus the rows the collapse drops.
      // Then the expanded button sits fully in view, 60 below the top, with only dropped rows above it.
      const dropped = await items.evaluateAll((els) => els.filter((_, i) => i !== 9 && i !== 10)
        .reduce((sum, el) => sum + el.getBoundingClientRect().height, 0))
      const room = () => button.evaluate((el) => {
        const scroller = el.closest('.timeline')!
        const below = scroller.scrollHeight - scroller.scrollTop -
          (el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop)
        return below - scroller.clientHeight
      })
      for (let n = 1; (await room()) < dropped; n++) {
        expect(n, 'content below the plan never filled the timeline').toBeLessThanOrEqual(8)
        await agent.text(Array.from({ length: 40 }, (_, i) => `Registro posterior ${n}.${i + 1}`).join('\n'))
        await arrivalBarrier(agent, page, `Recebimento depois do plano ${n}`)
      }
      await button.evaluate((el) => {
        const scroller = el.closest('.timeline')!
        scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 60
      })
      await settle(page)
      await expect(button).toBeInViewport({ ratio: 1 })
      const gap = await button.evaluate((el) => el.getBoundingClientRect().top - el.closest('.timeline')!.getBoundingClientRect().top)
      expect(Math.abs(gap - 60)).toBeLessThanOrEqual(1)
      expect(dropped).toBeGreaterThan(gap + 28)
      await button.focus()
      await page.keyboard.press('Enter')
      await expect(items).toHaveCount(2)
      await settle(page)
      await expect(all).toBeInViewport({ ratio: 1 })
      expect(Math.abs(await all.evaluate((el) =>
        el.getBoundingClientRect().top - el.closest('.timeline')!.getBoundingClientRect().top))).toBeLessThanOrEqual(1)
      await expect(all).toBeFocused()
      await expect(all).toHaveAttribute('aria-expanded', 'false')
      expect(await timeline.evaluate((el) => getComputedStyle(el).scrollBehavior)).not.toBe('smooth')
    })

    await test.step('a step of the last plan holds its line in place for mouse and keyboard', async () => {
      const title = 'Conferência das etapas'
      const target = timeline.getByRole('group', { name: title, exact: true })
      await agent.card([header(title), plan('Etapas', [
        step('pacote', 'Gerar o pacote', 'complete'),
        step('testes', 'Rodar os testes', 'complete', { details: { text: '214 passaram, 3 repetidos.' } }),
        step('todos', 'Publicar para todos', 'pending'),
      ])])
      const line = target.getByRole('button', { name: /Rodar os testes$/ })
      await expect(line).toBeVisible({ timeout: SEEN })
      for (const keyboard of [false, true]) {
        await timeline.evaluate((el) => { el.scrollTop = el.scrollHeight })
        await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1)
        await expect(line).toBeInViewport({ ratio: 1 })
        const y = await top(line)
        if (keyboard) {
          await line.evaluate((el) => (el as HTMLButtonElement).focus({ preventScroll: true }))
          await page.keyboard.press('Enter')
        } else {
          await line.click()
        }
        await expect(line).toHaveAttribute('aria-expanded', 'true')
        await expect(target.getByText('214 passaram, 3 repetidos.', { exact: true })).toBeVisible()
        await settle(page)
        expect(Math.abs((await top(line)) - y)).toBeLessThanOrEqual(1)
        await line.click()
        await expect(line).toHaveAttribute('aria-expanded', 'false')
      }
    })

    await test.step('a closed step stays closed through a sibling rename and opens when it turns into an error', async () => {
      const title = 'Conferência das escolhas'
      const editable = timeline.getByRole('group', { name: title, exact: true })
      const version = (sibling: string, status: 'in_progress' | 'error') => [header(title), plan('Etapas', [
        step('pacote', sibling, 'complete'),
        step('producao', RUNNING_STEP, status, { details: { text: 'Conferindo as cópias do serviço.' } }),
      ])]
      const id = await agent.card(version('Gerar o pacote', 'in_progress'))
      const running = editable.getByRole('button', { name: new RegExp(`${RUNNING_STEP}$`) })
      await expect(running).toHaveAttribute('aria-expanded', 'true', { timeout: SEEN })
      await running.click()
      await expect(running).toHaveAttribute('aria-expanded', 'false')
      await agent.edit(id, version('Gerar o pacote assinado', 'in_progress'))
      await expect(editable.getByText('Gerar o pacote assinado')).toBeVisible({ timeout: SEEN })
      await arrivalBarrier(agent, page, 'Recebimento da etapa renomeada')
      await expect(row(page, title).getByText(TIMELINE.edited, { exact: true })).toBeVisible()
      await expect(running).toHaveAttribute('aria-expanded', 'false')
      await expect(editable.getByText('Conferindo as cópias do serviço.')).toHaveCount(0)
      await agent.edit(id, version('Gerar o pacote assinado', 'error'))
      await expect(editable.locator('.card__step-line--error')).toHaveCount(1, { timeout: SEEN })
      await arrivalBarrier(agent, page, 'Recebimento da etapa com erro')
      await expect(running).toHaveAttribute('aria-expanded', 'true')
      await expect(running).toContainText(`${CARD.stepError} ${RUNNING_STEP}`)
      await expect(editable.getByText('Conferindo as cópias do serviço.')).toBeVisible()
    })

    await test.step('a request with a plan draws its steps, and a finished step still opens after the answer', async () => {
      const title = 'Publicar a etapa final?'
      const ask = messages(marina).getByRole('group', { name: APPROVAL.titled(title), exact: true })
      await agent.approval([header(title), plan('Etapas', [
        step('testes', 'Rodar os testes', 'complete', { details: { text: '214 passaram, 3 repetidos.' } }),
        step('todos', 'Publicar para todos', 'pending'),
      ])], [members.marina])
      await arrivalBarrier(agent, marina, 'Recebimento do pedido com plano')
      await expect(ask.locator('.card__approval-blocks .card__plan')).toHaveCount(1)
      await expect(ask.locator('.card__approval-blocks + .approval__slot--blocks')).toBeVisible()
      await expect(ask.locator('.card__steps > li')).toHaveCount(2)
      await expect(messages(marina).getByText('Resumo da decisão', { exact: true })).toHaveCount(0)
      await ask.getByRole('button', { name: APPROVE, exact: true }).click()
      await expect(ask.locator('.approval__pill')).toHaveText(APPROVE, { timeout: SEEN })
      const done = ask.getByRole('button', { name: /Rodar os testes$/ })
      await expect(done).toHaveAttribute('aria-expanded', 'false')
      await done.click()
      await expect(ask.getByText('214 passaram, 3 repetidos.', { exact: true })).toBeVisible()
      await done.click()
      await expect(ask.getByText('214 passaram, 3 repetidos.', { exact: true })).toHaveCount(0)
    })

    await captureArtboardCards(session, page, 'wide', evidence)
    await expectNoProtocolLeak(page, marina)
    await captureArtboardTask(session, page, evidence)
    await evidence.finish()
  })
})
