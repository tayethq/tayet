// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { Message, MessageBody, UserId } from '../../src/acl'
import { Timeline, timeOf } from '../../src/ui/components/Timeline'
import { en } from '../../src/ui/i18n/en'
import { applyLocale } from '../../src/ui/i18n/locale'
import { copy, fill } from '../support/copy'

type State = Extract<MessageBody, { kind: 'approval' }>['state']
const me = 'me' as UserId
const other = 'other' as UserId
const at = new Date(2026, 11, 20, 9, 28).getTime() as Message['sentAt']
const answer = { by: other, at, option: 'ok' }
const mount = (state: State, answerers?: UserId[], formReply = false) => {
  const message: Message = {
    id: 'card' as Message['id'], channelId: 'channel' as Message['channelId'], author: 'agent' as UserId,
    sentAt: (at - 86_400_000) as Message['sentAt'], reactions: [], mine: false, mentionsMe: false,
    body: { kind: 'approval', text: 'Request', options: [{ id: 'ok', label: 'OK' }], state, answerers, changedAt: at },
    ...(formReply && { formReply: answer }),
  }
  const { container } = render(<Timeline messages={[message]} usersById={{}} selfId={me} onAnswer={() => {}} />)
  return container.querySelector('.approval')!
}
const changed = (card: Element) => card.querySelector('.approval__changed')

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
})

it.each([
  [{ kind: 'open' }, true],
  [{ kind: 'sending', option: 'ok' }, true],
  [{ kind: 'failed', option: 'ok' }, true],
  [{ kind: 'answered', ...answer }, false],
  [{ kind: 'closed' }, false],
] satisfies Array<[State, boolean]>)('shows the single-answer line in the states that still take answers (%j)', (state, show) => {
  const card = mount(state, [other], true)
  expect(Boolean(changed(card))).toBe(show)
  if (show) expect(changed(card)?.previousElementSibling?.className).toBe('approval__who')
})

it.each([['pt-BR', copy], ['en', en]] as const)('renders just hour and minute in %s under the options, before the form reply', (locale, catalog) => {
  applyLocale(locale)
  const card = mount({ kind: 'open' }, undefined, true)
  const line = changed(card)
  expect(line?.textContent).toBe(fill(catalog.approval.changed, { time: timeOf(at) }))
  expect(line?.previousElementSibling?.className).toBe('approval__options')
  expect(line?.nextElementSibling?.className).toBe('approval__form-reply')
})

const multi = (answers = [answer], closed = false): State => ({ kind: 'multi', needed: 2, answers, closed })

it.each([false, true])('keeps the multi-answer order and accessibility (named: %s)', (named) => {
  const card = mount(multi(), named ? [other] : undefined, true)
  const footer = card.querySelector('.approval__multi')!
  expect([...footer.children].map((el) => el.className)).toEqual([
    'approval__options', ...(named ? ['approval__who'] : []), 'approval__changed', 'approval__answers', 'approval__count',
  ])
  expect(footer.nextElementSibling?.className).toBe('approval__form-reply')
  const line = changed(card)!
  const button = footer.querySelector('button')!
  expect(button.getAttribute('aria-describedby')).toBe(named ? footer.querySelector('.approval__who')!.id : null)
  const slot = card.querySelector('.approval__slot')!
  if (!named) {
    fireEvent.click(button)
    expect(slot.getAttribute('aria-live')).toBe('polite')
  }
  expect(line.hasAttribute('aria-live')).toBe(false)
  expect(line.hasAttribute('role')).toBe(false)
})

it.each([undefined, [me, other]])('keeps the mark for a viewer who already answered an incomplete request (%j)', (answerers) => {
  const card = mount(multi([{ ...answer, by: me }]), answerers)
  expect(changed(card)?.nextElementSibling?.className).toBe('approval__answers')
})

it.each([multi([answer, { ...answer, by: me }]), multi([answer], true)])('hides the mark after quorum or close (%j)', (state) => {
  expect(changed(mount(state, [me, other]))).toBeNull()
})
