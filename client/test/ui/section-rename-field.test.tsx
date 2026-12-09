// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Channel, ChannelId, SectionId, Sections } from '../../src/acl'
import { ChannelList } from '../../src/ui/components/ChannelList'
import { copy, fill } from '../support/copy'

const L = copy.list
const id = 'secret-clientes' as SectionId
const channel: Channel = { id: 'canal' as ChannelId, name: '#canal', kind: 'public', memberCount: 1, unread: { count: 0, mentions: 0 } }
afterEach(cleanup)

function mount(name = 'Clientes', collapsed = false) {
  const portrait: Sections = {
    sections: [{ id, name }, { id: 'contas' as SectionId, name: 'Contas' }],
    placement: { [channel.id]: id },
    collapsed: collapsed ? [id] : [],
  }
  const rename = { id, onSubmit: vi.fn(), onCancel: vi.fn() }
  const key = vi.fn()
  const view = render(<div onKeyDown={key}><ChannelList channels={[channel]} onSelect={vi.fn()}
    sections={portrait} onToggleSection={vi.fn()} sectionOptions={{ onOpen: vi.fn() }} rename={rename} /></div>)
  const region = within(view.getByRole('region', { name }))
  const input = region.getByRole<HTMLInputElement>('textbox', { name: L.sectionName })
  const enter = (value: string) => {
    fireEvent.change(input, { target: { value } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }
  return { ...view, region, input, rename, key, enter }
}

it.each([true, false])('replaces the header inside the existing region (collapsed: %s)', (collapsed) => {
  const name = 'Clientes'
  const { region, input, container } = mount(name, collapsed)
  expect(region.queryByRole('button', { name: 'Clientes' })).toBeNull()
  expect(region.queryByRole('button', { name: fill(L.sectionOptions, { name }) })).toBeNull()
  expect(Boolean(region.queryByRole('button', { name: '#canal' }))).toBe(!collapsed)
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('Clientes')
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(input.value.length)
  expect(input.hasAttribute('placeholder')).toBe(false)
  expect(container.innerHTML).not.toContain(id)
})

it.each(['Clientes', '🌻'.repeat(41)])('cancels the exact current name before validating length (%s)', (name) => {
  const { enter, rename, region } = mount(name)
  enter(name)
  expect(rename.onCancel).toHaveBeenCalledExactlyOnceWith('keyboard')
  expect(rename.onSubmit).not.toHaveBeenCalled()
  expect(region.queryByRole('alert')).toBeNull()
  if ([...name].length > 40) {
    enter(`${name}x`)
    expect(region.getByRole('alert').textContent).toBe(L.sectionNameTooLong)
  }
})

it('ignores empty input, rejects another section’s name and counts code points', () => {
  const { enter, rename, region, input } = mount()
  enter('   ')
  expect(rename.onCancel).not.toHaveBeenCalled()
  expect(region.queryByRole('alert')).toBeNull()
  enter(' cONTAS ')
  expect(region.getByRole('alert').textContent).toBe(L.sectionNameTaken)
  expect(input.getAttribute('aria-invalid')).toBe('true')
  enter('🌻'.repeat(41))
  expect(region.getByRole('alert').textContent).toBe(L.sectionNameTooLong)
  expect(rename.onSubmit).not.toHaveBeenCalled()
  enter('  CLIENTES ')
  expect(rename.onSubmit).toHaveBeenCalledExactlyOnceWith('CLIENTES')
  enter(` ${'🌻'.repeat(40)} `)
  expect(rename.onSubmit).toHaveBeenLastCalledWith('🌻'.repeat(40))
})

it('ignores composing Enter, stops Escape and cancels on blur', () => {
  const { input, rename, key } = mount()
  fireEvent.change(input, { target: { value: 'Novo' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(rename.onSubmit).not.toHaveBeenCalled()
  key.mockClear()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(key).not.toHaveBeenCalled()
  expect(rename.onCancel).toHaveBeenLastCalledWith('keyboard')
  fireEvent.blur(input)
  expect(rename.onCancel).toHaveBeenLastCalledWith('blur')
})
