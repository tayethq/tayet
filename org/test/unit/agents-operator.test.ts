import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createOrgServer } from '../../src/server.ts'
import { createGroups } from '../../src/groups.ts'
import { createProfile } from '../../src/profile.ts'
import { jsonlAudit } from '../../src/audit.ts'
import { masAdmin } from '../../src/mas-admin.ts'
import { createPeople, systemWriter } from '../../src/people.ts'
import { createAdmins } from '../../src/admins.ts'
import { createAgents } from '../../src/agents.ts'
import { exitWorker } from '../../src/exits.ts'
import { homeserver } from '../../src/synapse.ts'
import { fakeFetch, fakeIntrospector, ME, PROVIDER, ROOM, SERVER, seed, type Fake } from '../support/fake-org.ts'
import { fakeNameClaims } from '../support/fake-names.ts'

// ADR-120 dec. 6, 10 and 15, subslice 2c-1: the current operator reads the agent's conversations, takes
// it out of one (a single exit with `operator`), edits and removes it; against fake-org.ts.

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
const AGENT = 'a-agentlocalab'
const AGENT_MXID = `@${AGENT}:${SERVER}`
const AGENT_KEY = `${ME}|${AGENT}:${SERVER}`
const mxid = (u: string): string => `@${u}:${SERVER}`
const R1 = `!r1:${SERVER}`
const R2 = `!r2:${SERVER}`
const R3 = `!r3:${SERVER}`

let dir: string
let server: Server | undefined
let base: string
let fake: Fake
let sleeps: number[]
// Called after each Synapse/MAS answer, with the call: the hook the race tests use. It may hold the answer.
let afterCall: ((call: string, body: Record<string, unknown>) => void | Promise<void>) | undefined
// Called before the fake answers, with the call: it may hold the call before it takes effect.
let beforeCall: ((call: string) => void | Promise<void>) | undefined
let failAgentMint: boolean

async function start(): Promise<void> {
  const inner = fakeFetch(fake)
  const claims = fakeNameClaims()
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const call = `${init?.method ?? 'GET'} ${decodeURIComponent(new URL(input).pathname)}`
    let body: Record<string, unknown> = {}
    try {
      body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {}
    } catch {
      // the form-encoded token request
    }
    if (failAgentMint && call === 'POST /api/admin/v1/personal-sessions' && body.actor_user_id === `U-${AGENT}`) {
      return new Response('{}', { status: 500 })
    }
    await beforeCall?.(call)
    const res = await inner(input, init)
    await afterCall?.(call, body)
    return res
  }) as typeof fetch
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = jsonlAudit(join(dir, 'audit.jsonl'))
  const asSystem = systemWriter({ masAdmin: admin, synapse, serverName: SERVER })
  const sleep = async (ms: number): Promise<void> => {
    sleeps.push(ms)
    await new Promise((r) => setImmediate(r))
  }
  let n = 0
  let d = 0
  const exits = exitWorker({ dir: join(dir, 'exits'), masAdmin: admin, synapse, sleep })
  const service = createAgents({
    names: claims,
    masAdmin: admin,
    synapse,
    audit,
    exits,
    randomId: () => `agentlocala${BASE32[(n += 1)]}`,
    randomDevice: () => `DEVICE${String((d += 1)).padStart(4, '0')}`,
    serverName: SERVER,
    asSystem,
    sleep,
  })
  server = createOrgServer({
    groups: createGroups({ names: claims, claimsReady: () => true, masAdmin: admin, synapse, audit, serverName: SERVER, asSystem }),
    profile: createProfile({ masAdmin: admin, synapse, audit, serverName: SERVER, storeDir: dir }),
    introspector: fakeIntrospector(fake),
    audit,
    admins: createAdmins({ masAdmin: admin, synapse, audit, asSystem, serverName: SERVER, custodyUsername: 'cofre' }),
    people: createPeople({
      names: claims,
      withPerson: claims.withPerson,
      masAdmin: admin,
      synapse,
      audit,
      randomId: () => 'r1',
      serverName: SERVER,
      providerId: PROVIDER,
      custodyUsername: 'cofre',
      asSystem,
      agents: service.cascade,
    }),
    agents: service,
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const call = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
const agentPath = (suffix = '', agent = AGENT_MXID): string => `/v1/agents/${encodeURIComponent(agent)}${suffix}`
const list = (token: string, agent = AGENT_MXID): Promise<Response> => call(token, 'GET', agentPath('/conversations', agent))
const leave = (token: string, room: string, agent = AGENT_MXID): Promise<Response> =>
  call(token, 'DELETE', agentPath(`/conversations/${encodeURIComponent(room)}`, agent))

// bob creates and operates the agent (policy `members` by default); its credential is returned.
async function bobsAgent(): Promise<string> {
  const res = await call('tok-bob', 'POST', '/v1/agents', { name: 'Relatórios' })
  expect(res.status).toBe(201)
  return ((await res.json()) as { token: string }).token
}

const auditRaw = (): Promise<string> => readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => '')
const audit = async (): Promise<Array<Record<string, unknown>>> =>
  (await auditRaw())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
const exitFiles = (): Promise<string[]> => readdir(join(dir, 'exits')).catch(() => [])
// A removal answers before its exits end: a test that stops there has its folder deleted under the worker.
const exitsDone = async (): Promise<void> => {
  for (let i = 0; i < 300 && (await exitFiles()).length > 0; i++) await new Promise((r) => setTimeout(r, 5))
  expect(await exitFiles()).toEqual([])
}
// The agent's short sessions (with an expiry) still alive: every path revokes the one it minted.
const liveShortSessions = (): Fake['sessions'] =>
  fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && !s.revoked && typeof s.body.expires_in === 'number')
const shortSessionsMinted = (): number =>
  fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && typeof s.body.expires_in === 'number').length
const room = (entries: Array<[string, string]>): Map<string, string> => new Map(entries)
const person = (u: string, content: Record<string, unknown>, membership?: string): void => {
  fake.state.set(`${ME}|${u}:${SERVER}`, content)
  if (membership !== undefined) fake.state.set(`m.room.member|${mxid(u)}`, { membership })
}
const roomState = (roomId: string, events: Record<string, Record<string, unknown>>): void => {
  fake.roomState.set(roomId, new Map(Object.entries(events)))
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'org-agents-operator-'))
  fake = seed()
  fake.users.push({ id: 'U-carol', username: 'carol' })
  sleeps = []
  afterCall = undefined
  beforeCall = undefined
  failAgentMint = false
  person('alice', { kind: 'member', name: 'Alice' }, 'join')
  person('bob', { kind: 'member', name: 'Bob' }, 'join')
  person('carol', { kind: 'member', name: 'Carol' }, 'join')
})

afterEach(async () => {
  if (server !== undefined) await new Promise((r) => server!.close(r))
  server = undefined
  await rm(dir, { recursive: true, force: true })
})

// R1: a named channel. R2: an unnamed group with carol. R3: a direct conversation with alice.
function threeConversations(): void {
  fake.rooms.set(R1, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
  fake.rooms.set(R2, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join'], [mxid('carol'), 'join']]))
  fake.rooms.set(R3, room([[AGENT_MXID, 'join'], [mxid('alice'), 'join']]))
  roomState(R1, { 'm.room.name|': { name: 'Projeto' } })
  roomState(R2, { 'io.tayet.conversation|': { kind: 'group' } })
  roomState(R3, { 'io.tayet.conversation|': { kind: 'direct' } })
}

describe('GET /v1/agents/:userId/conversations (dec. 10, U1, U3–U6)', () => {
  it('the operator gets the list, ordered by id: kind, then name or the other members', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    const res = await list('tok-bob')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      conversations: [
        { id: R1, kind: 'channel', name: 'Projeto' },
        { id: R2, kind: 'group', members: [{ userId: mxid('bob'), name: 'Bob' }, { userId: mxid('carol'), name: 'Carol' }] },
        { id: R3, kind: 'direct', members: [{ userId: mxid('alice'), name: 'Alice' }] },
      ],
    })
    expect(liveShortSessions()).toEqual([])
    expect((await audit()).at(-1)).toEqual(expect.objectContaining({ actor: 'bob', verb: 'agents.conversations', target: AGENT_MXID, outcome: 'ok' }))
    expect(await auditRaw()).not.toContain('!r')
    expect(await auditRaw()).not.toContain('Projeto')
  })

  it('the same 403 for the admin who does not operate, another member, the agent itself, a person, an absent agent and a tombstone', async () => {
    await start()
    const own = await bobsAgent()
    threeConversations()
    const refusals = [
      await list('tok-alice'),
      await list('tok-carol'),
      await list(own),
      await list('tok-bob', mxid('carol')),
      await list('tok-bob', `@a-zzzzzzzzzzzz:${SERVER}`),
    ]
    fake.state.set(AGENT_KEY, { removed: true, kind: 'agent' })
    refusals.push(await list('tok-bob'))
    for (const res of refusals) {
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden' })
    }
    // No refusal mints a session of the agent.
    expect(shortSessionsMinted()).toBe(0)
    expect((await audit()).filter((e) => e.verb === 'agents.conversations').map((e) => e.outcome)).toEqual(Array(6).fill('forbidden'))
  })

  it('a malformed or unknown marker, or none, is a channel; an empty name counts as no name', async () => {
    await start()
    await bobsAgent()
    fake.rooms.set(R1, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
    fake.rooms.set(R2, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
    fake.rooms.set(R3, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
    roomState(R1, { 'io.tayet.conversation|': { kind: 'dm' } })
    roomState(R2, { 'io.tayet.conversation|': { kind: ['group'] }, 'm.room.name|': { name: '' } })
    const body = (await (await list('tok-bob')).json()) as { conversations: Array<Record<string, unknown>> }
    expect(body.conversations.map((c) => [c.kind, c.name])).toEqual([
      ['channel', undefined],
      ['channel', undefined],
      ['channel', undefined],
    ])
    expect(body.conversations.every((c) => Array.isArray(c.members))).toBe(true)
  })

  it('members: only live records in #all (person or agent), never the agent itself; by name; cut at 10 with others', async () => {
    await start()
    await bobsAgent()
    const others = ['p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10', 'p11']
    for (const [i, u] of others.entries()) person(u, { kind: 'member', name: `Pessoa ${String(20 - i)}` })
    person('a-otheragentxy', { kind: 'agent', name: 'Agente B', operator: 'carol' })
    person('gone', { removed: true, kind: 'member' })
    fake.rooms.set(
      R1,
      room([
        [AGENT_MXID, 'join'],
        [mxid('bob'), 'join'],
        [mxid('a-otheragentxy'), 'join'],
        [mxid('gone'), 'join'],
        [mxid('cofre'), 'join'], // no record in #all
        [mxid('carol'), 'invite'], // not in `join`
        ...others.map((u): [string, string] => [mxid(u), 'join']),
      ]),
    )
    fake.rooms.set(R2, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
    const body = (await (await list('tok-bob')).json()) as {
      conversations: Array<{ members: Array<{ userId: string; name: string }>; others?: number }>
    }
    const [big, small] = body.conversations
    // 13 named: Agente B, Bob, and Pessoa 10 … Pessoa 20; the first 10 by name, 3 left out.
    expect(big!.members.map((m) => m.name)).toEqual([
      'Agente B',
      'Bob',
      'Pessoa 10',
      'Pessoa 11',
      'Pessoa 12',
      'Pessoa 13',
      'Pessoa 14',
      'Pessoa 15',
      'Pessoa 16',
      'Pessoa 17',
    ])
    expect(big!.members[0]).toEqual({ userId: mxid('a-otheragentxy'), name: 'Agente B' })
    expect(big!.others).toBe(3)
    expect(small).toEqual({ id: R2, kind: 'channel', members: [{ userId: mxid('bob'), name: 'Bob' }] })
    expect('others' in small!).toBe(false)
  })

  it('#all is not listed, even when the agent is in it', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    fake.rooms.set(ROOM, room([[AGENT_MXID, 'join']]))
    const body = (await (await list('tok-bob')).json()) as { conversations: Array<{ id: string }> }
    expect(body.conversations.map((c) => c.id)).toEqual([R1, R2, R3])
  })

  it('a failed read → 502 admin_unavailable, and the short session is revoked too', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    fake.failing.add(`GET /_matrix/client/v3/rooms/${R2}/state/m.room.name/`)
    const res = await list('tok-bob')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'admin_unavailable' })
    expect(shortSessionsMinted()).toBe(1)
    expect(liveShortSessions()).toEqual([])
    expect(await auditRaw()).not.toContain('!r')
  })

  it('exits in progress do not block the list', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    await mkdir(join(dir, 'exits'), { recursive: true })
    await writeFile(join(dir, 'exits', `${AGENT}.json`), '{}')
    expect((await list('tok-bob')).status).toBe(200)
  })
})

describe('DELETE /v1/agents/:userId/conversations/:conversation (dec. 10, U6–U9)', () => {
  it('200 { left: true }: one exit with operator and the operator as person; no exits file; the count is dropped; repeating → 404', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    // The count cached by "Seus agentes" (S6): 3 before, 2 after, read again.
    const mine = async (): Promise<unknown> =>
      ((await (await call('tok-bob', 'GET', '/v1/agents/mine')).json()) as { agents: Array<{ conversations: number }> }).agents[0]!
        .conversations
    expect(await mine()).toBe(3)
    let filesDuring: string[] | undefined
    fake.beforeLeave = () => {
      void exitFiles().then((f) => (filesDuring = f))
      return undefined
    }
    const res = await leave('tok-bob', R2)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ left: true })
    expect(fake.exits).toEqual([
      expect.objectContaining({
        room: R2,
        mxid: AGENT_MXID,
        content: { membership: 'leave', 'io.tayet.exit': { code: 'operator', person: mxid('bob') } },
      }),
    ])
    expect(fake.rooms.get(R2)!.get(AGENT_MXID)).toBe('leave')
    expect(filesDuring ?? []).toEqual([])
    expect(await exitFiles()).toEqual([])
    expect(liveShortSessions()).toEqual([])
    expect(await mine()).toBe(2)
    expect((await audit()).find((e) => e.verb === 'agents.leave')).toEqual(
      expect.objectContaining({ actor: 'bob', target: AGENT_MXID, outcome: 'left' }),
    )

    const again = await leave('tok-bob', R2)
    expect(again.status).toBe(404)
    expect(await again.json()).toEqual({ error: 'not_found' })
    expect(await auditRaw()).not.toContain('!r')
  })

  it('X9: the exit holds on Synapse and its answer is lost → 502 leave, and the count was already dropped', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    const mine = async (): Promise<unknown> =>
      ((await (await call('tok-bob', 'GET', '/v1/agents/mine')).json()) as { agents: Array<{ conversations: number }> }).agents[0]!
        .conversations
    expect(await mine()).toBe(3)
    afterCall = (c) => {
      if (c === `PUT /_matrix/client/v3/rooms/${R2}/state/m.room.member/${AGENT_MXID}`) throw new Error('answer lost')
    }
    const res = await leave('tok-bob', R2)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'partial', step: 'leave' })
    // The exit held: the agent is out of the room.
    expect(fake.rooms.get(R2)!.get(AGENT_MXID)).toBe('leave')
    afterCall = undefined
    // Read again, not the cached 3.
    expect(await mine()).toBe(2)
    expect(liveShortSessions()).toEqual([])
    expect((await leave('tok-bob', R2)).status).toBe(404)
  })

  // A held call and the promise that says it is being held.
  function holder(): { reached: Promise<void>; hold: () => Promise<void>; release: () => void } {
    let reach!: () => void
    let release!: () => void
    const reached = new Promise<void>((r) => (reach = r))
    const gate = new Promise<void>((r) => (release = r))
    return { reached, hold: () => (reach(), gate), release }
  }
  const JOINED = 'GET /_matrix/client/v3/joined_rooms'
  const LEAVE_R2 = `PUT /_matrix/client/v3/rooms/${R2}/state/m.room.member/${AGENT_MXID}`
  const mineOf = async (token: string): Promise<number> =>
    ((await (await call(token, 'GET', '/v1/agents/mine')).json()) as { agents: Array<{ conversations: number }> }).agents[0]!
      .conversations

  it('a count read while the exit is in flight is not kept: the next read has the new number', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    expect(await mineOf('tok-bob')).toBe(3)
    const exit = holder()
    beforeCall = (c) => (c === LEAVE_R2 ? exit.hold() : undefined)
    const left = leave('tok-bob', R2)
    await exit.reached
    // The leave dropped the count and is held before Synapse applies it: this read sees 3, rightly.
    expect(await mineOf('tok-bob')).toBe(3)
    exit.release()
    expect((await left).status).toBe(200)
    expect(fake.rooms.get(R2)!.get(AGENT_MXID)).toBe('leave')
    beforeCall = undefined
    expect(await mineOf('tok-bob')).toBe(2)
  })

  it('a count read that starts before the exit and ends after it is not kept: the next read has the new number', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    const read = holder()
    let first = true
    afterCall = (c) => {
      if (c !== JOINED || !first) return undefined
      first = false
      return read.hold()
    }
    // Synapse answered 3 to this read; its answer is held until the leave is over.
    const stale = mineOf('tok-bob')
    await read.reached
    expect((await leave('tok-bob', R2)).status).toBe(200)
    expect(fake.rooms.get(R2)!.get(AGENT_MXID)).toBe('leave')
    read.release()
    expect(await stale).toBe(3)
    afterCall = undefined
    expect(await mineOf('tok-bob')).toBe(2)
  })

  it('a transfer: a count read that starts before it and ends after its exits is not kept', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    const read = holder()
    let first = true
    afterCall = (c) => {
      if (c !== JOINED || !first) return undefined
      first = false
      return read.hold()
    }
    const stale = mineOf('tok-bob')
    await read.reached
    // alice (admin) hands the agent to carol: it stays only in R2, where carol is, and leaves R1 and R3.
    expect((await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('carol') })).status).toBe(200)
    for (let i = 0; i < 300 && fake.exits.length < 2; i++) await new Promise((r) => setTimeout(r, 5))
    for (let i = 0; i < 300 && (await exitFiles()).length > 0; i++) await new Promise((r) => setTimeout(r, 5))
    expect(fake.exits.map((e) => e.room).sort()).toEqual([R1, R3])
    read.release()
    expect(await stale).toBe(3)
    afterCall = undefined
    expect(await mineOf('tok-carol')).toBe(1)
  })

  it('404 for a conversation the agent is not in, a pending invite and #all; no exit', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    fake.rooms.set(`!inv:${SERVER}`, room([[AGENT_MXID, 'invite'], [mxid('bob'), 'join']]))
    fake.rooms.set(`!out:${SERVER}`, room([[mxid('bob'), 'join']]))
    fake.rooms.set(ROOM, room([[AGENT_MXID, 'join']]))
    for (const r of [`!out:${SERVER}`, `!inv:${SERVER}`, ROOM, `!nowhere:${SERVER}`]) {
      const res = await leave('tok-bob', r)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'not_found' })
    }
    expect(fake.exits).toEqual([])
    expect(liveShortSessions()).toEqual([])
    expect((await audit()).filter((e) => e.verb === 'agents.leave').map((e) => e.outcome)).toEqual(Array(4).fill('not_found'))
  })

  it('the same 403 for anyone but the current operator; nothing minted', async () => {
    await start()
    const own = await bobsAgent()
    threeConversations()
    const refusals = [await leave('tok-alice', R1), await leave('tok-carol', R1), await leave(own, R1), await leave('tok-bob', R1, mxid('carol'))]
    for (const res of refusals) {
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden' })
    }
    expect(shortSessionsMinted()).toBe(0)
    expect(fake.exits).toEqual([])
  })

  it('exits in progress (the agent file in exits/) → 409 busy, without waiting', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    await mkdir(join(dir, 'exits'), { recursive: true })
    await writeFile(join(dir, 'exits', `${AGENT}.json`), '{}')
    const res = await leave('tok-bob', R1)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ reason: 'busy' })
    expect(shortSessionsMinted()).toBe(0)
    expect((await audit()).at(-1)).toEqual(expect.objectContaining({ verb: 'agents.leave', outcome: 'conflict', reason: 'busy' }))
  })

  it('one 429 up to 5 s: waits retry_after_ms + 250 and tries once more', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    let tries = 0
    fake.beforeLeave = () => ((tries += 1) === 1 ? { status: 429, body: { retry_after_ms: 1200 } } : undefined)
    const res = await leave('tok-bob', R1)
    expect(res.status).toBe(200)
    expect(sleeps).toContain(1450)
    expect(tries).toBe(2)
    expect(liveShortSessions()).toEqual([])
  })

  it.each([
    ['a 429 over 5 s', [{ status: 429, body: { retry_after_ms: 6000 } }], 1],
    ['a second 429', [{ status: 429, body: { retry_after_ms: 1000 } }, { status: 429, body: { retry_after_ms: 1000 } }], 2],
    ['a 5xx', [{ status: 500 }], 1],
    ['a 403 on the leave', [{ status: 403 }], 1],
  ])('%s → 502 partial leave; the agent stays; the session is revoked', async (_, answers, expectedTries) => {
    await start()
    await bobsAgent()
    threeConversations()
    let tries = 0
    fake.beforeLeave = () => answers[tries++]
    const res = await leave('tok-bob', R1)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'partial', step: 'leave' })
    expect(tries).toBe(expectedTries)
    expect(fake.rooms.get(R1)!.get(AGENT_MXID)).toBe('join')
    expect(liveShortSessions()).toEqual([])
    expect((await audit()).at(-1)).toEqual(expect.objectContaining({ verb: 'agents.leave', outcome: 'error', step: 'leave' }))
    expect(await auditRaw()).not.toContain('!r')
    // Nothing changed on the org side: repeating is safe and concludes.
    fake.beforeLeave = undefined
    expect((await leave('tok-bob', R1)).status).toBe(200)
  })

  it('the session cannot be minted → 502 partial session', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    failAgentMint = true
    const res = await leave('tok-bob', R1)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'partial', step: 'session' })
    expect(fake.exits).toEqual([])
  })

  it('the operator changed before the lock → 403, nothing minted', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    let reads = 0
    afterCall = (c) => {
      if (c === `GET /_matrix/client/v3/rooms/${ROOM}/state/${ME}/${AGENT}:${SERVER}` && (reads += 1) === 1) {
        fake.state.set(AGENT_KEY, { ...fake.state.get(AGENT_KEY), operator: 'carol' })
      }
    }
    const res = await leave('tok-bob', R1)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(reads).toBe(2)
    expect(shortSessionsMinted()).toBe(0)
    expect(fake.exits).toEqual([])
  })

  it('a non-empty body → 400 bad_request, nothing done', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    const res = await call('tok-bob', 'DELETE', agentPath(`/conversations/${encodeURIComponent(R1)}`), { left: true })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_request' })
    expect(fake.exits).toEqual([])
    expect(shortSessionsMinted()).toBe(0)
  })
})

describe('PATCH and DELETE of the agent by the operator (dec. 6 and 15, U2, U10)', () => {
  it('PATCH: the operator passes with by operator; another member 403; the admin passes with by admin', async () => {
    await start()
    await bobsAgent()
    const bob = await call('tok-bob', 'PATCH', agentPath(), { name: 'Resumos', color: 'malva' })
    expect(bob.status).toBe(200)
    expect(fake.state.get(AGENT_KEY)).toMatchObject({ name: 'Resumos', color: 'malva', operator: 'bob' })
    expect(fake.displaynames.at(-1)).toMatchObject({ mxid: AGENT_MXID, displayname: 'Resumos' })
    expect((await audit()).at(-1)).toEqual(expect.objectContaining({ verb: 'agents.update', outcome: 'updated', by: 'operator' }))
    const carol = await call('tok-carol', 'PATCH', agentPath(), { color: 'ocre' })
    expect(carol.status).toBe(403)
    expect(await carol.json()).toEqual({ error: 'forbidden' })
    expect(fake.state.get(AGENT_KEY)?.color).toBe('malva')
    expect((await call('tok-alice', 'PATCH', agentPath(), { color: 'ocre' })).status).toBe(200)
    expect((await audit()).at(-1)).toEqual(expect.objectContaining({ verb: 'agents.update', outcome: 'updated', by: 'admin' }))
  })

  it('a non-admin on a person or an absent agent → the 403 of today, before any other check', async () => {
    await start()
    expect((await call('tok-bob', 'PATCH', agentPath('', mxid('carol')), { color: 'ocre' })).status).toBe(403)
    expect((await call('tok-bob', 'DELETE', agentPath('', `@a-zzzzzzzzzzzz:${SERVER}`))).status).toBe(403)
    // The admin keeps the answers of today.
    expect((await call('tok-alice', 'PATCH', agentPath('', mxid('carol')), { color: 'ocre' })).status).toBe(400)
    expect((await call('tok-alice', 'DELETE', agentPath('', `@a-zzzzzzzzzzzz:${SERVER}`))).status).toBe(404)
  })

  it('DELETE: the operator removes with commitRemoval (tombstone, exits, deactivate) and by operator; another member 403', async () => {
    await start()
    await bobsAgent()
    fake.rooms.set(R1, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
    expect((await call('tok-carol', 'DELETE', agentPath())).status).toBe(403)
    const res = await call('tok-bob', 'DELETE', agentPath())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ removed: true })
    expect(fake.state.get(AGENT_KEY)).toEqual({ removed: true, kind: 'agent' })
    const deactivated = (): boolean => fake.users.find((u) => u.username === AGENT)?.deactivated === true
    for (let i = 0; i < 300 && !deactivated(); i++) await new Promise((r) => setTimeout(r, 5))
    expect(deactivated()).toBe(true)
    expect(fake.exits.map((e) => e.content['io.tayet.exit'])).toEqual([{ code: 'removal' }])
    const lines = (await audit()).filter((e) => e.verb === 'agents.remove')
    expect(lines.map((e) => [e.actor, e.outcome, e.by])).toEqual([
      ['carol', 'forbidden', undefined],
      ['bob', 'removed', 'operator'],
    ])
  })

  it('an admin who also operates the agent counts as admin', async () => {
    await start()
    expect((await call('tok-alice', 'POST', '/v1/agents', { name: 'Relatórios' })).status).toBe(201)
    expect((await call('tok-alice', 'PATCH', agentPath(), { color: 'malva' })).status).toBe(200)
    expect((await call('tok-alice', 'DELETE', agentPath())).status).toBe(200)
    const lines = (await audit()).filter((e) => e.verb === 'agents.update' || e.verb === 'agents.remove')
    expect(lines.map((e) => e.by)).toEqual(['admin', 'admin'])
    await exitsDone()
  })

  it('with the policy at admins the operator still edits, leaves and removes', async () => {
    await start()
    await bobsAgent()
    threeConversations()
    fake.state.set('io.tayet.policy|', { agents: 'admins' })
    expect((await call('tok-bob', 'PATCH', agentPath(), { color: 'malva' })).status).toBe(200)
    expect((await list('tok-bob')).status).toBe(200)
    expect((await leave('tok-bob', R1)).status).toBe(200)
    expect((await call('tok-bob', 'DELETE', agentPath())).status).toBe(200)
    await exitsDone()
  })
})
