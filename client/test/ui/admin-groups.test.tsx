// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { AdminGroups } from '../../src/ui/components/AdminGroups'
import type { MentionGroup, MentionGroupId, UserId } from '../../src/acl'
import { OrgAccessDeniedError } from '../../src/acl'
import { copy } from '../support/copy'

afterEach(cleanup)

function group(name: string, handle: string, active: boolean, count = 0): MentionGroup {
  return { id: handle as MentionGroupId, handle, name, active, description: null,
    members: Array.from({ length: count }, (_, i) => String(i) as UserId) }
}

const active = group('Plantão', 'plantao', true, 1)
const inactive = group('Financeiro', 'financeiro', false, 3)
const empty = group('Ágil', 'agil', true)

function mount(overrides: Partial<ComponentProps<typeof AdminGroups>> = {}) {
  const props = {
    groups: [inactive, active, empty], people: [],
    onCreate: vi.fn(async () => {}), onUpdate: vi.fn(async () => {}), onSetActive: vi.fn(async () => {}),
    ...overrides,
  }
  return { ...render(<AdminGroups {...props} />), props }
}

const more = (g: MentionGroup) => screen.getByRole('button', { name: `Ações para @${g.handle}` })
const title = () => screen.getByRole('heading', { name: copy.admin.groups })
function menu(g: MentionGroup) {
  fireEvent.click(more(g))
  return within(screen.getByRole('menu', { name: `Ações para @${g.handle}` }))
}
function action(g: MentionGroup, name: string) {
  fireEvent.click(menu(g).getByRole('menuitem', { name }))
}

describe('AdminGroups', () => {
  it('sorts each status by localized name and breaks ties by handle, with the proper count or status', () => {
    const sameName = group('Ágil', 'agil-2', true, 3)
    const inactiveFirst = group('Ágil', 'agil-off', false)
    mount({ groups: [inactive, active, sameName, inactiveFirst, empty] })
    const table = screen.getByRole('table', { name: copy.admin.groups })
    const rows = within(within(table).getByRole('rowgroup')).getAllByRole('row')
    const cells = rows.map((row) => within(row).getAllByRole('cell'))
    expect(cells.map(([name]) => name?.querySelector('.admin-groups__handle')?.textContent))
      .toEqual(['@agil', '@agil-2', '@plantao', '@agil-off', '@financeiro'])
    expect(cells.map((row) => row[2]?.textContent))
      .toEqual(['0 pessoas', '3 pessoas', '1 pessoa', copy.admin.groupInactive, copy.admin.groupInactive])
    expect(cells[0]?.[1]?.textContent).toBe('—')
    expect(within(rows[4]!).getByText('Financeiro').classList.contains('admin-groups__name--off')).toBe(true)
    expect(document.activeElement).toBe(title())
  })

  it('renders the empty card without a table', () => {
    mount({ groups: [] })
    screen.getByText(copy.admin.groupsEmpty)
    screen.getByText(copy.admin.groupsEmptyBody)
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('offers edit and deactivate for active groups and only reactivate for inactive groups', () => {
    mount()
    expect(menu(active).getAllByRole('menuitem').map((el) => el.textContent))
      .toEqual([copy.admin.groupEdit, copy.admin.groupDeactivate])
    screen.getByRole('separator')
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(menu(inactive).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([copy.admin.groupReactivate])
  })

  it('reactivates directly, showing a service failure until the next successful reactivation', async () => {
    const onSetActive = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined)
    mount({ onSetActive })
    action(inactive, copy.admin.groupReactivate)
    expect(onSetActive).toHaveBeenCalledWith(inactive.id, true)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(copy.admin.groupActionFailed)
    expect(screen.getByRole('table').nextElementSibling).toBe(alert)
    const reactivation = menu(inactive).getByRole('menuitem', { name: copy.admin.groupReactivate })
    await act(async () => fireEvent.click(reactivation))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('confirms deactivation, prevents closing while busy and supports retry', async () => {
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_resolve, fail) => { reject = fail })
    const onSetActive = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(undefined)
    mount({ onSetActive })
    action(active, copy.admin.groupDeactivate)
    const confirm = screen.getByRole('alertdialog', { name: 'Desativar @plantao?' })
    const ui = within(confirm)
    ui.getByText('O @plantao sai do autocompletar. As mensagens antigas continuam mostrando @plantao, sem avisar ninguém.')
    const cancel = ui.getByRole<HTMLButtonElement>('button', { name: copy.account.cancel })
    const commit = ui.getByRole<HTMLButtonElement>('button', { name: copy.admin.groupDeactivate })
    expect(document.activeElement).toBe(cancel)
    fireEvent.click(commit)
    expect(onSetActive).toHaveBeenCalledWith(active.id, false)
    expect(cancel.disabled && commit.disabled).toBe(true)
    fireEvent.keyDown(confirm, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBe(confirm)
    await act(async () => reject(new Error()))
    expect(ui.getByRole('alert').textContent).toBe(copy.admin.groupActionFailed)
    expect(cancel.disabled || commit.disabled).toBe(false)
    await act(async () => fireEvent.click(commit))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(more(active))
  })

  it('leaves access-denied outcomes to the shell', async () => {
    mount({ onSetActive: vi.fn().mockRejectedValue(new OrgAccessDeniedError()) })
    const reactivation = menu(inactive).getByRole('menuitem', { name: copy.admin.groupReactivate })
    await act(async () => fireEvent.click(reactivation))
    expect(screen.queryByRole('alert')).toBeNull()
    action(active, copy.admin.groupDeactivate)
    const confirm = screen.getByRole('alertdialog')
    await act(async () => fireEvent.click(within(confirm).getByRole('button', { name: copy.admin.groupDeactivate })))
    expect(within(confirm).queryByRole('alert')).toBeNull()
  })

  it('returns focus to create or the row trigger, falling back to the heading if the row disappears', () => {
    const { rerender, props } = mount()
    const create = screen.getByRole('button', { name: copy.admin.groupCreate })
    fireEvent.click(create)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: copy.account.cancel }))
    expect(document.activeElement).toBe(create)
    action(active, copy.admin.groupEdit)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(document.activeElement).toBe(more(active))
    action(active, copy.admin.groupEdit)
    rerender(<AdminGroups {...props} groups={[inactive]} />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(document.activeElement).toBe(title())
  })
})
