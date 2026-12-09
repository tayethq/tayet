import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createOrgServer } from '../../src/server.ts'
import { createGroups } from '../../src/groups.ts'
import { createProfile } from '../../src/profile.ts'
import { jsonlAudit } from '../../src/audit.ts'
import { masAdmin } from '../../src/mas-admin.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { createPeople, randomLocalpart, systemWriter } from '../../src/people.ts'
import { homeserver } from '../../src/synapse.ts'
import { fakeFetch, fakeIntrospector, PROVIDER, SERVER, seed } from '../support/fake-org.ts'

// The org service's own surface: liveness, and nothing of the escrow's.

let dir: string
let server: Server
let base: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'org-server-'))
  const fake = seed()
  const fetchFn = fakeFetch(fake)
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = jsonlAudit(join(dir, 'audit.jsonl'))
  const exits = exitWorker({ dir: join(dir, 'exits'), masAdmin: admin, synapse })
  const agents = createAgents({ masAdmin: admin, synapse, audit, exits, randomId: randomLocalpart, serverName: SERVER })
  server = createOrgServer({
    groups: createGroups({ masAdmin: admin, synapse, audit, serverName: SERVER, asSystem: systemWriter({ masAdmin: admin, synapse, serverName: SERVER }) }),
    profile: createProfile({ masAdmin: admin, synapse, audit, serverName: SERVER, storeDir: dir }),
    introspector: fakeIntrospector(fake),
    audit,
    people: createPeople({ masAdmin: admin, synapse, audit, randomId: randomLocalpart, serverName: SERVER, providerId: PROVIDER, custodyUsername: 'cofre', agents: agents.cascade }),
    agents,
    admins: createAdmins({ masAdmin: admin, synapse, audit, serverName: SERVER, custodyUsername: 'cofre' }),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((r) => server.close(r))
  await rm(dir, { recursive: true, force: true })
})

describe('org server', () => {
  it('GET /healthz → 200 without a token, and is not audited', async () => {
    const res = await fetch(`${base}/healthz`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => '')).toBe('')
  })

  it.each([
    ['GET', '/v1/secret'],
    ['PUT', '/v1/sessions'],
    ['POST', '/v1/account/revoke-others'],
    ['GET', '/v1/people'],
  ])('%s %s → 404', async (method, path) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer tok-alice' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })

  // ADR-120 dec. 10: the two routes of the operator, matched before /v1/agents/:userId.
  const agent = encodeURIComponent(`@a-agentlocalab:${SERVER}`)
  const lines = async (): Promise<Array<Record<string, unknown>>> =>
    (await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)

  it.each([
    ['GET', `/v1/agents/${agent}/conversations`, 'agents.conversations'],
    ['DELETE', `/v1/agents/${agent}/conversations/${encodeURIComponent(`!r1:${SERVER}`)}`, 'agents.leave'],
  ])('%s %s reaches its verb (403 for a caller who does not operate the agent)', async (method, path, verb) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer tok-bob' } })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect((await lines()).at(-1)).toMatchObject({ verb, actor: 'bob', target: `@a-agentlocalab:${SERVER}`, outcome: 'forbidden' })
  })

  it.each([
    ['POST', `/v1/agents/${agent}/conversations`],
    ['DELETE', `/v1/agents/${agent}/conversations`],
    ['GET', `/v1/agents/${agent}/conversations/${encodeURIComponent(`!r1:${SERVER}`)}`],
    ['PATCH', `/v1/agents/${agent}/conversations/${encodeURIComponent(`!r1:${SERVER}`)}`],
    ['DELETE', `/v1/agents/${agent}/conversations/!r1:${SERVER}/extra`],
  ])('%s %s → 404 not_found, no audit', async (method, path) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer tok-bob' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
    expect(await lines()).toEqual([])
  })

  it('without a token → 401 on both routes', async () => {
    expect((await fetch(`${base}/v1/agents/${agent}/conversations`)).status).toBe(401)
    expect((await fetch(`${base}/v1/agents/${agent}/conversations/x`, { method: 'DELETE' })).status).toBe(401)
  })
})
