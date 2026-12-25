import { expect, test } from '@playwright/test'
import { CARDRAFAN, CELINA, NATAN } from './fixtures/users'
import { arrivalBarrier, container, header, plan, section, SEEN, step, withCardChannel } from './support/agent-card'
import { expectNoProtocolLeak } from './support/assertions'
import { cardEvidence, captureArtboardCards, captureArtboardTask } from './support/card-fidelity'
import { ACCOUNT_PHONE, APPROVAL, AWAITING, THREAD, TIMELINE } from './support/labels'
import { signIn } from './support/login'
import { holdTouch } from './support/row-options'
import { channelRow, conversations, messages, row, threadPanel } from './support/workspace'

test.use({ trace: 'off', video: 'off', screenshot: 'off', actionTimeout: SEEN, navigationTimeout: SEEN })

test('fits structured cards to the phone, preserves the long press, and renders blocks in Aguardando você', async ({ browser, page }) => {
  test.setTimeout(480_000)
  await withCardChannel(browser, 'narrow', [CELINA, NATAN, CARDRAFAN], async (session) => {
    const { agent, channel, members } = session
    await test.step('the phone viewer signs in and opens the public channel', async () => {
      await signIn(page, CELINA)
      const channelButton = channelRow(page, channel)
      await expect(channelButton).toBeVisible({ timeout: SEEN })
      await channelButton.tap()
      await expect(messages(page)).toBeVisible()
    })
    const evidence = cardEvidence(page, 'narrow')
    await test.step('the narrow card wraps long words and the long press opens the sheet', async () => {
      const title = 'Conferência no telefone'
      const word = 'x'.repeat(80)
      await agent.card([
        header(title), section(word, `<p>${word}</p><pre><code>${word}</code></pre>`),
        container('Resultado', 'Dois itens', [section('Publicação em produção')], true),
      ])
      await arrivalBarrier(agent, page, 'Recebimento no telefone')
      const card = messages(page).getByRole('group', { name: title, exact: true })
      const line = card.getByRole('button', { name: /^Resultado/ })
      await expect(line).toBeVisible({ timeout: SEEN })
      expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      const titleBox = (await line.getByText('Resultado', { exact: true }).boundingBox())!
      const subtitleBox = (await line.getByText('Dois itens', { exact: true }).boundingBox())!
      expect(subtitleBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1)
      expect(await card.evaluate((el) => [el, el.querySelector('pre')!, document.documentElement].map(
        (node) => node.scrollWidth - node.clientWidth,
      ))).toEqual([0, 0, 0])
      const sheet = page.getByRole('dialog', { name: TIMELINE.actionsSheet })
      await holdTouch(page, line, sheet)
      await expect(sheet).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(line).toHaveAttribute('aria-expanded', 'false')
      await expect(card.getByText('Publicação em produção')).toHaveCount(0)
      await expectNoProtocolLeak(page)
      await evidence.capture('code', card, false)
    })

    await test.step('steps take the touch floor only where they open, long output wraps, and 50 steps fit the bar', async () => {
      const title = 'Etapas no telefone'
      await agent.card([header(title), plan('Etapas', [
        step('saida', 'Publicar em homologação', 'error', { output: { text: `conexão recusada\n${'x'.repeat(200)}` } }),
        step('todos', 'Publicar para todos', 'pending'),
      ])])
      const fifty = 'Cinquenta etapas no telefone'
      await agent.card([header(fifty), plan('Etapas', Array.from({ length: 50 }, (_, i) =>
        step(`e${i + 1}`, `Etapa ${i + 1}`, i < 20 ? 'complete' : i === 20 ? 'in_progress' : 'pending')))])
      await arrivalBarrier(agent, page, 'Recebimento das etapas no telefone')
      const card = messages(page).getByRole('group', { name: title, exact: true })
      expect((await card.locator('button.card__step-line').boundingBox())!.height).toBeGreaterThanOrEqual(44)
      const plain = (await card.locator('div.card__step-line').boundingBox())!.height
      expect(plain).toBeLessThan(44)
      expect(plain).toBeGreaterThanOrEqual(28)
      const pre = card.locator('pre.card__output')
      await expect(pre).toBeVisible()
      expect(await pre.evaluate((el) => {
        const style = getComputedStyle(el)
        const content = el.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        return content / parseFloat(style.lineHeight)
      })).toBeGreaterThan(2)
      // The conversation scrolls inside the timeline, so the timeline is checked too: an oversized card would
      // scroll it sideways while the card, its box and the page stay flush.
      expect(await card.evaluate((el) => [el, el.querySelector('pre')!, el.closest('.timeline')!, document.documentElement].map(
        (node) => node.scrollWidth - node.clientWidth,
      ))).toEqual([0, 0, 0, 0])
      const bar = messages(page).getByRole('group', { name: fifty, exact: true }).locator('.card__plan-bar')
      await expect(bar.locator('.card__plan-segment')).toHaveCount(50)
      expect(await bar.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return Array.from(el.children, (child) => {
          const segment = child.getBoundingClientRect()
          return segment.width > 0 && segment.left >= box.left - 0.5 && segment.right <= box.right + 0.5
        })
      })).toEqual(Array(50).fill(true))
      await expectNoProtocolLeak(page)
    })

    await test.step('capture the narrow artboard states in both themes', async () => {
      await captureArtboardCards(session, page, 'narrow', evidence)
    })

    await test.step('a reply uses the full thread message column on the phone', async () => {
      const rootText = 'Acompanhar a publicação na conversa'
      const title = 'Publicação na thread'
      const root = await agent.text(rootText)
      await agent.card([header(title), section('Conferência concluída')], undefined, root)
      await agent.text('Recebimento da resposta no telefone', root)
      await row(page, rootText).getByRole('button', { name: TIMELINE.replies(2) }).tap({ timeout: SEEN })
      const panel = threadPanel(page)
      const replies = panel.getByRole('log', { name: THREAD.replies })
      const reply = replies.getByRole('group', { name: title, exact: true })
      await expect(replies.getByText('Recebimento da resposta no telefone')).toBeVisible({ timeout: SEEN })
      await expect(replies.getByText(TIMELINE.unsupported, { exact: true })).toHaveCount(0)
      expect(await reply.evaluate((el) => Math.abs(el.getBoundingClientRect().width -
        el.closest('.message__content')!.getBoundingClientRect().width))).toBeLessThanOrEqual(1)
      await evidence.capture('thread', reply)
      await panel.getByRole('button', { name: ACCOUNT_PHONE.back, exact: true }).tap()
      await expect(panel).toBeHidden()
      await expect(messages(page)).toBeVisible()
    })

    await test.step('the same request and toggle appear in Aguardando você', async () => {
      const title = 'Revisar a publicação no telefone?'
      await agent.approval([header(title), container('Escopo', undefined, [section('Revisar a página de entrada')], true)], [members.operator])
      await arrivalBarrier(agent, page, 'Recebimento do pedido no telefone')
      await expect(messages(page).getByRole('group', { name: APPROVAL.titled(title), exact: true })).toBeVisible({ timeout: SEEN })
      await page.getByRole('main').getByRole('button', { name: ACCOUNT_PHONE.back, exact: true }).tap()
      await expect(channelRow(page, channel)).toBeVisible()
      await conversations(page).getByRole('button', { name: new RegExp(`^${AWAITING.title}`) }).tap({ timeout: SEEN })
      const screen = page.getByRole('region', { name: AWAITING.title, exact: true })
      const ask = screen.getByRole('group', { name: APPROVAL.titled(title), exact: true })
      await expect(ask.locator('.awaiting-origin')).toBeVisible({ timeout: SEEN })
      await ask.getByRole('button', { name: 'Escopo', exact: true }).tap()
      await expect(ask.getByText('Revisar a página de entrada', { exact: true })).toBeVisible()
      await expectNoProtocolLeak(page)
    })

    await test.step('back in the channel, the last leak check, then the task card only for the PNG', async () => {
      await page.goBack()
      await expect(channelRow(page, channel)).toBeVisible({ timeout: SEEN })
      await channelRow(page, channel).tap()
      await expect(messages(page)).toBeVisible()
      await arrivalBarrier(agent, page, 'Recebimento de volta no canal')
      await expectNoProtocolLeak(page)
      await captureArtboardTask(session, page, evidence)
    })
    await evidence.finish()
  })
})
