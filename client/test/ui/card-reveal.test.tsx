// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { CardBlock, Message, MessageBody, User, UserId } from '../../src/acl'
import { ThreadPanel } from '../../src/ui/components/ThreadPanel'
import { AwaitingScreen } from '../../src/ui/components/AwaitingScreen'
import { copy, fill } from '../support/copy'

// TP3: after "Ver menos", the thread and Aguardando você bring the button back with the smallest scroll of
// their own box. Neither holds the list, so only the reveal runs there. jsdom has no layout: rects are stubbed.

type Task = Extract<CardBlock, { kind: 'task' }>['task']
const self = 'marina' as UserId
const agent: User = { id: 'agent' as User['id'], displayName: 'Relatório', kind: 'agent' }
const at = Date.now() as Message['sentAt']
const tasks: Task[] = [
  ...Array.from({ length: 9 }, (_, i): Task => ({ id: `c${i}`, title: `Concluída ${i}`, status: 'done' })),
  { id: 'run', title: 'Preparar a produção', status: 'running' },
  ...Array.from({ length: 9 }, (_, i): Task => ({ id: `p${i}`, title: `Pendente ${i}`, status: 'pending' })),
]
const body: Extract<MessageBody, { kind: 'approval' }> = {
  kind: 'approval', text: 'Resumo alternativo', answerers: [self], state: { kind: 'open' },
  options: [{ id: 'ok', label: 'Prosseguir' }],
  blocks: [{ kind: 'header', text: 'Publicar a versão 2.4?' }, { kind: 'plan', title: 'Etapas', tasks }],
}
const message = (id: string, extra: Partial<Message> = {}): Message => ({
  id: id as Message['id'], channelId: 'channel' as Message['channelId'], author: agent.id, body, sentAt: at,
  reactions: [], mine: false, mentionsMe: false, ...extra,
})

afterEach(cleanup)

function scenario(container: HTMLElement, selector: string) {
  const scroller = container.querySelector<HTMLElement>(selector)!
  const writes: number[] = []
  let top = 500
  Object.defineProperties(scroller, {
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { writes.push(value); top = value } },
    clientHeight: { configurable: true, get: () => 300 },
  })
  scroller.getBoundingClientRect = () => ({ top: 200, bottom: 500 }) as DOMRect
  const button = Array.from(scroller.querySelectorAll('button')).find((el) => el.textContent === fill(copy.card.planAll, { n: 19 }))!
  const place = (buttonTop: number) => {
    button.getBoundingClientRect = () => ({ top: buttonTop, bottom: buttonTop + 28 }) as DOMRect
  }
  return { writes, button, place }
}

const surfaces = [
  ['.thread-panel__replies', () => render(<ThreadPanel root={message('$root', { body: { kind: 'text', text: 'Raiz' } })}
    messages={[message('$ask', { threadParent: '$root' as Message['id'] })]} usersById={{ [agent.id]: agent }}
    onClose={() => {}} onSend={() => {}} />)],
  ['.awaiting-screen__body', () => render(<AwaitingScreen shown={[{ message: message('$ask'), channel: 'channel' as Message['channelId'] }]}
    channels={[]} usersById={{ [agent.id]: agent }} onPick={() => {}} onBack={() => {}} covered={false} />)],
] as const

it.each(surfaces)('moves only %s by the minimal delta after Ver menos, and keeps the focus', (selector, mount) => {
  const r = mount()
  const { writes, button, place } = scenario(r.container, selector)
  button.focus()
  fireEvent.click(button)
  expect(button.textContent).toBe(copy.card.planLess)
  expect(writes).toEqual([])
  place(250)
  fireEvent.click(button)
  expect(writes).toEqual([])
  fireEvent.click(button)
  place(150)
  fireEvent.click(button)
  expect(writes).toEqual([500 - (200 - 150)])
  place(600)
  fireEvent.click(button)
  fireEvent.click(button)
  expect(writes).toEqual([450, 450 + (628 - 500)])
  expect(document.activeElement).toBe(button)
})
