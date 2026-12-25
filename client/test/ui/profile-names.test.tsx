// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { NameInUseError, NicknameTooSoonError } from '../../src/acl'
import { ProfileEditor } from '../../src/ui/components/ProfileEditor'
import { copy, fill } from '../support/copy'

afterEach(cleanup)

it.each([false, true])('shows nickname refusals in the field and preserves the patch (narrow: %s)', async (narrow) => {
  const save = vi.fn()
    .mockRejectedValueOnce(new NameInUseError())
    .mockRejectedValueOnce(new NicknameTooSoonError(17))
    .mockRejectedValueOnce(new NicknameTooSoonError(8))
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new NameInUseError())
  const ui = render(
    <ProfileEditor narrow={narrow} onBack={() => {}} onClose={() => {}}
      onLoadProfile={async () => ({ fullName: 'Marina' })} onSaveProfile={save}
      onSaveAvatar={async () => {}} onClearAvatar={async () => {}} />,
  )
  const nickname = await ui.findByLabelText(copy.profile.nickname) as HTMLInputElement
  const pronouns = ui.getByLabelText(copy.profile.pronouns) as HTMLInputElement
  const note = ui.getByLabelText(copy.profile.note) as HTMLInputElement
  const submit = () => ui.getByRole('button', { name: copy.profile.save }) as HTMLButtonElement
  fireEvent.change(nickname, { target: { value: 'Mari' } })
  fireEvent.change(pronouns, { target: { value: 'ela/dela' } })
  fireEvent.change(note, { target: { value: 'Away' } })
  for (const message of [copy.names.inUse, ...[17, 8].map((n) => fill(copy.profile.nicknameTooSoon, { n: String(n) }))]) {
    fireEvent.click(submit())
    const alert = await ui.findByText(message)
    expect(alert.getAttribute('role')).toBe('alert')
    expect(nickname.getAttribute('aria-invalid')).toBe('true')
    expect(nickname.getAttribute('aria-describedby')).toBe(alert.id)
    expect(ui.queryByText(copy.profile.saveFailed)).toBeNull()
    expect(ui.getByText(copy.profile.nicknameHint)).toBeTruthy()
    expect(submit().disabled).toBe(false)
    expect([nickname.value, pronouns.value, note.value]).toEqual(['Mari', 'ela/dela', 'Away'])
  }
  fireEvent.click(submit())
  await ui.findByText(copy.profile.saveFailed)
  expect(ui.queryByRole('alert')).toBeNull()
  fireEvent.click(submit())
  await ui.findByText(copy.names.inUse)
  fireEvent.change(nickname, { target: { value: 'Other' } })
  expect(ui.queryByRole('alert')).toBeNull()
})
