import { describe, it, expect } from 'vitest'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { createPeopleClient, type PeopleClient } from '../src/acl/internal/escrow-client'
import type { AclTelemetry, DomainEvent, OrgProfile } from '../src/acl'

// ADR-118 (Proposto) dec. 7 (E4; PLANO-ADMIN 4a-2a, K2): the organization's name and logo. The org client's public
// reads (no Authorization); the ACL over them — a member reads #all's state from the sync and gets the change live; a
// guest reads the public route when the app opens and when the connection comes back; a failed read never throws
// and, with nothing read yet, is no profile (K2); the logo's bytes are downloaded again only when the hash changes,
// and reach the UI as a local object address (never the service's path); orgProfile.changed only on a change.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@lara:tayet.local'
const ORG = '!all:tayet.local'
const PROFILE = 'io.tayet.organization'
const H1 = '1'.repeat(64)
const H2 = '2'.repeat(64)

describe('createPeopleClient — the public reads of the organization profile (E4)', () => {
  const answering = (status: number, body: unknown) => {
    const seen: Array<{ url: string; init: RequestInit }> = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
    }) as typeof fetch
    return { client: createPeopleClient({ baseUrl: '/escrow/', token: 'tok', fetchFn }), seen }
  }

  it('GET /v1/org/profile with no Authorization; the body read by the shared rule', async () => {
    const { client, seen } = answering(200, { name: 'Estúdio Vega', logo: H1 })
    expect(await client.orgProfile()).toEqual({ name: 'Estúdio Vega', logo: H1 })
    expect(seen[0]!.url).toBe('/escrow/v1/org/profile')
    expect(seen[0]!.init.method).toBe('GET')
    expect(seen[0]!.init.headers).toBeUndefined()
  })

  it.each([
    [200, { name: null, logo: null }, { name: null, logo: null }],
    [200, { name: 'Vega', logo: 'mxc://x/y' }, { name: null, logo: null }],
    [200, { name: 'Vega' }, { name: null, logo: null }],
    [503, { error: 'profile_unavailable' }, undefined],
    [404, {}, undefined],
  ])('%i %j → %j', async (status, body, expected) => {
    expect(await answering(status, body).client.orgProfile()).toEqual(expected)
  })

  it('GET /v1/org/logo/<hash> with no Authorization: the bytes on 200, undefined otherwise', async () => {
    const ok = answering(200, 'PNGBYTES')
    const blob = await ok.client.logo(H1)
    expect(await blob!.text()).toBe('PNGBYTES')
    expect(ok.seen[0]!.url).toBe(`/escrow/v1/org/logo/${H1}`)
    expect(ok.seen[0]!.init.headers).toBeUndefined()
    expect(await answering(404, { error: 'not_found' }).client.logo(H1)).toBeUndefined()
  })

  it('the network and the deadline are undefined, never a throw', async () => {
    const net = (() => Promise.reject(new Error('net'))) as typeof fetch
    const down = createPeopleClient({ baseUrl: '/escrow', token: 't', fetchFn: net })
    expect(await down.orgProfile()).toBeUndefined()
    expect(await down.logo(H1)).toBeUndefined()
    const hanging = ((_u: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as typeof fetch
    expect(await createPeopleClient({ baseUrl: '/escrow', token: 't', fetchFn: hanging, timeoutMs: 5 }).orgProfile()).toBeUndefined()
  })
})

// The fake-client idiom of agent-policy-acl.test.ts. `profile` is the content of the profile state in #all
// (undefined: no event); `reads` answers the public route, one entry per read (undefined: a failed read); `logos`
// answers the logo downloads by hash (absent: the bytes; `fail`: a failed download).
function harness(
  opts: {
    profile?: Record<string, unknown>
    sender?: string
    joined?: boolean
    reads?: Array<{ name: string | null; logo: string | null } | undefined>
    failLogo?: (hash: string, attempt: number) => boolean
  } = {},
) {
  let profile = opts.profile
  let sender = opts.sender ?? '@system:tayet.local'
  let joined = opts.joined ?? true
  const reads = [...(opts.reads ?? [])]
  let publicReads = 0
  const downloads: string[] = []
  const profileEvent = () => ({
    getType: () => PROFILE,
    getStateKey: () => '',
    getContent: () => profile ?? {},
    getSender: () => sender,
    getRoomId: () => ORG,
  })
  const room = {
    roomId: ORG,
    getMyMembership: () => (joined ? 'join' : 'invite'),
    getCanonicalAlias: () => '#all:tayet.local',
    getMember: () => null,
    currentState: {
      roomId: ORG,
      getStateEvents: (type: string, key?: string) => {
        if (type === PROFILE && key === '') return profile === undefined ? null : profileEvent()
        return key === undefined ? [] : null
      },
    },
  }
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const fakeClient = {
    on: (e: unknown, h: (...args: unknown[]) => void) => handlers.set(String(e), h),
    off: () => {},
    getUserId: () => ME,
    getRooms: () => [room],
    getRoom: (id: string) => (id === ORG ? room : null),
    getAccountData: () => undefined,
  }
  const people: Partial<PeopleClient> = {
    orgProfile: async () => {
      publicReads += 1
      return reads.shift()
    },
    logo: async (hash: string) => {
      downloads.push(hash)
      const attempt = downloads.filter((h) => h === hash).length
      return opts.failLogo?.(hash, attempt) ? undefined : new Blob([hash], { type: 'image/png' })
    },
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = fakeClient
  ;(gateway as unknown as { people: Partial<PeopleClient> | undefined }).people = people
  ;(gateway as unknown as { wireEvents: (c: unknown) => void }).wireEvents(fakeClient)
  const changed: OrgProfile[] = []
  ;(gateway as unknown as { subscribe: (h: (e: DomainEvent) => void) => void }).subscribe((e) => {
    if (e.t === 'orgProfile.changed') changed.push(e.profile)
  })
  const connection = (cs: 'connected' | 'reconnecting' | 'offline') =>
    (gateway as unknown as { reportConnection: (s: string) => void }).reportConnection(cs)
  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
  }
  return {
    gateway,
    changed,
    downloads,
    publicReads: () => publicReads,
    connection,
    flush,
    setSender: (value: string) => {
      sender = value
    },
    syncProfile: async (content: Record<string, unknown>) => {
      profile = content
      handlers.get('RoomState.events')!(profileEvent(), room.currentState, null)
      await flush()
    },
    join: async () => {
      joined = true
      handlers.get('sync')!('SYNCING', null)
      await flush()
    },
  }
}

const K2 = { name: null, logoUrl: null }
const isBlob = (u: string | null | undefined) => typeof u === 'string' && u.startsWith('blob:')

describe('the ACL over the organization profile — a member, from #all (E4)', () => {
  it.each([
    [undefined, K2],
    [{ name: 'Estúdio Vega', logo: null }, { name: 'Estúdio Vega', logoUrl: null }],
    [{ name: '', logo: H1 }, K2],
    [{}, K2],
  ])('getOrgProfile: #all holds %j → %j', (profile, expected) => {
    expect(harness({ profile }).gateway.getOrgProfile()).toEqual(expected)
  })

  it('a profile from a member reads as no profile and starts no logo download', async () => {
    const profile = { name: 'Vereda', logo: H1 }
    const h = harness({ profile, sender: ME })
    await h.syncProfile(profile)
    expect(h.downloads).toEqual([])
    expect(h.gateway.getOrgProfile()).toEqual(K2)
  })

  it('a profile from system on another server reads as no profile', () => {
    const h = harness({ profile: { name: 'Vereda', logo: H1 }, sender: '@system:other.test' })
    expect(h.gateway.getOrgProfile()).toEqual(K2)
  })

  it('orgProfile.changed clears the loaded profile when the sender changes from system to a member', async () => {
    const profile = { name: 'Vereda', logo: H1 }
    const h = harness({ profile })
    await h.syncProfile(profile)
    expect(h.downloads).toEqual([H1])
    const loaded = h.gateway.getOrgProfile()
    expect(loaded.name).toBe('Vereda')
    expect(isBlob(loaded.logoUrl)).toBe(true)
    expect(h.changed.at(-1)).toEqual(loaded)
    h.setSender(ME)
    await h.syncProfile(profile)
    expect(h.changed.slice(-2)).toEqual([loaded, K2])
    expect(h.gateway.getOrgProfile()).toEqual(K2)
  })

  it('a logo arrives as a local object address, once downloaded; never the service path', async () => {
    const h = harness({ profile: { name: 'Vega', logo: H1 } })
    await h.syncProfile({ name: 'Vega', logo: H1 })
    expect(h.downloads).toEqual([H1])
    const p = h.gateway.getOrgProfile()
    expect(p.name).toBe('Vega')
    expect(isBlob(p.logoUrl)).toBe(true)
    expect(JSON.stringify(h.changed)).not.toContain('escrow')
    expect(h.changed.at(-1)).toEqual(p)
  })

  it('live through the sync, only on a change; the logo is downloaded again only when the hash changes', async () => {
    const h = harness({ profile: { name: 'Vega', logo: H1 } })
    await h.syncProfile({ name: 'Vega', logo: H1 })
    const first = h.gateway.getOrgProfile().logoUrl
    const reported = h.changed.length
    // The same content again (an echo, a re-save): nothing, and no download.
    await h.syncProfile({ name: 'Vega', logo: H1 })
    expect(h.changed).toHaveLength(reported)
    // The name alone changes: the same address, no download.
    await h.syncProfile({ name: 'Estúdio Vega', logo: H1 })
    expect(h.changed.at(-1)).toEqual({ name: 'Estúdio Vega', logoUrl: first })
    expect(h.downloads).toEqual([H1])
    // A new file: one download, a new address.
    await h.syncProfile({ name: 'Estúdio Vega', logo: H2 })
    expect(h.downloads).toEqual([H1, H2])
    const second = h.gateway.getOrgProfile().logoUrl
    expect(isBlob(second)).toBe(true)
    expect(second).not.toBe(first)
    // The logo removed: the monogram.
    await h.syncProfile({ name: 'Estúdio Vega', logo: null })
    expect(h.changed.at(-1)).toEqual({ name: 'Estúdio Vega', logoUrl: null })
    // Malformed content: no profile (K2), never half of one.
    await h.syncProfile({ name: 'Estúdio Vega' })
    expect(h.changed.at(-1)).toEqual(K2)
    // The first file back: downloaded again (its address was revoked when it was replaced).
    await h.syncProfile({ name: 'Estúdio Vega', logo: H1 })
    expect(h.downloads).toEqual([H1, H2, H1])
  })

  it('a download that fails leaves the monogram, with no retry loop; the next profile event tries again', async () => {
    const h = harness({ profile: { name: 'Vega', logo: H1 }, failLogo: (_h, attempt) => attempt === 1 })
    await h.syncProfile({ name: 'Vega', logo: H1 })
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
    await h.flush()
    expect(h.downloads).toEqual([H1])
    await h.syncProfile({ name: 'Vega', logo: H1 })
    expect(h.downloads).toEqual([H1, H1])
    expect(isBlob(h.gateway.getOrgProfile().logoUrl)).toBe(true)
  })

  it('a member does not read the public route, at open or when the connection comes back', async () => {
    const h = harness({ profile: { name: 'Vega', logo: null }, reads: [{ name: 'Other', logo: null }] })
    h.connection('connected')
    h.connection('reconnecting')
    h.connection('connected')
    await h.flush()
    expect(h.publicReads()).toBe(0)
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
  })

  it('the org client born after the first sync (as in connect): a member downloads the logo #all names when it is born', async () => {
    const h = harness({ profile: { name: 'Vega', logo: H1 } })
    const people = (h.gateway as unknown as { people: unknown }).people
    ;(h.gateway as unknown as { people: unknown }).people = undefined
    await h.syncProfile({ name: 'Vega', logo: H1 })
    expect(h.downloads).toEqual([])
    ;(h.gateway as unknown as { people: unknown }).people = people
    ;(h.gateway as unknown as { openOrgProfile: () => void }).openOrgProfile()
    await h.flush()
    expect(h.downloads).toEqual([H1])
    expect(isBlob(h.gateway.getOrgProfile().logoUrl)).toBe(true)
    expect(isBlob(h.changed.at(-1)?.logoUrl)).toBe(true)
    expect(h.publicReads()).toBe(0)
  })
})

describe('the ACL over the organization profile — a guest, from the public route (E4)', () => {
  it('uses the public profile before #all is joined even when the room holds a profile from another sender', async () => {
    const profile = { name: 'Vereda', logo: H1 }
    const h = harness({ joined: false, profile, sender: ME, reads: [{ name: 'Vega', logo: null }] })
    h.connection('connected')
    await h.flush()
    await h.syncProfile(profile)
    expect(h.publicReads()).toBe(1)
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
    expect(h.downloads).toEqual([])
  })

  it('reads the route when the app opens (the first connected), and reports it with the logo downloaded', async () => {
    const h = harness({ joined: false, reads: [{ name: 'Estúdio Vega', logo: H1 }] })
    expect(h.gateway.getOrgProfile()).toEqual(K2)
    h.connection('connected')
    await h.flush()
    expect(h.publicReads()).toBe(1)
    expect(h.downloads).toEqual([H1])
    const p = h.gateway.getOrgProfile()
    expect(p.name).toBe('Estúdio Vega')
    expect(isBlob(p.logoUrl)).toBe(true)
    expect(h.changed.at(-1)).toEqual(p)
  })

  it('reads again only when the connection comes back, with no live delivery in between', async () => {
    const h = harness({ joined: false, reads: [{ name: 'Vega', logo: null }, { name: 'Vega', logo: H2 }] })
    h.connection('connected')
    await h.flush()
    h.connection('connected')
    await h.flush()
    expect(h.publicReads()).toBe(1)
    h.connection('offline')
    h.connection('connected')
    await h.flush()
    expect(h.publicReads()).toBe(2)
    expect(h.downloads).toEqual([H2])
    expect(isBlob(h.gateway.getOrgProfile().logoUrl)).toBe(true)
  })

  it('the same answer on the way back reports nothing and downloads nothing', async () => {
    const same = { name: 'Vega', logo: H1 }
    const h = harness({ joined: false, reads: [same, same] })
    h.connection('connected')
    await h.flush()
    const reported = h.changed.length
    h.connection('reconnecting')
    h.connection('connected')
    await h.flush()
    expect(h.publicReads()).toBe(2)
    expect(h.downloads).toEqual([H1])
    expect(h.changed).toHaveLength(reported)
  })

  it('a failed read is no profile with nothing read yet (K2), and keeps the last read that answered', async () => {
    const h = harness({ joined: false, reads: [undefined, { name: 'Vega', logo: null }, undefined] })
    h.connection('connected')
    await h.flush()
    expect(h.gateway.getOrgProfile()).toEqual(K2)
    expect(h.changed).toEqual([])
    h.connection('reconnecting')
    h.connection('connected')
    await h.flush()
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
    h.connection('reconnecting')
    h.connection('connected')
    await h.flush()
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
    expect(h.changed).toHaveLength(1)
  })

  it('#all appearing (a member before the join) hands the source over to the state', async () => {
    const h = harness({ joined: false, profile: { name: 'Estúdio Vega', logo: null }, reads: [{ name: 'Vega', logo: null }] })
    h.connection('connected')
    await h.flush()
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
    await h.join()
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Estúdio Vega', logoUrl: null })
    expect(h.changed.at(-1)).toEqual({ name: 'Estúdio Vega', logoUrl: null })
  })

  it('the org client born after the first connected (as in connect): the open read happens when it is born', async () => {
    const h = harness({ joined: false, reads: [{ name: 'Vega', logo: null }] })
    const people = (h.gateway as unknown as { people: unknown }).people
    ;(h.gateway as unknown as { people: unknown }).people = undefined
    h.connection('connected')
    await h.flush()
    expect(h.publicReads()).toBe(0)
    ;(h.gateway as unknown as { people: unknown }).people = people
    ;(h.gateway as unknown as { openOrgProfile: () => void }).openOrgProfile()
    await h.flush()
    expect(h.publicReads()).toBe(1)
    expect(h.gateway.getOrgProfile()).toEqual({ name: 'Vega', logoUrl: null })
  })

  it('a member: no open read', async () => {
    const h = harness({ profile: { name: 'Vega', logo: null }, reads: [{ name: 'Other', logo: null }] })
    ;(h.gateway as unknown as { openOrgProfile: () => void }).openOrgProfile()
    await h.flush()
    expect(h.publicReads()).toBe(0)
  })

  it('without the org client (no service provisioned): no read, no profile', async () => {
    const h = harness({ joined: false })
    ;(h.gateway as unknown as { people: unknown }).people = undefined
    h.connection('connected')
    await h.flush()
    expect(h.gateway.getOrgProfile()).toEqual(K2)
  })
})
