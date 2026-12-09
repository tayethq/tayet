// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SectionId, Sections } from '../../src/acl'
import { ChannelList } from '../../src/ui/components/ChannelList'
import { copy } from '../support/copy'

const L = copy.list
const portrait: Sections = { sections: [{ id: 'private-section-id' as SectionId, name: 'Clientes' }], placement: {}, collapsed: [] }
afterEach(cleanup)

function mount() {
  const create = { onSubmit: vi.fn(), onCancel: vi.fn() }
  const escape = vi.fn()
  const w = render(<div onKeyDown={escape}><ChannelList channels={[]} sections={portrait}
    onToggleSection={vi.fn()} onSelect={vi.fn()} create={create} /></div>)
  const input = w.getByRole('textbox', { name: L.sectionName })
  const fill = (value: string) => fireEvent.change(input, { target: { value } })
  const enter = () => fireEvent.keyDown(input, { key: 'Enter' })
  return { ...w, input, fill, enter, create, escape }
}

it('puts a focused field between the last personal section and Canais with no region or section id', () => {
  const w = mount()
  const frame = w.input.parentElement
  expect(frame?.previousElementSibling).toBe(w.getByRole('region', { name: 'Clientes' }))
  expect(frame?.nextElementSibling).toBe(w.getByRole('region', { name: L.channels }))
  expect(w.getAllByRole('region')).toHaveLength(3)
  expect(document.activeElement).toBe(w.input)
  expect(w.input.getAttribute('placeholder')).toBe(L.sectionName)
  expect(w.input.getAttribute('autocomplete')).toBe('off')
  expect(w.input.hasAttribute('maxlength')).toBe(false)
  expect(w.container.innerHTML).not.toContain(portrait.sections[0]!.id)
})

it.each(['', '   '])('leaves the field open on the empty name %j', (value) => {
  const w = mount()
  w.fill(value)
  w.enter()
  expect(w.create.onSubmit).not.toHaveBeenCalled()
  expect(w.queryByRole('alert')).toBeNull()
})

it.each(['clientes', '  Clientes  '])('rejects a duplicate name %j and clears the accessible error on edit', (value) => {
  const w = mount()
  w.fill(value)
  w.enter()
  const alert = w.getByRole('alert')
  expect(alert.textContent).toBe(L.sectionNameTaken)
  expect(w.create.onSubmit).not.toHaveBeenCalled()
  expect(w.input.getAttribute('aria-invalid')).toBe('true')
  expect(w.input.getAttribute('aria-describedby')).toBe(alert.id)
  expect(alert.id).not.toBe('')
  expect(document.activeElement).toBe(w.input)
  w.fill('Fornecedores')
  expect(w.input.hasAttribute('aria-invalid')).toBe(false)
  expect(w.input.hasAttribute('aria-describedby')).toBe(false)
  expect(w.queryByRole('alert')).toBeNull()
})

it('counts code points and submits the trimmed valid name', () => {
  const w = mount()
  w.fill('🌻'.repeat(41))
  w.enter()
  expect(w.getByRole('alert').textContent).toBe(L.sectionNameTooLong)
  expect(w.create.onSubmit).not.toHaveBeenCalled()
  const name = '🌻'.repeat(40)
  w.fill(`  ${name}  `)
  w.enter()
  expect(w.create.onSubmit).toHaveBeenCalledExactlyOnceWith(name)
})

it('ignores composing Enter, stops Esc from bubbling, and cancels on blur', () => {
  const w = mount()
  w.fill('Fornecedores')
  fireEvent.keyDown(w.input, { key: 'Enter', isComposing: true })
  expect(w.create.onSubmit).not.toHaveBeenCalled()
  w.escape.mockClear()
  fireEvent.keyDown(w.input, { key: 'Escape' })
  expect(w.escape).not.toHaveBeenCalled()
  expect(w.create.onCancel).toHaveBeenCalledOnce()
  fireEvent.blur(w.input)
  expect(w.create.onCancel).toHaveBeenCalledTimes(2)
})
