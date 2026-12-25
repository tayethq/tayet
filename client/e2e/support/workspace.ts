import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { expect, type Locator, type Page } from '@playwright/test'
import { escapeRegExp } from '../../test/support/stack-env'
import { AGENTS, COMPOSER, GROUP, LIST, NEW_CONVERSATION, SEARCH, THREAD, TIMELINE } from './labels'

// Locators and actions on the Workspace, by role and text as the user sees them (ADR-060 D3).

// The h1 on top of the sidebar: the organization's name once a profile is saved, "Tayet" without one (ADR-118
// Proposto dec. 7; K2). The stack is shared and a saved profile cannot be taken back (the `org` gate and
// org-brand.spec.ts save one), so the app-ready heading is matched by place, not by name.
export const title = (page: Page) => page.locator('.sidebar__brand').getByRole('heading', { level: 1 })

// The tab title (ADR-073 dec. 7, N1): the count of what notifies, then the name the sidebar shows on the same
// page. `count` 0 is the bare name; 'some' is any count.
export async function expectTabTitle(page: Page, count: number | 'some'): Promise<void> {
  await expect
    .poll(async () => {
      // Read even while the list is hidden (the narrow stack on a conversation): the h1 is still the page's name.
      const name = ((await page.locator('.sidebar__brand h1').textContent()) ?? '').trim()
      const tab = await page.title()
      const ok = count === 'some' ? new RegExp(`^\\(\\d+\\) ${escapeRegExp(name)}$`).test(tab) : tab === (count === 0 ? name : `(${count}) ${name}`)
      return ok ? 'ok' : `tab "${tab}", name "${name}", count ${count}`
    })
    .toBe('ok')
}
export const messages = (page: Page) => page.getByRole('log', { name: TIMELINE.log })
export const conversations = (page: Page) => page.getByRole('navigation', { name: LIST.nav })
// The unread badge joins the accessible name, so the name is anchored at the start (as in channelRow).
export const orgChannel = (page: Page) =>
  conversations(page)
    .getByRole('region', { name: LIST.channels })
    .getByRole('button', { name: new RegExp(`^${escapeRegExp(LIST.orgChannel)}(\\s|$)`) })
// A DM row is named by the peer's display name (ChannelList DmRow), followed by the unread badge when
// there is one ("frank 1 unread") — so the name is anchored at the start, not matched exactly.
export const dmWith = (page: Page, peer: string) =>
  conversations(page)
    .getByRole('region', { name: LIST.dms })
    .getByRole('button', { name: new RegExp(`^${peer}(\\s|$)`) })
// A group row of "Mensagens diretas" (ChannelList GroupRow): the block's name ("Conversa em grupo, 3
// participantes"), then the other people's names as the list reads them (ordered by name, comma-separated),
// then the unread badge if any — so the name is anchored at the start.
export const groupWith = (page: Page, others: string[]) =>
  conversations(page)
    .getByRole('region', { name: LIST.dms })
    .getByRole('button', {
      name: new RegExp(`^${escapeRegExp(GROUP.block(others.length + 1))} ${escapeRegExp([...others].sort().join(', '))}(\\s|$)`),
    })
// A channel row of "Canais", by its name without the '#': a public one reads "#name", a private one
// swaps the '#' for the lock named "Canal privado" (ChannelLabel.tsx) — then the unread badge, if any.
export const channelRow = (page: Page, name: string) =>
  conversations(page)
    .getByRole('region', { name: LIST.channels })
    .getByRole('button', { name: new RegExp(`^(#|${LIST.privateMark} )${escapeRegExp(name)}(\\s|$)`) })
// The row of a message, by its text (the <article> of MessageRow).
export const row = (page: Page, text: string) => messages(page).locator('article').filter({ hasText: text })
// The main composer: TipTap's contenteditable with aria-label "Message" and no ARIA role (a
// contenteditable has no implicit one), so it is located by its accessible name, not as a textbox
// (§8.9 finding). Scoped to `main`: with the thread panel open there is a second one.
export const mainComposer = (page: Page) => page.getByRole('main').getByRole('textbox', { name: COMPOSER.editor, exact: true })

export async function send(page: Page, text: string): Promise<void> {
  await mainComposer(page).fill(text)
  await page.getByRole('main').getByRole('button', { name: COMPOSER.send }).click()
  await expect(messages(page)).toContainText(text)
}

// A DM from the known-set picker (ADR-029 dec. 3), then open it. The contact list is read when the
// dialog opens; the peer's first-login join of the org channel (ADR-045) may reach this client a moment
// later, so the dialog is reopened until the peer is in it.
// An agent's avatar is an image named "Agente" (AgentAvatar), so the picker button and the row read "Agente <name>":
// `agent` says the peer is one.
export async function startDm(page: Page, peer: string, opts: { agent?: boolean } = {}): Promise<void> {
  const dialog = page.getByRole('dialog', { name: NEW_CONVERSATION.dialog })
  const named = opts.agent ? `${AGENTS.mark} ${peer}` : peer
  const contact = dialog.getByRole('button', { name: named, exact: true })
  await expect(async () => {
    if ((await dialog.count()) > 0) await dialog.getByRole('button', { name: NEW_CONVERSATION.cancel }).click()
    await conversations(page).getByRole('button', { name: LIST.newDm }).click()
    await expect(contact).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
  await contact.click()
  await expect(contact).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: NEW_CONVERSATION.startConversation }).click()
  await expect(dialog).toHaveCount(0)
  await dmWith(page, named).click()
}

// Search (manifest workspace.md §8): ⌘K/Ctrl+K focuses the field, the term goes in, and the results
// region takes the place of the list's sections.
export const searchResults = (page: Page) => page.getByRole('region', { name: SEARCH.results })
export const threadPanel = (page: Page) => page.getByRole('complementary', { name: THREAD.panel })
// The row a search jump reached — in the timeline or in the thread — while its highlight lasts.
export const highlighted = (page: Page) => page.locator('article[data-highlight]')

export async function search(page: Page, term: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k')
  const field = page.getByRole('textbox', { name: SEARCH.field })
  await expect(field).toBeFocused()
  await field.fill(term)
  await expect(searchResults(page)).toBeVisible()
}

// The number a conversation row speaks, read from its accessible name ("cid 4 não lidas", "cid 2
// menções"; no mark, no suffix → 0). Its unread mark is the only place the number is spoken
// (ChannelList.tsx): the dot's label says the unread count, the pill's the mentions (§13 item 5).
export async function unreadOf(row: Locator): Promise<number> {
  const snapshot = await row.ariaSnapshot()
  // Up to the name's closing quote: a row whose content is bare text adds it after the name (`- button "#x 1 não
  // lida": "#x"`), and a greedy match would swallow it.
  const name = /^- button "(.*?)"(?::|$)/m.exec(snapshot)?.[1] ?? ''
  const m = LIST.unreadSuffix.exec(name) ?? LIST.mentionsSuffix.exec(name)
  return m ? Number(m[1]) : 0
}

// The line under the top blocks of the wide window (header-line, BS1/BS4): the bottom edge of the organization's
// block, of the conversation's header and, when it is on screen, of the thread's header, read in one evaluation.
// They share one value (0.5 tolerance) and each is 56 high, the border included.
export const HEADER_HEIGHT = 56
// `thread: true` requires the thread's header to be on screen; `once: true` measures a single time (no polling),
// for a moment that must not be stretched, such as while the network is offline.
export async function expectHeaderLine(page: Page, opts: { thread?: boolean; once?: boolean } = {}): Promise<void> {
  const read = () =>
    page.evaluate(() => {
      const box = (sel: string) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { bottom: r.bottom, height: r.height }
      }
      return { brand: box('.sidebar__brand'), header: box('.channel-header'), thread: box('.thread-panel__header') }
    })
  const verdict = async () => {
    const { brand, header, thread } = await read()
    if (!brand || !header) return `missing: ${JSON.stringify({ brand, header })}`
    if (opts.thread && !thread) return `missing thread header: ${JSON.stringify({ brand, header })}`
    const on = [brand, header, ...(thread ? [thread] : [])]
    const ok = on.every((b) => Math.abs(b.bottom - brand.bottom) <= 0.5 && Math.abs(b.height - HEADER_HEIGHT) <= 0.5)
    return ok ? 'ok' : JSON.stringify({ brand, header, thread })
  }
  if (opts.once) expect(await verdict()).toBe('ok')
  else await expect.poll(verdict).toBe('ok')
}

// Evidence of the header line (BS4): a PNG of the page in each theme and, in one `sweep.json` beside them, the
// heights, bottom edges and line heights of the case. Specs run in separate workers, so each case merges its own
// key into the file with a synchronous read-modify-write.
const HEADER_LINE_FOLDER = 'fidelity-results/header-line'
const HEADER_LINE_SELECTORS = [
  '.sidebar__brand',
  '.channel-header',
  '.thread-panel__header',
  '.channel-header__name',
  '.channel-header__topic',
  '.thread-panel__title',
  '.thread-panel__subtitle',
]
export async function captureHeaderLine(page: Page, name: string): Promise<void> {
  mkdirSync(HEADER_LINE_FOLDER, { recursive: true })
  const html = page.locator('html')
  const original = await html.getAttribute('data-theme')
  const facts = await page.evaluate((selectors) => {
    const one = (sel: string) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { bottom: r.bottom, height: r.height, lineHeight: getComputedStyle(el).lineHeight }
    }
    return Object.fromEntries(selectors.map((s) => [s, one(s)]))
  }, HEADER_LINE_SELECTORS)
  try {
    for (const theme of ['light', 'dark']) {
      await html.evaluate((el, dark) => {
        if (dark) el.setAttribute('data-theme', 'dark')
        else el.removeAttribute('data-theme')
      }, theme === 'dark')
      await page.screenshot({ path: `${HEADER_LINE_FOLDER}/${name}-${theme}.png` })
    }
  } finally {
    await html.evaluate((el, theme) => {
      if (theme === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', theme)
    }, original)
  }
  recordSweep(name, facts)
}

// Workers are separate processes: a directory is the lock (mkdir is atomic) and the file is replaced by rename,
// so no reader sees a half-written sweep.json and no worker overwrites another's entry.
function recordSweep(name: string, facts: unknown): void {
  const file = `${HEADER_LINE_FOLDER}/sweep.json`
  const lock = `${HEADER_LINE_FOLDER}/.sweep.lock`
  const sleep = new Int32Array(new SharedArrayBuffer(4))
  const until = Date.now() + 30_000
  for (;;) {
    try {
      mkdirSync(lock)
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > until) throw e
      Atomics.wait(sleep, 0, 0, 25)
    }
  }
  try {
    const sweep: Record<string, unknown> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    sweep[name] = facts
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(sweep, null, 2) + '\n')
    renameSync(tmp, file)
  } finally {
    rmdirSync(lock)
  }
}
