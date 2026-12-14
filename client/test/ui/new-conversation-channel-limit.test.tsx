// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { NewConversationDialog } from '../../src/ui/components/NewConversationDialog'
import { CHANNEL_CREATE_MAX_MEMBERS } from '../../src/acl'
import type { NewChannel, User, UserId } from '../../src/acl'
import { copy, fill } from '../support/copy'

// PLANO-CAPACIDADE §8.5 (BG2, BG6): a channel is created with at most CHANNEL_CREATE_MAX_MEMBERS people, in
// both modes of the dialog. At the limit the rest disable, like the group's limit, and a plain line says the
// limit and that the rest are added later from the channel's panel; undoing one re-enables.

const uid = (s: string): UserId => s as unknown as UserId
const people: User[] = Array.from({ length: CHANNEL_CREATE_MAX_MEMBERS + 2 }, (_, i) => ({
  id: uid(`@p${i}:tayet.local`),
  displayName: `Pessoa ${String(i).padStart(3, '0')}`,
  kind: 'member',
}))
const limitText = fill(copy.newConversation.channelLimit, { n: String(CHANNEL_CREATE_MAX_MEMBERS) })

function setup(narrow: boolean, onCreateChannel: (input: NewChannel) => Promise<void>) {
  return render(
    <NewConversationDialog
      onCreateChannel={onCreateChannel}
      onOpenDirectMessage={() => Promise.resolve()}
      onOpenGroupConversation={() => Promise.resolve()}
      loadKnownContacts={() => Promise.resolve(people)}
      onClose={() => {}}
      initialMode="channel"
      narrow={narrow}
    />,
  )
}

afterEach(cleanup)

describe(`"Nova conversa", channel mode: at ${CHANNEL_CREATE_MAX_MEMBERS} people (PLANO-CAPACIDADE §8.5)`, () => {
  it('wide: the suggestions disable, the limit line shows, and the channel is created with that many', async () => {
    const onCreateChannel = vi.fn((_input: NewChannel) => Promise.resolve())
    const r = setup(false, onCreateChannel)
    const suggestion = (u: User) =>
      r.queryByRole('button', { name: fill(copy.newConversation.suggestPerson, { name: u.displayName }) }) as HTMLButtonElement | null
    await waitFor(() => expect(suggestion(people[0]!)).toBeTruthy())
    for (const u of people.slice(0, CHANNEL_CREATE_MAX_MEMBERS - 1)) fireEvent.click(suggestion(u)!)
    expect(r.queryByText(limitText)).toBeNull()
    expect(suggestion(people[CHANNEL_CREATE_MAX_MEMBERS]!)!.disabled).toBe(false)

    fireEvent.click(suggestion(people[CHANNEL_CREATE_MAX_MEMBERS - 1]!)!)
    expect(r.getByText(limitText)).toBeTruthy()
    // Plain text: no live region of its own.
    expect(r.getByText(limitText).getAttribute('role')).toBeNull()
    for (const u of people.slice(CHANNEL_CREATE_MAX_MEMBERS)) expect(suggestion(u)!.disabled).toBe(true)

    fireEvent.change(r.container.querySelector('#compose-name')!, { target: { value: 'obra' } })
    fireEvent.click(r.getByRole('button', { name: copy.newConversation.createChannel }))
    await waitFor(() => expect(onCreateChannel).toHaveBeenCalledTimes(1))
    expect(onCreateChannel.mock.calls[0]?.[0].members).toHaveLength(CHANNEL_CREATE_MAX_MEMBERS)

    // Undoing one re-enables the rest and the line goes.
    fireEvent.click(r.getByRole('button', { name: fill(copy.newConversation.removePerson, { name: people[0]!.displayName }) }))
    expect(r.queryByText(limitText)).toBeNull()
    for (const u of people.slice(CHANNEL_CREATE_MAX_MEMBERS)) expect(suggestion(u)!.disabled).toBe(false)
  })

  it('narrow: the unselected rows disable, the selected stay live, and the limit line shows', async () => {
    const r = setup(true, () => Promise.resolve())
    const screen = () => r.container.querySelector<HTMLElement>('.compose-screen')!
    const rowOf = (u: User): HTMLButtonElement =>
      [...screen().querySelectorAll<HTMLButtonElement>('.compose-dialog__picker-option')].find(
        (b) => b.querySelector('.compose-dialog__option-name')?.textContent === u.displayName,
      )!
    await waitFor(() => expect(rowOf(people[0]!)).toBeTruthy())
    for (const u of people.slice(0, CHANNEL_CREATE_MAX_MEMBERS - 1)) fireEvent.click(rowOf(u))
    expect(within(screen()).queryByText(limitText)).toBeNull()
    expect(rowOf(people[CHANNEL_CREATE_MAX_MEMBERS]!).disabled).toBe(false)

    fireEvent.click(rowOf(people[CHANNEL_CREATE_MAX_MEMBERS - 1]!))
    expect(within(screen()).getByText(limitText)).toBeTruthy()
    for (const u of people.slice(CHANNEL_CREATE_MAX_MEMBERS)) expect(rowOf(u).disabled).toBe(true)
    for (const u of people.slice(0, CHANNEL_CREATE_MAX_MEMBERS)) expect(rowOf(u).disabled).toBe(false)

    fireEvent.click(rowOf(people[0]!))
    expect(within(screen()).queryByText(limitText)).toBeNull()
    expect(rowOf(people[CHANNEL_CREATE_MAX_MEMBERS]!).disabled).toBe(false)
  })
})
