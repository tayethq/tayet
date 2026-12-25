// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, within } from '@testing-library/react'
import { Timeline, answerersLine } from '../../src/ui/components/Timeline'
import { ThreadPanel } from '../../src/ui/components/ThreadPanel'
import type { Message, MessageBody, MessageId, ChannelId, User, UserId } from '../../src/acl'
import { applyLocale } from '../../src/ui/i18n/locale'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'

// ADR-121 dec. 9 (Proposto), workspace.md §41: a card that names who may answer it, on screen. The line of
// names (a pure function: order, the cap of three, the names not resolved, one list format, the phrase),
// the options of a viewer outside the list (aria-disabled, focusable, described by the line, a click that
// answers nothing), the named viewer's active options and "você", where the line sits in each state, and
// the card with no list unchanged.

const uid = (s: string): UserId => s as unknown as UserId
const mid = (s: string): MessageId => s as unknown as MessageId
const cid = (s: string): ChannelId => s as unknown as ChannelId
const tms = (n: number) => n as unknown as Message['sentAt']

const person = (id: string, displayName: string): User => ({ id: uid(`@${id}:tayet.local`), displayName, kind: 'member' })
const AGENT: User = { id: uid('@a-abcdefghijkl:tayet.local'), displayName: 'Publicação', kind: 'agent', agentColor: 'ardosia' }
const ME = person('me', 'Marina')
const RAFA = person('rafa', 'Rafael Souza')
const HELENA = person('helena', 'Helena Dias')
const BRUNA = person('bruna', 'Bruna Lima')
const EXTRA = [person('e1', 'Ana Prado'), person('e2', 'Caio Reis'), person('e3', 'Davi Melo'), person('e4', 'Eva Lins')]
const GONE = uid('@gone:tayet.local')
const GONE2 = uid('@gone2:tayet.local')
const usersById: Record<string, User> = Object.fromEntries([AGENT, ME, RAFA, HELENA, BRUNA, ...EXTRA].map((u) => [u.id, u]))

type Approval = Extract<MessageBody, { kind: 'approval' }>
const OPTIONS: Approval['options'] = [
  { id: 'approve', label: 'Aprovar', style: 'primary' },
  { id: 'reject', label: 'Recusar', style: 'danger' },
  { id: 'later', label: 'Depois' },
]
const card = (state: Approval['state'], answerers?: UserId[]): Message => ({
  id: mid('$card'),
  channelId: cid('!r:tayet.local'),
  author: AGENT.id,
  body: { kind: 'approval', text: 'Publicar o layout novo?', options: OPTIONS, state, ...(answerers && { answerers }) },
  sentAt: tms(Date.now() - 60_000),
  reactions: [],
  mine: false,
  mentionsMe: false,
})

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
})

const mount = (m: Message, onAnswer?: (message: Message, option: string) => void) =>
  render(<Timeline messages={[m]} usersById={usersById} selfId={ME.id} onAnswer={onAnswer} />)
const group = (r: ReturnType<typeof mount>) => r.getByRole('group', { name: copy.approval.title })
const options = (g: HTMLElement) => [...g.querySelectorAll<HTMLButtonElement>('.approval__options > button')]
const who = (g: HTMLElement) => g.querySelector<HTMLElement>('.approval__who')

describe('the line of names — the manifest’s cases (§41.3), verbatim', () => {
  const line = (answerers: UserId[], self: UserId | undefined = ME.id) => answerersLine(answerers, self, usersById)

  it('pt-BR', () => {
    applyLocale('pt-BR')
    expect(line([RAFA.id, HELENA.id])).toBe('Só Rafael Souza e Helena Dias podem responder')
    expect(line([RAFA.id, ME.id])).toBe('Só você e Rafael Souza podem responder')
    expect(line([RAFA.id, HELENA.id, BRUNA.id, ...EXTRA.map((u) => u.id)])).toBe('Só Rafael Souza, Helena Dias, Bruna Lima e mais 4 podem responder')
    expect(line([ME.id])).toBe('Só você pode responder')
    expect(line([RAFA.id])).toBe('Só Rafael Souza pode responder')
    expect(line([GONE, GONE2])).toBe('Só quem foi nomeado pode responder')
  })

  it('pt-BR, the further cases: a name not resolved counts in "mais {n}"; "você" counts among the three', () => {
    applyLocale('pt-BR')
    expect(line([GONE, ME.id])).toBe('Só você e mais 1 podem responder')
    expect(line([GONE, RAFA.id])).toBe('Só Rafael Souza e mais 1 podem responder')
    expect(line([RAFA.id, HELENA.id, ME.id, BRUNA.id])).toBe('Só você, Rafael Souza, Helena Dias e mais 1 podem responder')
    // A viewer with no account of their own on the page reads it from outside.
    expect(line([RAFA.id], undefined)).toBe('Só Rafael Souza pode responder')
  })

  it('en: what Intl.ListFormat gives, unadjusted', () => {
    applyLocale('en')
    expect(line([RAFA.id, HELENA.id])).toBe('Only Rafael Souza and Helena Dias can answer')
    expect(line([RAFA.id, ME.id])).toBe('Only you and Rafael Souza can answer')
    expect(line([RAFA.id, HELENA.id, BRUNA.id, ...EXTRA.map((u) => u.id)])).toBe('Only Rafael Souza, Helena Dias, Bruna Lima, and 4 more can answer')
    expect(line([ME.id])).toBe('Only you can answer')
    expect(line([RAFA.id])).toBe('Only Rafael Souza can answer')
    expect(line([GONE, GONE2])).toBe('Only the people named can answer')
    expect(line([GONE, ME.id])).toBe('Only you and 1 more can answer')
    expect(line([GONE, RAFA.id])).toBe('Only Rafael Souza and 1 more can answer')
    expect(line([RAFA.id, HELENA.id, ME.id, BRUNA.id])).toBe('Only you, Rafael Souza, Helena Dias, and 1 more can answer')
  })
})

describe('a single-answer card with a list', () => {
  it('outside the list: the same options, aria-disabled, focusable, described by the line; a click answers nothing', () => {
    const onAnswer = vi.fn()
    const r = mount(card({ kind: 'open' }, [RAFA.id, HELENA.id]), onAnswer)
    const g = group(r)
    const line = who(g)!
    expect(line.textContent).toBe(fill(copy.approval.whoMany, { names: 'Rafael Souza e Helena Dias' }))
    expect(options(g).map((b) => b.textContent)).toEqual(['Aprovar', 'Recusar', 'Depois'])
    expect(options(g).map((b) => b.getAttribute('data-variant'))).toEqual(['fill', 'danger', 'secondary'])
    for (const b of options(g)) {
      expect(b.getAttribute('aria-disabled')).toBe('true')
      expect(b.disabled).toBe(false)
      expect(b.getAttribute('aria-describedby')).toBe(line.id)
      b.focus()
      expect(document.activeElement).toBe(b)
      fireEvent.click(b)
      // The focus stays on the option: the click does not move it to the group.
      expect(document.activeElement).toBe(b)
    }
    expect(onAnswer).not.toHaveBeenCalled()
    expect(g.querySelector('.approval__slot')?.getAttribute('aria-live')).toBeNull()
    expect(line.parentElement).toBe(g.querySelector('.approval__slot'))
    expect(line.previousElementSibling).toBe(g.querySelector('.approval__options'))
    expect(findProtocolLeaksInText(r.container.innerHTML)).toEqual([])
  })

  it('named: the options active, no description, "Só você pode responder"; a click answers', () => {
    const onAnswer = vi.fn()
    const m = card({ kind: 'open' }, [ME.id])
    const g = group(mount(m, onAnswer))
    expect(who(g)?.textContent).toBe(copy.approval.whoSelf)
    for (const b of options(g)) {
      expect(b.hasAttribute('aria-disabled')).toBe(false)
      expect(b.hasAttribute('aria-describedby')).toBe(false)
      expect(b.disabled).toBe(false)
    }
    fireEvent.click(options(g)[0]!)
    expect(onAnswer).toHaveBeenCalledWith(m, 'approve')
  })

  it('sending and not sent: the line under that footer', () => {
    for (const state of [{ kind: 'sending', option: 'approve' }, { kind: 'failed', option: 'approve' }] as const) {
      const g = group(mount(card(state, [ME.id, RAFA.id]), () => {}))
      expect(who(g)?.textContent).toBe(fill(copy.approval.whoMany, { names: 'você e Rafael Souza' }))
      expect(who(g)?.parentElement).toBe(g.querySelector('.approval__slot'))
      expect(who(g)?.previousElementSibling).toBe(g.querySelector('.approval__footer'))
      cleanup()
    }
  })

  it('answered or closed: the usual footer, no line', () => {
    for (const state of [{ kind: 'answered', by: RAFA.id, at: tms(Date.now()), option: 'approve' }, { kind: 'closed' }] as const) {
      const g = group(mount(card(state, [RAFA.id]), () => {}))
      expect(who(g)).toBeNull()
      expect(options(g)).toHaveLength(0)
      cleanup()
    }
  })

  it('without the answer verb: plainly disabled, as on any card', () => {
    const g = group(mount(card({ kind: 'open' }, [RAFA.id])))
    for (const b of options(g)) {
      expect(b.disabled).toBe(true)
      expect(b.hasAttribute('aria-disabled')).toBe(false)
    }
  })

  it('a card with no list: no line, no aria-disabled, no new class', () => {
    const r = mount(card({ kind: 'open' }), () => {})
    const g = group(r)
    expect(who(g)).toBeNull()
    expect(r.container.querySelector('[aria-disabled], [aria-describedby]')).toBeNull()
  })
})

describe('a card of several answers with a list (§41.1 item 7)', () => {
  const multi = (answers: Extract<Approval['state'], { kind: 'multi' }>['answers'], over = {}) => ({ kind: 'multi' as const, needed: 2, answers, closed: false, ...over })
  const rafa = { by: RAFA.id, at: tms(Date.now()), option: 'approve' }

  it('outside, with an answer counted: options disabled, then the line, the answers, the counter', () => {
    const onAnswer = vi.fn()
    const g = group(mount(card(multi([rafa]), [RAFA.id, HELENA.id]), onAnswer))
    const order = [...g.querySelector('.approval__multi')!.children].map((el) => el.className)
    expect(order).toEqual(['approval__options', 'approval__who', 'approval__answers', 'approval__count'])
    for (const b of options(g)) {
      expect(b.getAttribute('aria-disabled')).toBe('true')
      expect(b.getAttribute('aria-describedby')).toBe(who(g)!.id)
      fireEvent.click(b)
    }
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it('named and already answered: the line in the options’ place, above the answers', () => {
    const mine = { by: ME.id, at: tms(Date.now()), option: 'approve' }
    const g = group(mount(card(multi([mine]), [ME.id, RAFA.id]), () => {}))
    const order = [...g.querySelector('.approval__multi')!.children].map((el) => el.className)
    expect(order).toEqual(['approval__who', 'approval__answers', 'approval__count'])
    expect(who(g)?.textContent).toBe(fill(copy.approval.whoMany, { names: 'você e Rafael Souza' }))
  })

  it('named and not answered: the options active', () => {
    const g = group(mount(card(multi([rafa]), [ME.id, RAFA.id]), () => {}))
    expect(options(g).every((b) => !b.hasAttribute('aria-disabled'))).toBe(true)
  })

  it('complete or closed: no line', () => {
    const mine = { by: ME.id, at: tms(Date.now()), option: 'approve' }
    for (const state of [multi([rafa, mine]), multi([rafa], { closed: true })]) {
      const g = group(mount(card(state, [ME.id, RAFA.id]), () => {}))
      expect(who(g)).toBeNull()
      cleanup()
    }
  })
})

describe('the thread', () => {
  it('the same card at the panel’s width: the disabled options and the line', () => {
    const root = card({ kind: 'open' }, [RAFA.id])
    const { container } = render(
      <ThreadPanel root={root} messages={[]} usersById={usersById} selfId={ME.id} onClose={() => {}} onSend={() => {}} onAnswer={() => {}} />,
    )
    const c = container.querySelector<HTMLElement>('.thread-panel .approval')!
    expect(within(c).getByText(fill(copy.approval.whoOne, { name: 'Rafael Souza' }))).toBeTruthy()
    expect(options(c).every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true)
  })
})
