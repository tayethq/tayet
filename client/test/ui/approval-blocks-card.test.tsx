// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import type { CardBlock, Message, MessageBody, UserId } from '../../src/acl'
import { ApprovalCard } from '../../src/ui/components/Timeline'
import { AwaitingScreen } from '../../src/ui/components/AwaitingScreen'
import { copy, fill } from '../support/copy'

type Approval = Extract<MessageBody, { kind: 'approval' }>
const self = 'marina' as UserId
const at = Date.now() as Message['sentAt']
const title = 'Publicar a versão nova?'
const blocks: CardBlock[] = [
  { kind: 'header', text: title },
  { kind: 'container', title: 'Detalhes', collapsible: true, collapsed: true,
    blocks: [{ kind: 'section', text: { text: 'Publicar pela manhã' } }] },
]
const body: Approval = {
  kind: 'approval', text: 'Resumo alternativo', blocks, changedAt: at,
  answerers: [self], state: { kind: 'open' }, options: [{ id: 'publish', label: 'Publicar' }],
}
const props = { selfId: self, usersById: {}, formReply: { by: self, at } }
const name = fill(copy.approval.titled, { title })

afterEach(cleanup)

it.each([body.state, { kind: 'multi', needed: 2, closed: false, answers: [] }] satisfies Approval['state'][])(
  'draws the blocks first and places the form reply last (%j)', (state) => {
    const r = render(<ApprovalCard {...props} body={{ ...body, state }} />)
    const card = r.getByRole('group', { name })
    expect(within(card).getByRole('heading', { name: title, level: 3 })).toBeTruthy()
    expect(r.queryByText(body.text)).toBeNull()
    const slot = card.querySelector('.approval__slot--blocks')!
    expect(slot.previousElementSibling?.className).toBe('card__approval-blocks')
    expect(slot.previousElementSibling?.getAttribute('aria-live')).toBe('off')
    expect(slot.closest('[aria-live="off"]')).toBeNull()
    const footer = state.kind === 'multi' ? slot.firstElementChild! : slot
    const expected = ['approval__options', 'approval__who', 'approval__changed',
      state.kind === 'multi' ? 'approval__count' : 'approval__form-reply']
    expect(Array.from(footer.children, (child) => child.className)).toEqual(expected)
    expect(slot.lastElementChild?.className).toBe('approval__form-reply')
  },
)

it('adds aria-live after insertion, keeps the slot polite on answer and preserves the open container', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const observer = new MutationObserver(() => {})
  observer.observe(host, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['aria-live'] })
  const onAnswer = vi.fn()
  const r = render(<ApprovalCard {...props} body={body} onAnswer={onAnswer} />, { container: host })
  const card = r.getByRole('group', { name })
  const wrapper = card.querySelector('.card__approval-blocks')
  expect(observer.takeRecords().some((record) => record.target === wrapper && record.oldValue === null)).toBe(true)
  observer.disconnect()
  const toggle = () => r.getByRole('button', { name: 'Detalhes' })
  fireEvent.click(toggle())
  fireEvent.click(r.getByRole('button', { name: 'Publicar' }))
  expect(onAnswer).toHaveBeenCalledWith('publish')
  expect(document.activeElement).toBe(card)
  expect(card.querySelector('.approval__slot')?.getAttribute('aria-live')).toBe('polite')
  r.rerender(<ApprovalCard {...props} body={{ ...body, state: { kind: 'answered', by: self, at, option: 'publish' } }} />)
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(toggle())
  expect(r.queryByText('Publicar pela manhã')).toBeNull()
})

it.each([undefined, [...blocks, { kind: 'unknown' } as unknown as CardBlock]])(
  'uses the original fallback and slot styling without drawable blocks (%j)', (fallbackBlocks) => {
    const r = render(<ApprovalCard {...props} body={{ ...body, blocks: fallbackBlocks }} />)
    expect(r.getByRole('group', { name: copy.approval.title }).querySelector('.approval__slot--blocks')).toBeNull()
    expect(r.getByText(body.text)).toBeTruthy()
    expect(r.queryByText(title)).toBeNull()
  },
)

it('draws a plan before the Tayet area, and a done step still opens after the answer', () => {
  const plan: CardBlock = { kind: 'plan', title: 'Etapas', tasks: [
    { id: 'a', title: 'Rodar os testes', status: 'done', details: { text: '214 passaram, 3 repetidos.' } },
    { id: 'b', title: 'Publicar para todos', status: 'pending' },
  ] }
  const empty: CardBlock = { kind: 'plan', title: 'Sem etapas', tasks: [] }
  const withPlan = { ...body, blocks: [blocks[0]!, plan, empty] }
  const r = render(<ApprovalCard {...props} body={withPlan} />)
  const card = r.getByRole('group', { name })
  expect(r.queryByText(body.text)).toBeNull()
  const wrapper = card.querySelector('.card__approval-blocks')!
  expect(wrapper.nextElementSibling?.className).toContain('approval__slot--blocks')
  expect(Array.from(wrapper.querySelectorAll('.card__plan'), (el) => el.querySelector('h4')?.textContent)).toEqual(['Etapas', 'Sem etapas'])
  expect(wrapper.querySelectorAll('.card__plan')[1]!.textContent).toBe('Sem etapas')
  r.rerender(<ApprovalCard {...props} body={{ ...withPlan, state: { kind: 'answered', by: self, at, option: 'publish' } }} />)
  const step = within(card).getByText('Rodar os testes').closest('button')!
  expect(step.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(step)
  expect(within(card).getByText('214 passaram, 3 repetidos.')).toBeTruthy()
  fireEvent.click(step)
  expect(within(card).queryByText('214 passaram, 3 repetidos.')).toBeNull()
})

it('renders the same blocks after the origin in Aguardando você', () => {
  const channel = 'channel' as Message['channelId']
  const message: Message = {
    id: 'approval' as Message['id'], channelId: channel, author: self, body, sentAt: at,
    reactions: [], mine: false, mentionsMe: false,
  }
  const r = render(<AwaitingScreen shown={[{ message, channel }]} channels={[]} usersById={{}}
    onPick={() => {}} onBack={() => {}} covered={false} />)
  expect(r.getByRole('region', { name: copy.awaiting.title })).toBeTruthy()
  const card = r.getByRole('group', { name })
  expect(card.firstElementChild?.className).toBe('awaiting-origin')
  fireEvent.click(within(card).getByRole('button', { name: 'Detalhes' }))
  expect(within(card).getByText('Publicar pela manhã')).toBeTruthy()
})
