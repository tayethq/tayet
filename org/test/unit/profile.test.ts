import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createOrgServer } from '../../src/server.ts'
import { createGroups } from '../../src/groups.ts'
import { jsonlAudit } from '../../src/audit.ts'
import { masAdmin } from '../../src/mas-admin.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { createPeople, randomLocalpart, systemWriter } from '../../src/people.ts'
import { createProfile, MAX_LOGO_BYTES, MAX_PENDING_LOGOS, PROFILE_EVENT, profileOf, sniffFormat, type Profile } from '../../src/profile.ts'
import { homeserver, type OrgHomeserver } from '../../src/synapse.ts'
import { fakeFetch, fakeIntrospector, PROVIDER, ROOM, SERVER, seed, type Fake } from '../support/fake-org.ts'
import { fakeNameClaims } from '../support/fake-names.ts'

// The organization's name and logo: the two public reads, the upload, the save, the boot read and its
// generation, against the fakes of fake-org.ts.

const STATE_KEY = `${PROFILE_EVENT}|`
const STATE_PUT = `PUT /_matrix/client/v3/rooms/${ROOM}/state/${PROFILE_EVENT}/`
const STATE_GET = `GET /_matrix/client/v3/rooms/${ROOM}/state/${PROFILE_EVENT}/`

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png body')])
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body')])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 body')])
const GIF = Buffer.from('GIF89a gif body')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

let dir: string
let server: Server | undefined
let base: string
let fake: Fake
let profile: Profile | undefined
let waits: Array<() => void>

async function start(opts: { boot?: boolean } = {}): Promise<{ booted: Promise<void> }> {
  const fetchFn = fakeFetch(fake)
  const claims = fakeNameClaims()
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = jsonlAudit(join(dir, 'audit.jsonl'))
  const exits = exitWorker({ dir: join(dir, 'exits'), masAdmin: admin, synapse })
  const agents = createAgents({ names: claims, masAdmin: admin, synapse, audit, exits, randomId: randomLocalpart, serverName: SERVER })
  const service = createProfile({
    masAdmin: admin,
    synapse,
    audit,
    serverName: SERVER,
    storeDir: dir,
    wait: () => new Promise<void>((r) => waits.push(r)),
  })
  profile = service
  const srv = createOrgServer({
    groups: createGroups({ names: claims, claimsReady: () => true, masAdmin: admin, synapse, audit, serverName: SERVER, asSystem: systemWriter({ masAdmin: admin, synapse, serverName: SERVER }) }),
    introspector: fakeIntrospector(fake),
    audit,
    people: createPeople({ names: claims, withPerson: claims.withPerson, masAdmin: admin, synapse, audit, randomId: randomLocalpart, serverName: SERVER, providerId: PROVIDER, custodyUsername: 'cofre', agents: agents.cascade }),
    agents,
    admins: createAdmins({ masAdmin: admin, synapse, audit, serverName: SERVER, custodyUsername: 'cofre' }),
    profile: service,
  })
  server = srv
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const booted = service.start()
  if (opts.boot !== false) await booted
  return { booted }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'org-profile-'))
  fake = seed()
  waits = []
  server = undefined
  profile = undefined
})

afterEach(async () => {
  profile?.stop()
  waits.forEach((w) => w())
  const srv = server
  if (srv !== undefined) await new Promise((r) => srv.close(r))
  await rm(dir, { recursive: true, force: true })
})

const lines = async (): Promise<Array<Record<string, unknown>>> =>
  (await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)

const upload = (bytes: Buffer, contentType: string | null, token = 'tok-alice'): Promise<Response> =>
  fetch(`${base}/v1/org/logo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(contentType === null ? {} : { 'Content-Type': contentType }) },
    body: new Uint8Array(bytes),
  })

const save = (body: unknown, token = 'tok-alice'): Promise<Response> =>
  fetch(`${base}/v1/org/profile`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const logoFiles = async (): Promise<string[]> => (await readdir(join(dir, 'logo')).catch(() => [] as string[])).sort()

describe('format and content', () => {
  it('sniffs PNG, JPEG and WebP by their signature bytes, and nothing else', () => {
    expect(sniffFormat(PNG)).toBe('png')
    expect(sniffFormat(JPEG)).toBe('jpeg')
    expect(sniffFormat(WEBP)).toBe('webp')
    expect(sniffFormat(GIF)).toBeNull()
    expect(sniffFormat(Buffer.alloc(0))).toBeNull()
    expect(sniffFormat(Buffer.from('RIFF\0\0\0\0WAVE'))).toBeNull()
  })

  it('reads the state strictly: absent or malformed is no profile', () => {
    const hash = sha(PNG)
    expect(profileOf(null)).toEqual({ name: null, logo: null })
    expect(profileOf({ name: 'Acme', logo: hash })).toEqual({ name: 'Acme', logo: hash })
    expect(profileOf({ name: 'Acme', logo: null })).toEqual({ name: 'Acme', logo: null })
    expect(profileOf({})).toEqual({ name: null, logo: null })
    expect(profileOf({ name: 'Acme' })).toEqual({ name: null, logo: null })
    expect(profileOf({ name: ' Acme', logo: null })).toEqual({ name: null, logo: null })
    expect(profileOf({ name: 'Acme', logo: '../etc' })).toEqual({ name: null, logo: null })
    expect(profileOf({ name: 'Acme', logo: null, extra: 1 })).toEqual({ name: null, logo: null })
  })
})

describe('POST /v1/org/logo', () => {
  it.each([
    ['image/png', PNG],
    ['image/jpeg', JPEG],
    ['image/webp', WEBP],
  ])('%s: stores the original bytes under their sha256 and answers { logo }', async (type, bytes) => {
    await start()
    const res = await upload(bytes, type)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ logo: sha(bytes) })
    expect(await readFile(join(dir, 'logo', sha(bytes)))).toEqual(bytes)
    // Stored, not referenced: the state is untouched.
    expect(fake.state.has(STATE_KEY)).toBe(false)
    expect((await lines()).at(-1)).toMatchObject({ verb: 'org.logo', actor: 'alice', outcome: 'created' })
    expect(JSON.stringify(await lines())).not.toContain(sha(bytes))
  })

  it.each([
    ['bytes and Content-Type disagree', PNG, 'image/jpeg'],
    ['WebP bytes declared as PNG', WEBP, 'image/png'],
    ['an unsupported format', GIF, 'image/gif'],
    ['an unsupported format declared as PNG', GIF, 'image/png'],
    ['no Content-Type', PNG, null],
    ['an empty body', Buffer.alloc(0), 'image/png'],
  ])('400 for %s, and nothing stored', async (_, bytes, type) => {
    await start()
    const res = await upload(bytes, type)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_request' })
    expect(await logoFiles()).toEqual([])
  })

  it('accepts exactly 1 MB and refuses one byte more with 413', async () => {
    await start()
    const max = Buffer.concat([PNG, Buffer.alloc(MAX_LOGO_BYTES - PNG.length)])
    expect((await upload(max, 'image/png')).status).toBe(200)
    const over = Buffer.concat([max, Buffer.alloc(1)])
    const res = await upload(over, 'image/png')
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ error: 'too_large' })
    expect(await logoFiles()).toEqual([sha(max)])
  })

  it('403 for a member who is not an admin, before the bytes land', async () => {
    await start()
    const res = await upload(PNG, 'image/png', 'tok-bob')
    expect(res.status).toBe(403)
    expect(await logoFiles()).toEqual([])
    expect((await lines()).at(-1)).toMatchObject({ verb: 'org.logo', actor: 'bob', outcome: 'forbidden' })
  })

  it('401 without a token', async () => {
    await start()
    const res = await fetch(`${base}/v1/org/logo`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(PNG) })
    expect(res.status).toBe(401)
  })
})

describe('PUT /v1/org/profile', () => {
  it('writes the state as system, then the public read answers the new profile', async () => {
    await start()
    const logo = ((await (await upload(PNG, 'image/png')).json()) as { logo: string }).logo
    const res = await save({ name: 'Acme', logo })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ name: 'Acme', logo })
    expect(fake.state.get(STATE_KEY)).toEqual({ name: 'Acme', logo })
    expect(await (await fetch(`${base}/v1/org/profile`)).json()).toEqual({ name: 'Acme', logo })
    const line = (await lines()).at(-1)!
    expect(line).toMatchObject({ verb: 'org.profile', actor: 'alice', outcome: 'updated', fields: ['name', 'logo'] })
    // Which fields changed, never the values.
    expect(JSON.stringify(line)).not.toContain('Acme')
    expect(JSON.stringify(line)).not.toContain(logo)
  })

  it.each([
    ['0 code points', '', 400],
    ['only spaces', '   ', 400],
    ['1 code point', 'A', 200],
    ['40 code points (surrogate pairs count once)', '😀'.repeat(40), 200],
    ['41 code points', '😀'.repeat(41), 400],
    ['41 ASCII characters', 'a'.repeat(41), 400],
  ])('name with %s → %i', async (_, name, status) => {
    await start()
    const res = await save({ name, logo: null })
    expect(res.status).toBe(status)
    if (status === 400) expect(fake.state.has(STATE_KEY)).toBe(false)
  })

  it('trims the name at both ends; 40 code points after the trim are fine', async () => {
    await start()
    const res = await save({ name: `  ${'b'.repeat(40)}  `, logo: null })
    expect(res.status).toBe(200)
    expect(fake.state.get(STATE_KEY)).toEqual({ name: 'b'.repeat(40), logo: null })
  })

  it.each([
    ['a hash with no file', { name: 'Acme', logo: 'a'.repeat(64) }],
    ['a malformed hash', { name: 'Acme', logo: '../audit.jsonl' }],
    ['an unknown field', { name: 'Acme', logo: null, color: 'x' }],
    ['a missing logo', { name: 'Acme' }],
    ['a non-string name', { name: 7, logo: null }],
  ])('400 for %s', async (_, body) => {
    await start()
    const res = await save(body)
    expect(res.status).toBe(400)
    expect(fake.state.has(STATE_KEY)).toBe(false)
  })

  it('403 for a member who is not an admin', async () => {
    await start()
    const res = await save({ name: 'Acme', logo: null }, 'tok-bob')
    expect(res.status).toBe(403)
    expect(fake.state.has(STATE_KEY)).toBe(false)
    expect((await lines()).at(-1)).toMatchObject({ verb: 'org.profile', actor: 'bob', outcome: 'forbidden' })
  })

  it('state write fails → 502; the public read, the old logo and the new upload are all untouched', async () => {
    await start()
    const first = ((await (await upload(PNG, 'image/png')).json()) as { logo: string }).logo
    expect((await save({ name: 'Acme', logo: first })).status).toBe(200)
    const second = ((await (await upload(JPEG, 'image/jpeg')).json()) as { logo: string }).logo
    fake.failing.add(STATE_PUT)
    const res = await save({ name: 'Other', logo: second })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'admin_unavailable' })
    expect(fake.state.get(STATE_KEY)).toEqual({ name: 'Acme', logo: first })
    expect(await (await fetch(`${base}/v1/org/profile`)).json()).toEqual({ name: 'Acme', logo: first })
    expect(await logoFiles()).toEqual([first, second].sort())
    expect((await lines()).at(-1)).toMatchObject({ verb: 'org.profile', outcome: 'error' })
    // The same save can be repeated once the homeserver is back.
    fake.failing.delete(STATE_PUT)
    expect((await save({ name: 'Other', logo: second })).status).toBe(200)
  })

  it('the orphan goes on the next successful save', async () => {
    await start()
    const first = ((await (await upload(PNG, 'image/png')).json()) as { logo: string }).logo
    const unused = ((await (await upload(WEBP, 'image/webp')).json()) as { logo: string }).logo
    expect((await save({ name: 'Acme', logo: first })).status).toBe(200)
    expect(await logoFiles()).toEqual([first])
    expect((await fetch(`${base}/v1/org/logo/${unused}`)).status).toBe(404)
    expect((await save({ name: 'Acme', logo: null })).status).toBe(200)
    expect(await logoFiles()).toEqual([])
    expect((await lines()).at(-1)).toMatchObject({ outcome: 'updated', fields: ['logo'] })
  })
})

describe('public reads', () => {
  it('GET /v1/org/profile with no state in #all → { name: null, logo: null }, no auth, no audit', async () => {
    await start()
    const res = await fetch(`${base}/v1/org/profile`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ name: null, logo: null })
    expect(await lines()).toEqual([])
  })

  it('reads the state written before the boot', async () => {
    fake.state.set(STATE_KEY, { name: 'Acme', logo: null })
    await start()
    expect(await (await fetch(`${base}/v1/org/profile`)).json()).toEqual({ name: 'Acme', logo: null })
  })

  it('never reads the Authorization header: a bogus or idp-down token still gets the profile, no MAS session', async () => {
    await start()
    const minted = fake.sessions.length
    for (const token of ['nonsense', 'tok-idp-down']) {
      const res = await fetch(`${base}/v1/org/profile`, { headers: { Authorization: `Bearer ${token}` } })
      expect(res.status).toBe(200)
    }
    expect(fake.sessions.length).toBe(minted)
    expect(await lines()).toEqual([])
  })

  it('GET /v1/org/logo/<hash>: the bytes, the format, immutable cache; unknown or malformed hash → 404', async () => {
    await start()
    const logo = ((await (await upload(WEBP, 'image/webp')).json()) as { logo: string }).logo
    expect((await save({ name: 'Acme', logo })).status).toBe(200)
    const res = await fetch(`${base}/v1/org/logo/${logo}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(WEBP)
    expect((await fetch(`${base}/v1/org/logo/${'0'.repeat(64)}`)).status).toBe(404)
    expect((await fetch(`${base}/v1/org/logo/..%2Faudit.jsonl`)).status).toBe(404)
    expect((await fetch(`${base}/v1/org/logo/${logo.toUpperCase()}`)).status).toBe(404)
  })

  it('503 profile_unavailable until the boot read lands, then the retry fills it', async () => {
    fake.state.set(STATE_KEY, { name: 'Acme', logo: null })
    fake.failing.add(STATE_GET)
    const { booted } = await start({ boot: false })
    await expect.poll(() => waits.length).toBe(1)
    const res = await fetch(`${base}/v1/org/profile`)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'profile_unavailable' })
    // Still failing: another wait, the read keeps trying.
    waits.shift()!()
    await expect.poll(() => waits.length).toBe(1)
    expect((await fetch(`${base}/v1/org/profile`)).status).toBe(503)
    fake.failing.delete(STATE_GET)
    waits.shift()!()
    await booted
    expect(await (await fetch(`${base}/v1/org/profile`)).json()).toEqual({ name: 'Acme', logo: null })
  })
})

describe('the in-memory copy and its generation', () => {
  it('a boot read in flight does not overwrite a save that landed meanwhile', async () => {
    const stateMap = new Map<string, Record<string, unknown>>([[STATE_KEY, { name: 'Old', logo: null }]])
    let releaseBoot!: () => void
    const bootGate = new Promise<void>((r) => (releaseBoot = r))
    let reads = 0
    const synapse = {
      async getState(_t: string, _r: string, type: string, key: string) {
        reads += 1
        const snapshot = stateMap.get(`${type}|${key}`) ?? null
        // The first read is the boot read: it took its snapshot, then stalls.
        if (reads === 1) await bootGate
        return snapshot
      },
      putState(_t: string, _r: string, type: string, key: string, content: object) {
        stateMap.set(`${type}|${key}`, content as Record<string, unknown>)
        return Promise.resolve()
      },
    } as unknown as OrgHomeserver
    const audit = jsonlAudit(join(dir, 'audit.jsonl'))
    const local = createProfile({
      masAdmin: { isAdmin: (u: string) => Promise.resolve(u === 'alice') } as unknown as Parameters<typeof createProfile>[0]['masAdmin'],
      synapse,
      audit,
      serverName: SERVER,
      storeDir: dir,
      asSystem: (write) => write('tok-system', ROOM),
    })
    const booted = local.start()
    await expect.poll(() => reads).toBe(1)
    const res = await local.save({ name: 'New', logo: null }, { sub: 'sub-alice', username: 'alice' })
    expect(res.status).toBe(200)
    expect(local.current()).toEqual({ name: 'New', logo: null })
    releaseBoot()
    await booted
    expect(local.current()).toEqual({ name: 'New', logo: null })
  })
})

describe('the cap on uploaded logos the state does not reference', () => {
  // Distinct PNGs; each upload gets an mtime one minute after the previous one, so "oldest" is explicit.
  const png = (i: number): Buffer => Buffer.concat([PNG, Buffer.from(`#${i}`)])
  const t0 = Date.now() / 1000 - 3600
  async function uploadAged(i: number): Promise<string> {
    const res = await upload(png(i), 'image/png')
    expect(res.status).toBe(200)
    const { logo } = (await res.json()) as { logo: string }
    await utimes(join(dir, 'logo', logo), t0 + i * 60, t0 + i * 60)
    return logo
  }

  it('keeps 10 pending; the 11th upload removes the oldest before it is written', async () => {
    await start()
    expect(MAX_PENDING_LOGOS).toBe(10)
    const hashes: string[] = []
    for (let i = 0; i < 10; i += 1) hashes.push(await uploadAged(i))
    expect(await logoFiles()).toEqual([...hashes].sort())
    const eleventh = await uploadAged(10)
    expect(await logoFiles()).toEqual([...hashes.slice(1), eleventh].sort())
    expect((await fetch(`${base}/v1/org/logo/${hashes[0]!}`)).status).toBe(404)
    // A 12th: the next oldest goes.
    const twelfth = await uploadAged(11)
    expect(await logoFiles()).toEqual([...hashes.slice(2), eleventh, twelfth].sort())
  })

  it('the file the state references never goes, and does not count toward the 10', async () => {
    await start()
    // The saved logo is the oldest file of all.
    const saved = await uploadAged(0)
    expect((await save({ name: 'Acme', logo: saved })).status).toBe(200)
    const pending: string[] = []
    for (let i = 1; i <= 11; i += 1) pending.push(await uploadAged(i))
    const files = await logoFiles()
    expect(files).toContain(saved)
    expect(files).toEqual([saved, ...pending.slice(1)].sort())
    expect(fake.state.get(STATE_KEY)).toEqual({ name: 'Acme', logo: saved })
  })

  it('re-uploading a pending file removes nothing', async () => {
    await start()
    const hashes: string[] = []
    for (let i = 0; i < 10; i += 1) hashes.push(await uploadAged(i))
    expect((await upload(png(0), 'image/png')).status).toBe(200)
    expect(await logoFiles()).toEqual([...hashes].sort())
  })

  it('counts only hash files in logo/: the audit, exits/, a temporary and another name are ignored and kept', async () => {
    await start()
    await mkdir(join(dir, 'logo'), { recursive: true })
    await mkdir(join(dir, 'exits'), { recursive: true })
    await writeFile(join(dir, 'exits', 'a-agent.json'), '{}')
    await writeFile(join(dir, 'logo', `.${'f'.repeat(64)}.abc.tmp`), 'partial')
    await writeFile(join(dir, 'logo', 'README'), 'x')
    const hashes: string[] = []
    for (let i = 0; i < 10; i += 1) hashes.push(await uploadAged(i))
    const all = await readdir(join(dir, 'logo'))
    expect(all).toEqual(expect.arrayContaining(['README', `.${'f'.repeat(64)}.abc.tmp`, ...hashes]))
    expect(all).toHaveLength(12)
    expect(await readFile(join(dir, 'exits', 'a-agent.json'), 'utf8')).toBe('{}')
    expect((await lines()).some((l) => l.verb === 'org.logo')).toBe(true)
  })
})
