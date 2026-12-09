// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Workspace } from '../../src/ui/components/Workspace'
import { MediaProvider } from '../../src/ui/MediaContext'
import { ptBR } from '../../src/ui/i18n/pt-BR'
import type { Channel, ChannelId, SectionId, Sections } from '../../src/acl'

const id = 'secret-section' as SectionId
const channel: Channel = { id: 'alfa' as ChannelId, name: '#alfa', kind: 'public', memberCount: 2, unread: { count: 0, mentions: 0 } }
const full: Sections = { sections: [{ id, name: 'Clientes' }], placement: { [channel.id]: id }, collapsed: [] }
const noSections: Sections = { sections: [], placement: {}, collapsed: [] }
const fail = ptBR.list.sectionSaveFailed

function mount(narrow = false) {
  const toggle = vi.fn(async (): Promise<void> => { throw new Error('offline') })
  const el = (sections: Sections) => (
    <MediaProvider resolve={async () => ({ url: '', release: () => {} })}>
      <Workspace narrow={narrow} channels={[channel]} selectedChannelId={narrow ? undefined : channel.id} messages={[]}
        usersById={{}} connection="connected" onSelectChannel={() => {}} onSend={() => {}}
        onMuteConversation={async () => {}} onUnmuteConversation={async () => {}}
        sections={sections} onSetSectionCollapsed={toggle} />
    </MediaProvider>
  )
  const view = render(el(full))
  const label = () => view.getByRole('button', { name: 'Clientes' })
  const openOptions = () => fireEvent.click(view.getByRole('button', { name: ptBR.list.options.replace('{name}', 'alfa') }))
  return { ...view, label, toggle, openOptions, update: (sections: Sections) => view.rerender(el(sections)) }
}

afterEach(cleanup)

it('shows the failure under its label, keeps focus, and clears on either action or section removal', async () => {
  const view = mount()
  const section = within(view.getByRole('region', { name: 'Clientes' }))
  const label = view.label()
  label.focus()
  await act(async () => fireEvent.click(label))
  expect(section.getByRole('status').textContent).toBe(fail)
  expect(document.activeElement).toBe(label)
  view.toggle.mockResolvedValueOnce(undefined)
  fireEvent.click(label)
  expect(section.queryByRole('status')).toBeNull()
  await act(async () => fireEvent.click(label))
  view.openOptions()
  expect(section.queryByRole('status')).toBeNull()
  await act(async () => fireEvent.click(label))
  expect(section.getByRole('status').textContent).toBe(fail)
  view.update(noSections)
  view.update(full)
  expect(view.queryByText(fail)).toBeNull()
})

it.each([false, true])('closes options on sync collapse while preserving the selected conversation (narrow: %s)', (narrow) => {
  const view = mount(narrow)
  view.openOptions()
  const role = narrow ? 'dialog' : 'menu'
  expect(view.getByRole(role)).toBeTruthy()
  const row = within(view.getByRole('region', { name: 'Clientes' })).getByRole('button', { name: '#alfa' })
  view.update({ ...full, collapsed: [id] })
  expect(view.queryByRole(role)).toBeNull()
  expect(row.isConnected).toBe(false)
  expect(document.activeElement).not.toBe(row)
  if (!narrow) expect(within(view.container.querySelector('.channel-header') as HTMLElement).getByRole('heading').textContent).toContain('alfa')
})
