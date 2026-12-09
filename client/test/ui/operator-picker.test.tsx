// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OperatorPicker } from '../../src/ui/components/OperatorPicker'
import type { Person, UserId } from '../../src/acl'
import { copy } from '../support/copy'

afterEach(cleanup)

const ana: Person = { user: { id: 'ana' as UserId, displayName: 'Ana', kind: 'member' }, pending: false, self: false }
const props = { candidates: [ana], single: true, counts: { status: 'idle' } as const, onChoose: vi.fn() }

it('keeps the default label, placeholder, and selected value for existing callers', () => {
  render(<OperatorPicker {...props} chosen={ana} />)
  const input = screen.getByRole<HTMLInputElement>('combobox', { name: copy.admin.transferTo })
  expect(input.placeholder).toBe(copy.admin.transferPlaceholder)
  expect(input.value).toBe('Ana')
  expect(input.closest('.operator-picker--overlay')).toBeNull()
})

it('supports an overlay and custom placeholder and keeps the empty field focused after picking', () => {
  render(<OperatorPicker {...props} chosen={undefined} overlay placeholder="Adicionar membro" />)
  const input = screen.getByRole<HTMLInputElement>('combobox')
  expect(input.placeholder).toBe('Adicionar membro')
  expect(input.closest('.operator-picker--overlay')).toBeTruthy()
  act(() => input.focus())
  fireEvent.change(input, { target: { value: 'an' } })
  expect(fireEvent.mouseDown(screen.getByRole('option', { name: 'Ana' }))).toBe(false)
  expect(props.onChoose).toHaveBeenCalledWith(ana)
  expect(input.value).toBe('')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(document.activeElement).toBe(input)
})
