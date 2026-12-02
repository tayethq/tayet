import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import {
  admitMember,
  compatToken,
  ESCROW_URL,
  hs,
  joinOrgRoom,
  mintOidcSession,
  orgRoom,
  registerUser,
  stackUp,
  until,
} from '../support/stack.ts'

// The org service in the dev-stack, behind the router: its own MAS clients work —
// the introspection client resolves a real token and the admin client reads the admin flag — and the
// router sends each path to its process. `alice` is the dev-stack's org admin (promote_org_admin).

const UP = stackUp()
const PASSWORD = 'orgpass123'

const me = (token?: string): Promise<Response> =>
  fetch(`${ESCROW_URL}/v1/people/me`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })

describe.skipIf(!UP)('org service against the dev-stack', () => {
  it('without a token, people/me and secret are both 401 (each from its own process)', async () => {
    const res = await me()
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expect((await fetch(`${ESCROW_URL}/v1/secret`)).status).toBe(401)
  })

  it('a new account: introspection by the org client, admin flag false by the org admin client', async () => {
    const username = `org-${randomBytes(4).toString('hex')}`
    registerUser(username, PASSWORD)
    const session = await mintOidcSession(username, PASSWORD)
    const res = await me(session.accessToken)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ admin: false })
  })

  it('the org admin reads admin: true', async () => {
    const session = await mintOidcSession('alice', 'alicepass123')
    const res = await me(session.accessToken)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ admin: true })
  })

  it('a path the router keeps for the escrow does not reach the org', async () => {
    const res = await fetch(`${ESCROW_URL}/v1/account/revoke-others`, { method: 'POST' })
    expect(res.status).toBe(401)
  })
})

// The admin role against the real MAS and #all. Only fresh accounts are targets: never alice nor the
// E2E admin accounts. The bulk read time goes to stdout for the run's record.
describe.skipIf(!UP)('admin role against the dev-stack', () => {
  const call = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${ESCROW_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const readAccess = async (token: string): Promise<{ admins: string[]; withoutAccess: string[] }> => {
    const started = performance.now()
    const res = await call(token, 'GET', '/v1/org/access')
    console.log(`org.access bulk read: ${Math.round(performance.now() - started)} ms`)
    expect(res.status).toBe(200)
    return (await res.json()) as { admins: string[]; withoutAccess: string[] }
  }
  const adminPath = (mxid: string): string => `/v1/people/${encodeURIComponent(mxid)}/admin`

  it('invite, access, promote, demote and remove fresh accounts', async () => {
    const { accessToken: token } = await mintOidcSession('alice', 'alicepass123')
    const tag = randomBytes(4).toString('hex')
    const invited: string[] = []
    try {
      const memberRes = await call(token, 'POST', '/v1/people', { email: `m-${tag}@org-gate.test`, name: `Member ${tag}`, kind: 'member' })
      expect(memberRes.status).toBe(201)
      const memberId = ((await memberRes.json()) as { userId: string }).userId
      invited.push(memberId)
      const guestRes = await call(token, 'POST', '/v1/people', { email: `g-${tag}@org-gate.test`, name: `Guest ${tag}`, kind: 'guest' })
      expect(guestRes.status).toBe(201)
      const guestId = ((await guestRes.json()) as { userId: string }).userId
      invited.push(guestId)
      const alice = memberId.replace(/^@[^:]+/, '@alice')

      const before = await readAccess(token)
      expect(before.withoutAccess).toEqual(expect.arrayContaining([memberId, guestId]))
      expect(before.admins).toContain(alice)
      expect(before.withoutAccess).not.toContain(alice)

      for (let i = 0; i < 2; i += 1) {
        const res = await call(token, 'PUT', adminPath(memberId))
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ userId: memberId, admin: true })
      }
      expect((await readAccess(token)).admins).toContain(memberId)

      const guest = await call(token, 'PUT', adminPath(guestId))
      expect(guest.status).toBe(409)
      expect(await guest.json()).toEqual({ reason: 'not_member', userId: guestId })

      for (let i = 0; i < 2; i += 1) {
        const res = await call(token, 'DELETE', adminPath(memberId))
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ userId: memberId, admin: false })
      }
      expect((await readAccess(token)).admins).not.toContain(memberId)
    } finally {
      for (const id of invited) {
        expect((await call(token, 'DELETE', `/v1/people/${encodeURIComponent(id)}`)).status).toBe(200)
      }
    }
  }, 120_000)
})

// The organization's name and logo against the dev-stack: the save writes the state in #all as `system`,
// a joined member gets it by /sync, the public reads answer the name, the hash and the same bytes, and
// neither an admin nor a member writes the state directly. The state is shared by the stack and cannot
// be deleted: a profile that existed before is put back (its logo re-uploaded); otherwise the suite
// leaves its own name with no logo, so the file is swept.
describe.skipIf(!UP)('organization name and logo against the dev-stack', () => {
  const PROFILE = 'io.tayet.organization'
  // A real 1×1 PNG.
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const tag = randomBytes(3).toString('hex')
  let alice: string
  let aliceHs: string
  let bob: { id: string; compat: string; oidc: string }
  let room: string
  let before: { name: string | null; logo: string | null }
  let beforeLogo: { bytes: Buffer; type: string } | undefined

  const org = (token: string | null, method: string, path: string, body?: Buffer | object, type?: string): Promise<Response> =>
    fetch(`${ESCROW_URL}${path}`, {
      method,
      headers: {
        ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': type ?? 'application/json' } : {}),
      },
      ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }),
    })
  const statePath = (): string => `/rooms/${encodeURIComponent(room)}/state/${PROFILE}/`
  const filter = (): string => encodeURIComponent(JSON.stringify({ room: { rooms: [room] } }))

  beforeAll(async () => {
    alice = (await mintOidcSession('alice', 'alicepass123')).accessToken
    aliceHs = compatToken('alice')
    await joinOrgRoom(aliceHs)
    room = await orgRoom()
    const name = `pn${tag}`
    registerUser(name, PASSWORD)
    const compat = compatToken(name)
    await admitMember(name, compat)
    bob = { id: `@${name}:tayet.local`, compat, oidc: (await mintOidcSession(name, PASSWORD)).accessToken }
    const res = await org(null, 'GET', '/v1/org/profile')
    expect(res.status).toBe(200)
    before = (await res.json()) as typeof before
    console.log(`organization profile before: ${before.name === null ? 'absent' : 'present'}, logo ${before.logo === null ? 'none' : 'set'}`)
    if (before.logo !== null) {
      const logo = await org(null, 'GET', `/v1/org/logo/${before.logo}`)
      beforeLogo = { bytes: Buffer.from(await logo.arrayBuffer()), type: logo.headers.get('content-type') ?? '' }
    }
  }, 180_000)

  afterAll(async () => {
    let logo: string | null = null
    if (beforeLogo !== undefined) {
      logo = ((await (await org(alice, 'POST', '/v1/org/logo', beforeLogo.bytes, beforeLogo.type)).json()) as { logo: string }).logo
    }
    await org(alice, 'PUT', '/v1/org/profile', { name: before.name ?? `Org ${tag}`, logo }).catch(() => undefined)
    await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(bob.id)}`).catch(() => undefined)
  }, 120_000)

  it('save writes the state as system; a member gets it by /sync; the public reads give the name, the hash and the bytes', async () => {
    // Where the member's sync stands before the save.
    const first = await hs<{ next_batch: string }>(bob.compat, 'GET', `/sync?timeout=0&filter=${filter()}`)
    expect(first.status).toBe(200)
    let since = first.body.next_batch

    const uploaded = await org(alice, 'POST', '/v1/org/logo', PNG, 'image/png')
    expect(uploaded.status).toBe(200)
    const { logo } = (await uploaded.json()) as { logo: string }
    expect(logo).toBe(createHash('sha256').update(PNG).digest('hex'))

    const name = `Org ${tag}`
    const saved = await org(alice, 'PUT', '/v1/org/profile', { name: `  ${name}  `, logo })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ name, logo })

    type Sync = { next_batch: string; rooms?: { join?: Record<string, { state?: { events: Ev[] }; timeline?: { events: Ev[] } }> } }
    type Ev = { type: string; state_key?: string; content: Record<string, unknown> }
    const content = await until(async () => {
      const res = await hs<Sync>(bob.compat, 'GET', `/sync?timeout=5000&since=${encodeURIComponent(since)}&filter=${filter()}`)
      expect(res.status).toBe(200)
      since = res.body.next_batch
      const joined = res.body.rooms?.join?.[room]
      const events = [...(joined?.state?.events ?? []), ...(joined?.timeline?.events ?? [])]
      return events.find((e) => e.type === PROFILE && e.state_key === '')?.content
    }, 30_000, 'the organization state in the member sync')
    expect(content).toEqual({ name, logo })

    const read = await org(null, 'GET', '/v1/org/profile')
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({ name, logo })
    const bytes = await org(null, 'GET', `/v1/org/logo/${logo}`)
    expect(bytes.status).toBe(200)
    expect(bytes.headers.get('content-type')).toBe('image/png')
    expect(bytes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(Buffer.from(await bytes.arrayBuffer())).toEqual(PNG)
  }, 120_000)

  it('only system writes the state: member and admin get 403 on a direct write to #all, and 403 from the org', async () => {
    expect((await hs(bob.compat, 'PUT', statePath(), { name: 'x', logo: null })).status).toBe(403)
    expect((await hs(aliceHs, 'PUT', statePath(), { name: 'x', logo: null })).status).toBe(403)
    expect((await org(bob.oidc, 'PUT', '/v1/org/profile', { name: 'x', logo: null })).status).toBe(403)
    expect((await org(bob.oidc, 'POST', '/v1/org/logo', PNG, 'image/png')).status).toBe(403)
  }, 120_000)
})
