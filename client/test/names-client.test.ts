import { expect, it, vi } from 'vitest'
import { createPeopleClient } from '../src/acl/internal/escrow-client'
import { NAME_TICKET } from './support/names-fake'

const root = 'https://org.test/v1/org/names'
const reservations = root + '/reservations'
const room = '!private:test'
const client = (fetchFn: typeof fetch) => createPeopleClient({ baseUrl: 'https://org.test/', token: 'token', fetchFn })
const response = (status: number, body?: string, retryAfter?: string) => client(async () =>
  new Response(body, { status, headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter } }),
)

it('sends the canonical bodies, authorization and per-call deadlines', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ficha: NAME_TICKET }), { status: 201 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ficha: NAME_TICKET }), { status: 201 }))
    .mockImplementation(async () => new Response(null, { status: 204 }))
  try {
    const people = client(fetch)
    expect(await people.reserveName('Blue')).toEqual({ kind: 'reserved', ticket: NAME_TICKET })
    await people.reserveName('Blue', room)
    expect(await people.confirmName(NAME_TICKET, room)).toEqual({ kind: 'confirmed' })
    await people.releaseName(NAME_TICKET)
    expect(await people.setNickname('')).toEqual({ kind: 'set' })
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([10_000, 10_000, 5_000, 10_000, 10_000])
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body, init?.headers])).toEqual(
      [
        [reservations, 'POST', { name: 'Blue' }],
        [reservations, 'POST', { name: 'Blue', room }],
        [reservations + '/' + NAME_TICKET + '/confirm', 'POST', { room }],
        [reservations + '/' + NAME_TICKET, 'DELETE', undefined],
        [root + '/nickname', 'PUT', { name: '' }],
      ].map(([url, method, body]) => [
        url, method, body === undefined ? undefined : JSON.stringify(body),
        { Authorization: 'Bearer token', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ]),
    )
  } finally {
    timeout.mockRestore()
  }
})

it.each([null, {}, { ficha: 'abc' }, { ficha: NAME_TICKET.toUpperCase() }, { ficha: NAME_TICKET + '\n' }])('refuses a malformed ticket: %j', async (body) => {
  expect(await response(201, JSON.stringify(body)).reserveName('Blue')).toEqual({ kind: 'unavailable' })
})

it.each([
  [400, 'rejected', 'rejected', 'rejected'],
  [403, 'rejected', 'rejected', 'rejected'],
  [404, 'rejected', 'rejected', 'rejected'],
  [409, 'in_use', 'rejected', 'in_use'],
  [429, 'rejected', 'rejected', 'too_soon'],
  [500, 'unavailable', 'unavailable', 'unavailable'],
  [502, 'unavailable', 'unavailable', 'unavailable'],
  [503, 'unavailable', 'unavailable', 'unavailable'],
])('maps status %i across the names endpoints', async (status, reserve, confirm, nickname) => {
  const people = response(status)
  expect(await people.reserveName('Blue')).toMatchObject({ kind: reserve })
  expect(await people.confirmName(NAME_TICKET, room)).toMatchObject({ kind: confirm })
  expect(await people.setNickname('Blue')).toMatchObject({ kind: nickname })
  await expect(people.releaseName(NAME_TICKET)).resolves.toBeUndefined()
})

it.each([[undefined, 60], ['abc', 60], ['0', 60], ['4000', 60], ['1.5', 60], ['1e2', 60], ['30', 30], ['3600', 3600]])(
  'parses Retry-After %s as %i seconds', async (header, retryAfterSeconds) => {
    expect(await response(429, undefined, header).setNickname('Blue')).toEqual({ kind: 'too_soon', retryAfterSeconds })
  },
)

it.each([new Error('network'), new DOMException('deadline', 'TimeoutError')])('absorbs HTTP transport failures', async (error) => {
  const people = client(async () => { throw error })
  expect(await people.reserveName('Blue')).toEqual({ kind: 'unavailable' })
  expect(await people.confirmName(NAME_TICKET, room)).toEqual({ kind: 'unavailable' })
  expect(await people.setNickname('Blue')).toEqual({ kind: 'unavailable' })
  await expect(people.releaseName(NAME_TICKET)).resolves.toBeUndefined()
})

it('treats a request aborted by its deadline as unavailable', async () => {
  const controller = new AbortController()
  const started = new Promise<void>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(), { once: true })
  })
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
  try {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      await started
      throw controller.signal.reason
    })
    const reservation = client(fetch).reserveName('Blue')
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
    controller.abort(new DOMException('deadline', 'TimeoutError'))
    await expect(reservation).resolves.toEqual({ kind: 'unavailable' })
  } finally {
    timeout.mockRestore()
  }
})

it.each([
  ['{"reason":"name_in_use"}', 'name_in_use'], ['{"reason":"exists"}', 'exists'],
  ['{}', 'exists'], ['null', 'exists'], ['bad json', 'exists'],
])('distinguishes invite conflicts in %s', async (body, kind) => {
  expect(await response(409, body).invite({ name: 'Blue', email: 'blue@test.example', kind: 'member' })).toEqual({ kind })
})
