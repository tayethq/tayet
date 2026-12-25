// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Message } from '../src/acl'
import { searchableText } from '../src/acl/internal/search-index'
import { excerptOf, Timeline } from '../src/ui/components/Timeline'
import { copyTextOf } from '../src/ui/composer/copy-text'
import { previewOf } from '../src/ui/notifier'

afterEach(cleanup)

it('uses the card fallback for quotes, copying, search and notification and links it when there are no blocks', () => {
  const href = 'https://example.com'
  const text = 'See ' + href
  const message: Message = {
    id: 'message' as Message['id'], channelId: 'room' as Message['channelId'],
    author: 'agent' as Message['author'], sentAt: 100 as Message['sentAt'],
    body: { kind: 'card', text, blocks: [{ kind: 'header', text: 'Block content' }] },
    reactions: [], mine: false, mentionsMe: false,
  }
  expect(excerptOf(message.body)).toBe(text)
  expect(copyTextOf(message)).toBe(text)
  expect(searchableText(message.body)).toBe(text)
  expect(previewOf(message.body)).toBe(text)
  const { container, getByRole, queryByText, rerender } = render(<Timeline messages={[message]} usersById={{}} />)
  expect(getByRole('heading', { name: 'Block content', level: 3 })).toBeTruthy()
  expect(queryByText(text)).toBeNull()

  const fallback: Message = { ...message, body: { kind: 'card', text } }
  rerender(<Timeline messages={[fallback]} usersById={{}} />)
  expect(container.querySelector('.message__body')?.textContent).toBe(text)
  expect(getByRole('link', { name: href }).getAttribute('href')).toBe(href)
  expect(queryByText('Block content')).toBeNull()
})
