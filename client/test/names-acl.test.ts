import { afterEach, expect, it, vi } from 'vitest'
import { NameInUseError, PeopleUnavailableError, PersonExistsError } from '../src/acl'
import { brandChannelId } from '@tayet/shared/internal'
import type { PeopleClient } from '../src/acl/internal/escrow-client'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { NAME_TICKET, withNames } from './support/names-fake'

const room = '!names-private:example.test'
const name = 'Private name'
const input = { name, kind: 'private' as const }

afterEach(() => vi.restoreAllMocks())

function harness(group?: object) {
  const calls: string[] = []
  const telemetry = { untranslated: vi.fn() }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry, serverUrl: 'http://x' })
  const step = <T>(label: string, result: T) => vi.fn(async () => {
    calls.push(label)
    return result
  })
  const client = {
    getRoom: (id: string) => id === room ? group ?? null : null,
    getUserId: () => '@member:example.test',
    getAccountData: () => undefined,
    createRoom: step('create', { room_id: room }),
    setRoomName: step('name', {}),
    setRoomTopic: step('topic', {}),
    sendStateEvent: step('marker', {}),
  }
  const reserve = step('reserve', { kind: 'reserved', ticket: NAME_TICKET } as Awaited<ReturnType<PeopleClient['reserveName']>>)
  const confirm = step('confirm', { kind: 'confirmed' } as Awaited<ReturnType<PeopleClient['confirmName']>>)
  const release = step('release', undefined)
  const invite = step('custodian', undefined)
  Object.assign(gateway, { client, inviteCustodian: invite })
  withNames(gateway, { reserveName: reserve, confirmName: confirm, releaseName: release })
  return { gateway, client, calls, telemetry, reserve, confirm, release, invite }
}

function checkPrivateDiagnostics(telemetry: ReturnType<typeof harness>['telemetry']) {
  const consoleError = vi.spyOn(console, 'error')
  const consoleWarn = vi.spyOn(console, 'warn')
  return (error?: unknown) => {
    expect(consoleError).not.toHaveBeenCalled()
    expect(consoleWarn).not.toHaveBeenCalled()
    const diagnostics = JSON.stringify([String(error), error, telemetry.untranslated.mock.calls])
    for (const privateValue of [room, name, NAME_TICKET]) expect(diagnostics).not.toContain(privateValue)
  }
}

it('reserves, creates, invites the custodian, then confirms', async () => {
  const { gateway, calls, reserve, confirm } = harness()
  await expect(gateway.createChannel(input)).resolves.toBe(brandChannelId(room))
  expect(calls).toEqual(['reserve', 'create', 'custodian', 'confirm'])
  expect(reserve).toHaveBeenCalledWith(name, undefined)
  expect(confirm).toHaveBeenCalledWith(NAME_TICKET, room)
})

const reservationRefusals = [
  ['in_use', NameInUseError], ['unavailable', PeopleUnavailableError], ['rejected', Error], [undefined, PeopleUnavailableError],
] as const

it.each(reservationRefusals)('refuses creation before any write on %s', async (kind, error) => {
  const { gateway, client, telemetry } = harness()
  const expectPrivateDiagnostics = checkPrivateDiagnostics(telemetry)
  if (kind === undefined) Object.assign(gateway, { people: undefined })
  else withNames(gateway, { reserveName: async () => ({ kind }) })
  const refusal: unknown = await gateway.createChannel(input).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(error)
  expectPrivateDiagnostics(refusal)
  expect(client.createRoom).not.toHaveBeenCalled()
})

it('releases the reservation when creation fails and preserves the error', async () => {
  const { gateway, client, confirm, release } = harness()
  const error = new Error('write failed')
  client.createRoom.mockRejectedValueOnce(error)
  await expect(gateway.createChannel(input)).rejects.toBe(error)
  expect(release).toHaveBeenCalledWith(NAME_TICKET)
  expect(confirm).not.toHaveBeenCalled()
})

it('confirms even when the custodian invite throws', async () => {
  const { gateway, confirm, invite, telemetry } = harness()
  const expectPrivateDiagnostics = checkPrivateDiagnostics(telemetry)
  const error = new Error('invite failed')
  invite.mockRejectedValueOnce(error)
  await expect(gateway.createChannel(input)).rejects.toBe(error)
  expect(invite).toHaveBeenCalledWith(room)
  expect(confirm).toHaveBeenCalledWith(NAME_TICKET, room)
  expectPrivateDiagnostics(error)
})

it('retries unavailability after one and two seconds and returns the created id', async () => {
  vi.useFakeTimers()
  try {
    const { gateway, confirm, telemetry } = harness()
    const expectPrivateDiagnostics = checkPrivateDiagnostics(telemetry)
    confirm.mockResolvedValue({ kind: 'unavailable' })
    const creation = gateway.createChannel(input)
    await vi.advanceTimersByTimeAsync(999)
    expect(confirm).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(confirm).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1999)
    expect(confirm).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(confirm.mock.calls).toEqual(Array.from({ length: 3 }, () => [NAME_TICKET, room]))
    await expect(creation).resolves.toBe(brandChannelId(room))
    expectPrivateDiagnostics()
  } finally {
    vi.useRealTimers()
  }
})

it('stops immediately at a rejected confirmation', async () => {
  const { gateway, confirm } = harness()
  confirm.mockResolvedValue({ kind: 'rejected' })
  await expect(gateway.createChannel(input)).resolves.toBe(brandChannelId(room))
  expect(confirm).toHaveBeenCalledTimes(1)
})

it.each([
  [{ name }, ['reserve', 'name', 'confirm']],
  [{ topic: 'topic' }, ['topic']],
  [{ name, topic: 'topic' }, ['reserve', 'name', 'confirm', 'topic']],
] as const)('only reserves name changes in %j', async (patch, expected) => {
  const { gateway, calls, reserve } = harness()
  await gateway.updateChannel(brandChannelId(room), patch)
  expect(calls).toEqual(expected)
  if ('name' in patch) expect(reserve).toHaveBeenCalledWith(name, room)
})

it('releases a failed rename and skips the topic write', async () => {
  const { gateway, client, reserve, confirm, release, telemetry } = harness()
  const expectPrivateDiagnostics = checkPrivateDiagnostics(telemetry)
  const error = new Error('rename failed')
  client.setRoomName.mockRejectedValueOnce(error)
  await expect(gateway.updateChannel(brandChannelId(room), { name, topic: 'topic' })).rejects.toBe(error)
  expect(reserve).toHaveBeenCalledWith(name, room)
  expect(client.setRoomName).toHaveBeenCalledWith(room, name)
  expect(release).toHaveBeenCalledWith(NAME_TICKET)
  expect(client.setRoomTopic).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
  expectPrivateDiagnostics(error)
})

it.each(reservationRefusals)('refuses a channel update before any write on %s', async (kind, error) => {
  const { gateway, client, reserve, confirm } = harness()
  if (kind === undefined) Object.assign(gateway, { people: undefined })
  else reserve.mockResolvedValueOnce({ kind })
  const refusal: unknown = await gateway.updateChannel(brandChannelId(room), { name, topic: 'topic' })
    .catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(error)
  if (kind === 'rejected') expect(refusal).toMatchObject({ message: 'Name rejected' })
  expect(reserve.mock.calls).toEqual(kind === undefined ? [] : [[name, room]])
  expect(client.setRoomName).not.toHaveBeenCalled()
  expect(client.setRoomTopic).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it.each(reservationRefusals)('refuses a group conversion before any write on %s', async (kind, error) => {
  const maySendStateEvent = vi.fn(() => true)
  const { gateway, client, reserve, confirm } = harness({
    roomId: room,
    getMyMembership: () => 'join',
    getCanonicalAlias: () => null,
    currentState: {
      getStateEvents: (type: string) => type === 'io.tayet.conversation' ? { getContent: () => ({ kind: 'group' }) } : null,
      maySendStateEvent,
    },
  })
  if (kind === undefined) Object.assign(gateway, { people: undefined })
  else reserve.mockResolvedValueOnce({ kind })
  const refusal: unknown = await gateway.convertToChannel(brandChannelId(room), name).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(error)
  if (kind === 'rejected') expect(refusal).toMatchObject({ message: 'Name rejected' })
  expect(maySendStateEvent).toHaveBeenCalledTimes(2)
  expect(reserve.mock.calls).toEqual(kind === undefined ? [] : [[name, room]])
  expect(client.setRoomName).not.toHaveBeenCalled()
  expect(client.sendStateEvent).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it.each([['name_in_use', NameInUseError], ['exists', PersonExistsError]] as const)(
  'maps the invitation refusal %s to the matching error', async (kind, error) => {
    const { gateway } = harness()
    withNames(gateway, { invite: async () => ({ kind }) })
    const invite = { name, email: 'invite@example.test', kind: 'member' as const, channels: [] }
    await expect(gateway.invitePerson(invite)).rejects.toBeInstanceOf(error)
  },
)
