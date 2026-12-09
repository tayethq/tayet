import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { createPeopleClient, type PeopleClient } from '../src/acl/internal/escrow-client'
import { ORG_LOGO_MAX_BYTES } from '@tayet/shared/internal'
import { LogoFormatError, LogoTooLargeError, OrgAccessDeniedError, OrgNameError, PeopleUnavailableError, type AclTelemetry } from '../src/acl'

// ADR-118 (Proposto) dec. 7 (E3, I1; PLANO-ADMIN §8.27 F2): saveOrgProfile. With a new file: local check (format by
// its type, then size), POST /v1/org/logo and then PUT /v1/org/profile; keep and remove go straight to the PUT. The
// writes carry Authorization (the public reads never do: org-profile-acl.test.ts). The service stays the authority:
// 413 is the size, 400 on the upload the format. A PUT failing after the POST is the E3 failure (it rejects, not
// with a typed error), and nothing changed.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ORG = '!all:tayet.local'
const PROFILE = 'io.tayet.organization'
const H1 = '1'.repeat(64)
const H2 = '2'.repeat(64)
const png = (size = 8) => new Blob([new Uint8Array(size)], { type: 'image/png' })

describe('createPeopleClient — the writes of the organization profile (I1)', () => {
  const answering = (...answers: Array<[number, unknown]>) => {
    const seen: Array<{ url: string; init: RequestInit }> = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      const [status, body] = answers.shift() ?? [500, {}]
      return new Response(JSON.stringify(body), { status })
    }) as typeof fetch
    return { client: createPeopleClient({ baseUrl: '/escrow/', token: () => 'tok', fetchFn }), seen }
  }

  it('POST /v1/org/logo: the raw file with its type and Authorization; 200 → the hash', async () => {
    const { client, seen } = answering([200, { logo: H1 }])
    const file = png(3)
    expect(await client.uploadLogo(file)).toEqual({ kind: 'uploaded', logo: H1 })
    expect(seen[0]!.url).toBe('/escrow/v1/org/logo')
    expect(seen[0]!.init.method).toBe('POST')
    expect(seen[0]!.init.body).toBe(file)
    expect(seen[0]!.init.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'image/png' })
  })

  it.each([
    [413, { error: 'too_large' }, { kind: 'too_large' }],
    [400, { error: 'bad_request' }, { kind: 'format' }],
    [403, { error: 'forbidden' }, { kind: 'forbidden' }],
    [401, {}, { kind: 'rejected' }],
    [502, { error: 'admin_unavailable' }, { kind: 'unavailable' }],
    [200, { logo: 'mxc://x' }, { kind: 'unavailable' }],
  ])('POST answer %i %j → %j', async (status, body, expected) => {
    expect(await answering([status, body]).client.uploadLogo(png())).toEqual(expected)
  })

  it('PUT /v1/org/profile: { name, logo } as JSON with Authorization', async () => {
    const { client, seen } = answering([200, { name: 'Vega', logo: null }])
    expect(await client.saveProfile({ name: 'Vega', logo: null })).toEqual({ kind: 'saved' })
    expect(seen[0]!.url).toBe('/escrow/v1/org/profile')
    expect(seen[0]!.init.method).toBe('PUT')
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ name: 'Vega', logo: null })
    expect(seen[0]!.init.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
  })

  it.each([
    [400, { kind: 'rejected' }],
    [403, { kind: 'forbidden' }],
    [502, { kind: 'unavailable' }],
  ])('PUT answer %i → %j', async (status, expected) => {
    expect(await answering([status, {}]).client.saveProfile({ name: 'Vega', logo: null })).toEqual(expected)
  })

  it('the network is unavailable, never a throw', async () => {
    const net = (() => Promise.reject(new Error('net'))) as typeof fetch
    const down = createPeopleClient({ baseUrl: '/escrow', token: 't', fetchFn: net })
    expect(await down.uploadLogo(png())).toEqual({ kind: 'unavailable' })
    expect(await down.saveProfile({ name: 'V', logo: null })).toEqual({ kind: 'unavailable' })
  })
})

// The gateway over a fake org client that records the calls. `current` is the hash #all's state holds.
function harness(opts: { current?: string | null; upload?: Awaited<ReturnType<PeopleClient['uploadLogo']>>; save?: Awaited<ReturnType<PeopleClient['saveProfile']>> } = {}) {
  const calls: Array<{ verb: 'upload'; file: Blob } | { verb: 'save'; profile: { name: string; logo: string | null } }> = []
  const profile = { name: 'Estúdio Vega', logo: opts.current ?? null }
  const sender = '@system:tayet.local'
  const room = {
    roomId: ORG,
    getMyMembership: () => 'join',
    getCanonicalAlias: () => '#all:tayet.local',
    getMember: () => null,
    currentState: {
      roomId: ORG,
      getStateEvents: (type: string, key?: string) =>
        type === PROFILE && key === '' ? { getContent: () => profile, getSender: () => sender } : key === undefined ? [] : null,
    },
  }
  const fakeClient = {
    on: () => {},
    off: () => {},
    getUserId: () => '@lara:tayet.local',
    getRooms: () => [room],
    getRoom: (id: string) => (id === ORG ? room : null),
    getAccountData: () => undefined,
  }
  const people: Partial<PeopleClient> = {
    uploadLogo: async (file) => {
      calls.push({ verb: 'upload', file })
      return opts.upload ?? { kind: 'uploaded', logo: H2 }
    },
    saveProfile: async (p) => {
      calls.push({ verb: 'save', profile: p })
      return opts.save ?? { kind: 'saved' }
    },
    logo: async () => undefined,
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = fakeClient
  ;(gateway as unknown as { people: Partial<PeopleClient> }).people = people
  return { gateway, calls }
}

describe('saveOrgProfile (F2)', () => {
  it('replace: POST, then PUT with the hash the POST returned', async () => {
    const h = harness({ current: H1 })
    const file = png()
    await h.gateway.saveOrgProfile({ name: '  Vega  ', logo: { kind: 'replace', file } })
    expect(h.calls).toEqual([
      { verb: 'upload', file },
      { verb: 'save', profile: { name: 'Vega', logo: H2 } },
    ])
  })

  it('keep: no POST; the PUT carries the hash #all holds', async () => {
    const h = harness({ current: H1 })
    await h.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'keep' } })
    expect(h.calls).toEqual([{ verb: 'save', profile: { name: 'Vega', logo: H1 } }])
  })

  it('remove: no POST; the PUT carries a null logo', async () => {
    const h = harness({ current: H1 })
    await h.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'remove' } })
    expect(h.calls).toEqual([{ verb: 'save', profile: { name: 'Vega', logo: null } }])
  })

  it.each([[''], ['   '], ['x'.repeat(41)]])('name %j → OrgNameError, nothing sent', async (name) => {
    const h = harness()
    await expect(h.gateway.saveOrgProfile({ name, logo: { kind: 'replace', file: png() } })).rejects.toBeInstanceOf(OrgNameError)
    expect(h.calls).toEqual([])
  })

  it('40 code points (surrogate pairs count one) are accepted', async () => {
    const h = harness()
    await h.gateway.saveOrgProfile({ name: '😀'.repeat(40), logo: { kind: 'keep' } })
    expect(h.calls).toHaveLength(1)
  })

  it.each([['image/gif'], ['image/svg+xml'], ['']])('type %j → LogoFormatError, nothing sent', async (type) => {
    const h = harness()
    const file = new Blob([new Uint8Array(4)], { type })
    await expect(h.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'replace', file } })).rejects.toBeInstanceOf(LogoFormatError)
    expect(h.calls).toEqual([])
  })

  it('exactly the limit goes up; one byte more → LogoTooLargeError, nothing sent', async () => {
    const ok = harness()
    await ok.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'replace', file: png(ORG_LOGO_MAX_BYTES) } })
    expect(ok.calls.map((c) => c.verb)).toEqual(['upload', 'save'])
    const big = harness()
    await expect(big.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'replace', file: png(ORG_LOGO_MAX_BYTES + 1) } })).rejects.toBeInstanceOf(LogoTooLargeError)
    expect(big.calls).toEqual([])
  })

  it('the service is the authority: 413 → LogoTooLargeError and 400 → LogoFormatError, no PUT', async () => {
    const large = harness({ upload: { kind: 'too_large' } })
    await expect(large.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'replace', file: png() } })).rejects.toBeInstanceOf(LogoTooLargeError)
    expect(large.calls.map((c) => c.verb)).toEqual(['upload'])
    const format = harness({ upload: { kind: 'format' } })
    await expect(format.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'replace', file: png() } })).rejects.toBeInstanceOf(LogoFormatError)
    expect(format.calls.map((c) => c.verb)).toEqual(['upload'])
  })

  it('403 on either write → OrgAccessDeniedError', async () => {
    await expect(harness({ upload: { kind: 'forbidden' } }).gateway.saveOrgProfile({ name: 'V', logo: { kind: 'replace', file: png() } })).rejects.toBeInstanceOf(OrgAccessDeniedError)
    await expect(harness({ save: { kind: 'forbidden' } }).gateway.saveOrgProfile({ name: 'V', logo: { kind: 'keep' } })).rejects.toBeInstanceOf(OrgAccessDeniedError)
  })

  it('a PUT failing after the POST is the E3 failure: it rejects, untyped for the form, after both calls', async () => {
    for (const save of [{ kind: 'unavailable' as const }, { kind: 'rejected' as const }]) {
      const h = harness({ save })
      const err = await h.gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'replace', file: png() } }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      for (const typed of [OrgNameError, LogoFormatError, LogoTooLargeError, OrgAccessDeniedError]) expect(err).not.toBeInstanceOf(typed)
      expect(h.calls.map((c) => c.verb)).toEqual(['upload', 'save'])
    }
    await expect(harness({ save: { kind: 'unavailable' } }).gateway.saveOrgProfile({ name: 'V', logo: { kind: 'keep' } })).rejects.toBeInstanceOf(PeopleUnavailableError)
  })

  it('without the org client provisioned: unavailable, nothing thrown typed', async () => {
    const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
    await expect(gateway.saveOrgProfile({ name: 'Vega', logo: { kind: 'remove' } })).rejects.toBeInstanceOf(PeopleUnavailableError)
  })
})

describe('the local limit is the service limit', () => {
  it('ORG_LOGO_MAX_BYTES equals MAX_LOGO_BYTES of org/src/profile.ts', () => {
    const org = join(__dirname, '..', '..', 'org', 'src', 'profile.ts')
    expect(/export const MAX_LOGO_BYTES = (.+)\n/.exec(readFileSync(org, 'utf8'))?.[1]).toBe('1024 * 1024')
    expect(ORG_LOGO_MAX_BYTES).toBe(1024 * 1024)
  })
})
