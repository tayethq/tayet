import { expect, it, vi } from 'vitest'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { brandChannelId } from '@tayet/shared/internal'
import { createAcl, type AclOptions, type DomainEvent, type SectionId } from '../src/acl'

const key = 'io.tayet.sections'
const raw = '!joined:example.test'
const id = brandChannelId(raw)
const section = 'alpha' as SectionId
const stored = { v: 1, sections: [{ id: section, name: 'Alfa' }], conversations: { [raw]: section }, collapsed: [] }

const options = (): AclOptions => ({ mode: 'strict', serverUrl: 'http://example.test', telemetry: { untranslated: vi.fn() } })

function harness() {
  const gateway = new MatrixGateway(options())
  const listeners = new Map<string, (event: unknown) => void>()
  const authedRequest = vi.fn(async () => ({}))
  const setAccountData = vi.fn()
  const client = {
    getUserId: () => '@me:example.test',
    getDeviceId: () => 'DEV',
    getDevices: async () => ({ devices: [{ device_id: 'DEV' }] }),
    getRoom: (roomId: string) => roomId === raw ? { getMyMembership: () => 'join' } : null,
    getAccountData: vi.fn((type: string) => type === key ? { getContent: () => stored } : undefined),
    on: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
    getCrypto: () => undefined,
    http: { authedRequest },
    setAccountData,
  }
  const ready = async () => {
    Object.assign(gateway, { client, live: true })
    const priv = gateway as unknown as { startAccessDetection(client: unknown): Promise<void> }
    await priv.startAccessDetection(client)
  }
  return { gateway, client, authedRequest, setAccountData, ready, echo: (type: string, value: unknown) =>
    listeners.get('accountData')?.({ getType: () => type, getContent: () => value }) }
}

it('has an empty portrait and rejects all gestures without a session', async () => {
  const { gateway } = harness()
  expect(gateway.getSections()).toEqual({ sections: [], placement: {}, collapsed: [] })
  await expect(gateway.createSection('Alfa')).rejects.toThrow('ACL not connected')
  await expect(gateway.moveConversation(id, null)).rejects.toThrow('ACL not connected')
  await expect(gateway.setSectionCollapsed('channels', true)).rejects.toThrow('ACL not connected')
  const acl = createAcl(options())
  await expect(acl.renameSection(section, 'Novo')).rejects.toThrow('ACL not connected')
  await expect(acl.deleteSection(section)).rejects.toThrow('ACL not connected')
  await expect(acl.moveSection(section, 'up')).rejects.toThrow('ACL not connected')
})

it('reads the synced cache, routes only the key globally and writes it by abortable PUT', async () => {
  const h = harness()
  await h.ready()
  const path = '/user/%40me%3Aexample.test/account_data/io.tayet.sections'
  expect(h.client.getAccountData).toHaveBeenCalledWith(key)
  expect(h.gateway.getSections()).toEqual({ sections: stored.sections, placement: { [id]: section }, collapsed: [] })
  const events: DomainEvent[] = []
  const perChannel = vi.fn()
  h.gateway.subscribe((event) => events.push(event))
  h.gateway.subscribeChannel(id, perChannel)
  h.echo('io.tayet.other', { ...stored, collapsed: ['direct'] })
  expect(events).toEqual([])
  h.echo(key, { ...stored, collapsed: ['direct'] })
  expect(events).toEqual([{ t: 'sections.changed', sections: { sections: stored.sections, placement: { [id]: section }, collapsed: ['direct'] } }])
  expect(perChannel).not.toHaveBeenCalled()
  await h.gateway.setSectionCollapsed('channels', true)
  const calls = h.authedRequest.mock.calls as unknown[][]
  expect(calls.filter((call) => call[1] === path)).toEqual([
    ['PUT', path, undefined, { ...stored, collapsed: ['direct', 'channels'] }, { abortSignal: expect.any(AbortSignal) }],
  ])
  expect(h.setAccountData).not.toHaveBeenCalled()
})

it('routes rename, move and delete through the same account data key', async () => {
  const h = harness()
  await h.ready()
  const other = 'other' as SectionId
  const added = { id: other, name: 'Beta' }
  const renamed = { id: section, name: 'Novo' }
  const initial = { ...stored, sections: [...stored.sections, added], collapsed: [section] }
  h.echo(key, initial)
  await h.gateway.renameSection(section, renamed.name)
  await h.gateway.moveSection(section, 'down')
  await h.gateway.deleteSection(section)
  const path = '/user/%40me%3Aexample.test/account_data/io.tayet.sections'
  const calls = h.authedRequest.mock.calls as unknown[][]
  expect(calls.filter((call) => call[1] === path)).toEqual([
    ['PUT', path, undefined, { ...initial, sections: [renamed, added] }, { abortSignal: expect.any(AbortSignal) }],
    ['PUT', path, undefined, { ...initial, sections: [added, renamed] }, { abortSignal: expect.any(AbortSignal) }],
    ['PUT', path, undefined, { ...initial, sections: [added], conversations: {}, collapsed: [] }, { abortSignal: expect.any(AbortSignal) }],
  ])
  expect(h.setAccountData).not.toHaveBeenCalled()
})
