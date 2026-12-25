// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { NameInUseError } from '../../src/acl'
import { NewConversationDialog } from '../../src/ui/components/NewConversationDialog'
import { copy } from '../support/copy'

afterEach(cleanup)

it.each([false, true])('shows and clears the channel name error (narrow: %s)', async (narrow) => {
  const submit = vi.fn()
    .mockRejectedValueOnce(new NameInUseError())
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new NameInUseError())
  const close = vi.fn()
  const ui = render(
    <NewConversationDialog narrow={narrow} initialMode="channel" onCreateChannel={submit} onClose={close}
      onOpenDirectMessage={async () => {}} onOpenGroupConversation={async () => {}} loadKnownContacts={async () => []} />,
  )
  const input = ui.getByLabelText(copy.newConversation.name)
  const save = () => fireEvent.click(ui.getByRole('button', { name: copy.newConversation.createChannel }))
  fireEvent.change(input, { target: { value: 'Existing' } })
  save()
  const alert = await ui.findByRole('alert')
  expect(alert.textContent).toBe(copy.names.inUse)
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(input.getAttribute('aria-describedby')).toBe(alert.id)
  expect(ui.queryByText(copy.newConversation.failed)).toBeNull()
  expect(close).not.toHaveBeenCalled()
  save()
  await ui.findByText(copy.newConversation.failed)
  expect(ui.queryByText(copy.names.inUse)).toBeNull()
  save()
  await ui.findByText(copy.names.inUse)
  fireEvent.change(input, { target: { value: 'Another' } })
  expect(ui.queryByText(copy.names.inUse)).toBeNull()
  expect(input.getAttribute('aria-describedby')).toBeNull()
})
