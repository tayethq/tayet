// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { AdminGroupDialog, filterHandle, handleFromName } from '../../src/ui/components/AdminGroupDialog'
import { MentionGroupDraftError, MentionGroupHandleTakenError, OrgAccessDeniedError, PeopleUnavailableError } from '../../src/acl'
import type { MentionGroup, MentionGroupId, Person, UserId } from '../../src/acl'
import { copy } from '../support/copy'

afterEach(cleanup)

function person(name: string, kind: Person['user']['kind'] = 'member', pending = false): Person {
  return { user: { id: name as UserId, displayName: name, kind }, pending, self: false }
}
const ana = person('Ana')
const bia = person('Bia')
const eli = person('Eli')
const saved: MentionGroup = {
  id: 'saved' as MentionGroupId, name: 'Plantão', handle: 'plantao', description: null,
  members: [bia.user.id, ana.user.id], active: true,
}
function mount(overrides: Partial<ComponentProps<typeof AdminGroupDialog>> = {}) {
  const props = {
    mode: { kind: 'create' } as const, people: [eli, bia, ana], groups: [saved],
    onSave: vi.fn(async () => {}), onClose: vi.fn(),
    ...overrides,
  }
  return { ...render(<AdminGroupDialog {...props} />), props }
}
const name = () => screen.getByLabelText<HTMLInputElement>(copy.admin.groupName)
const handle = () => screen.getByLabelText<HTMLInputElement>(copy.admin.groupHandle)
const description = () => screen.getByLabelText<HTMLInputElement>(copy.admin.groupDescription)
const picker = () => screen.getByRole<HTMLInputElement>('combobox', { name: copy.admin.groupMembersLabel })
const submit = (label: string = copy.admin.groupCreate) => screen.getByRole<HTMLButtonElement>('button', { name: label })
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })
const remove = (personName: string) => screen.getByRole('button', { name: `Remover ${personName}` })
function openPicker() {
  fireEvent.click(picker())
  return within(screen.getByRole('listbox', { name: copy.admin.transferPeople }))
}
function pick(personName: string) {
  fireEvent.mouseDown(openPicker().getByRole('option', { name: personName }))
}
function fillDraft() {
  change(name(), 'Gestão')
  pick('Ana')
}

describe('group handles', () => {
  it.each([
    ['Liderança & Gestão', 'lideranca-gestao'], ['Campanha 2025', 'campanha-2025'],
    ['  Backend  ', 'backend'], ['Ação!', 'acao'], ['日本', ''],
    ['a'.repeat(40), 'a'.repeat(30)], ['a'.repeat(29) + ' B', 'a'.repeat(29)],
  ])('derives the handle for %s', (input, output) => {
    expect(handleFromName(input)).toBe(output)
  })

  it('filters typing and pasting through the same path', () => {
    expect(filterHandle('@Ab_cÁ-9')).toBe('abc-9')
    mount()
    change(name(), 'Ação')
    expect(handle().value).toBe('acao')
    change(name(), 'Gestão')
    expect(handle().value).toBe('gestao')
    change(handle(), '@Ab_cÁ-9' + 'X'.repeat(31))
    expect(handle().value).toBe('abc-9' + 'x'.repeat(25))
    change(name(), 'Algo novo')
    expect(handle().value).toBe('abc-9' + 'x'.repeat(25))
  })

  it('preserves the saved handle while editing and allows the group to use its own handle', () => {
    mount({ mode: { kind: 'edit', group: saved } })
    const dialog = screen.getByRole('dialog', { name: 'Editar @plantao' })
    expect(document.activeElement).toBe(name())
    change(name(), 'Nome novo')
    expect(handle().value).toBe('plantao')
    expect(within(dialog).getByRole('button', { name: copy.admin.save }).getAttribute('aria-disabled')).toBeNull()
    change(handle(), 'novo')
    expect(screen.getByRole('dialog', { name: 'Editar @plantao' })).toBe(dialog)
  })
})

describe('group draft validation', () => {
  it('blocks a missing name or member, a short handle and any reserved handle', () => {
    const { props } = mount({ groups: [saved, { ...saved, id: 'off' as MentionGroupId, handle: 'off', active: false }] })
    const commit = submit()
    const blocked = () => {
      expect(commit.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(commit)
      expect(props.onSave).not.toHaveBeenCalled()
    }
    expect(screen.queryByRole('list')).toBeNull()
    change(handle(), 'abc')
    blocked()
    change(name(), 'Nome')
    blocked()
    pick('Ana')
    change(handle(), 'a')
    blocked()
    for (const reserved of ['plantao', 'off']) {
      change(handle(), reserved)
      expect(screen.getByRole('alert').textContent).toBe(copy.admin.groupHandleTaken)
      blocked()
    }
    change(handle(), 'abc')
    expect(commit.getAttribute('aria-disabled')).toBeNull()
  })

  it('counts trimmed code points and shows all applicable field errors together', () => {
    mount()
    change(name(), `  ${'a'.repeat(39)}👋  `)
    expect(screen.queryByRole('alert')).toBeNull()
    change(name(), `${'a'.repeat(40)}👋`)
    change(handle(), 'plantao')
    change(description(), 'a'.repeat(121))
    expect(screen.getAllByRole('alert').map((el) => el.textContent)).toEqual([
      copy.admin.groupNameTooLong, copy.admin.groupHandleTaken, copy.admin.groupDescriptionTooLong,
    ])
    expect(submit().getAttribute('aria-disabled')).toBe('true')
    change(name(), ' ')
    expect(screen.queryByText(copy.admin.groupNameTooLong)).toBeNull()
    expect(screen.getAllByRole('alert')).toHaveLength(2)
    expect(submit().getAttribute('aria-disabled')).toBe('true')
  })
})

describe('members and focus', () => {
  it('lists eligible candidates and drops a member who leaves while editing', async () => {
    const people = [ana, bia, eli, person('Guest', 'guest'), person('Agent', 'agent'), person('Pending', 'member', true)]
    const { props, rerender } = mount({ people, mode: { kind: 'edit', group: saved } })
    const chosen = screen.getByRole('list', { name: '2 membros escolhidos' })
    expect(within(chosen).getAllByRole('button').map((el) => el.getAttribute('aria-label'))).toEqual(['Remover Ana', 'Remover Bia'])
    const options = openPicker()
    expect(options.getAllByRole('option')).toEqual([options.getByRole('option', { name: 'Eli' })])
    rerender(<AdminGroupDialog {...props} people={people.filter((p) => p !== bia)} />)
    screen.getByRole('list', { name: '1 membro escolhido' })
    expect(screen.queryByRole('button', { name: 'Remover Bia' })).toBeNull()
    change(description(), '  ')
    await act(async () => fireEvent.click(submit(copy.admin.save)))
    expect(props.onSave).toHaveBeenCalledWith({ name: 'Plantão', handle: 'plantao', description: null, members: [ana.user.id] })
  })

  it('removes to the next, previous or picker focus target', () => {
    mount({ mode: { kind: 'edit', group: saved } })
    pick('Eli')
    fireEvent.click(remove('Ana'))
    expect(document.activeElement).toBe(remove('Bia'))
    fireEvent.click(remove('Eli'))
    expect(document.activeElement).toBe(remove('Bia'))
    fireEvent.click(remove('Bia'))
    expect(document.activeElement).toBe(picker())
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('wraps Tab at the dialog boundaries and leaves the interior controls in DOM tab order', () => {
    mount({ mode: { kind: 'edit', group: saved } })
    const dialog = screen.getByRole('dialog')
    const save = submit(copy.admin.save)
    const order = [name(), handle(), description(), picker(), remove('Ana'), remove('Bia'),
      within(dialog).getByRole('button', { name: copy.account.cancel }), save]
    expect(Array.from(dialog.querySelectorAll('input:enabled,button:enabled'))).toEqual(order)
    expect(fireEvent.keyDown(name(), { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(save)
    expect(fireEvent.keyDown(save, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(name())
    // jsdom has no native Tab navigation. Internal events fall through to the browser.
    for (const [i, control] of order.slice(0, -1).entries()) {
      expect(document.activeElement).toBe(control)
      expect(fireEvent.keyDown(control, { key: 'Tab' })).toBe(true)
      order[i + 1]!.focus()
    }
  })
})

describe('saving a group', () => {
  it('marks the dialog and Save busy, blocks dismissal, and closes on success', async () => {
    let resolve!: () => void
    const pending = new Promise<void>((finish) => { resolve = finish })
    const { props } = mount({ onSave: vi.fn(() => pending) })
    fillDraft()
    const dialog = screen.getByRole('dialog')
    const cancel = within(dialog).getByRole<HTMLButtonElement>('button', { name: copy.account.cancel })
    const commit = submit()
    expect(dialog.getAttribute('aria-busy')).toBeNull()
    expect(commit.getAttribute('aria-busy')).toBeNull()
    fireEvent.click(commit)
    expect(submit(copy.admin.saving)).toBe(commit)
    expect(dialog.getAttribute('aria-busy')).toBe('true')
    expect(commit.getAttribute('aria-busy')).toBe('true')
    expect(cancel.disabled && commit.disabled).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(props.onClose).not.toHaveBeenCalled()
    await act(async () => resolve())
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(dialog.getAttribute('aria-busy')).toBeNull()
    expect(commit.getAttribute('aria-busy')).toBeNull()
  })

  it('blocks a server-rejected handle until it changes, and clears the rejected value', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new MentionGroupHandleTakenError()).mockResolvedValueOnce(undefined)
    const { props } = mount({ onSave })
    fillDraft()
    await act(async () => fireEvent.click(submit()))
    expect(screen.getByRole('alert').textContent).toBe(copy.admin.groupHandleTaken)
    expect(submit().getAttribute('aria-disabled')).toBe('true')
    expect(submit().disabled).toBe(false)
    expect(props.onClose).not.toHaveBeenCalled()
    change(handle(), 'gestao-2')
    change(handle(), 'gestao')
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => fireEvent.click(submit()))
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['name', copy.admin.groupNameTooLong, name],
    ['description', copy.admin.groupDescriptionTooLong, description],
  ] as const)('shows the server %s error on the field and enables retry', async (field, message, input) => {
    const onSave = vi.fn().mockRejectedValueOnce(new MentionGroupDraftError(field)).mockResolvedValueOnce(undefined)
    const { props } = mount({ onSave })
    fillDraft()
    await act(async () => fireEvent.click(submit()))
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(submit().getAttribute('aria-disabled')).toBeNull()
    expect(props.onClose).not.toHaveBeenCalled()
    change(input(), 'Novo')
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => fireEvent.click(submit()))
    expect(onSave).toHaveBeenCalledTimes(2)
  })

  it.each([new MentionGroupDraftError('handle'), new MentionGroupDraftError('members'), new PeopleUnavailableError(), new Error()])('allows retry after %s with a generic line', async (error) => {
    const onSave = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(undefined)
    const { props } = mount({ onSave })
    fillDraft()
    await act(async () => fireEvent.click(submit()))
    expect(screen.getByRole('alert').textContent).toBe(copy.admin.groupSaveFailed)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(props.onClose).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(submit()))
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('leaves access-denied dismissal to the shell', async () => {
    const { props } = mount({ onSave: vi.fn().mockRejectedValue(new OrgAccessDeniedError()) })
    fillDraft()
    await act(async () => fireEvent.click(submit()))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(props.onClose).not.toHaveBeenCalled()
  })
})
