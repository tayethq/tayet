import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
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
import { CONVERSATIONS_TTL_MS, createAgents } from '../../src/agents.ts'
import { exitWorker, type ExitJob } from '../../src/exits.ts'
import { homeserver } from '../../src/synapse.ts'
import { fakeFetch, fakeIntrospector, ME, PROVIDER, SERVER, seed, type Fake } from '../support/fake-org.ts'
import { fakeNameClaims } from '../support/fake-names.ts'

// ADR-120, subfatia 2a-1 (PLANO-ADMIN §8.12): transferência, remoção com destino, o trabalho de saídas
// e as leituras de agentes, contra o MAS e o Synapse falsos de fake-org.ts.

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
let calls: string[]
let clock: number
let sleeps: number[]
let onSleep: ((ms: number) => void) | undefined
// As esperas do trabalho aguardam este gate (aberto por padrão).
let gate: Promise<void>
let service: ReturnType<typeof createAgents>

async function start(opts: { resume?: boolean } = {}): Promise<void> {
  const inner = fakeFetch(fake)
  const claims = fakeNameClaims()
  const fetchFn = ((input: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${decodeURIComponent(new URL(input).pathname)}`)
    return inner(input, init)
  }) as typeof fetch
  const admin = masAdmin({ url: 'http://mas:8081', tokenUrl: 'http://mas:8080/oauth2/token', clientId: 'id', clientSecret: 's', fetchFn })
  const synapse = homeserver({ url: 'http://synapse:8008', fetchFn, sleep: () => Promise.resolve() })
  const audit = jsonlAudit(join(dir, 'audit.jsonl'))
  const asSystem = systemWriter({ masAdmin: admin, synapse, serverName: SERVER })
  const sleep = async (ms: number): Promise<void> => {
    sleeps.push(ms)
    onSleep?.(ms)
    await gate
    await new Promise((r) => setImmediate(r))
  }
  let n = 0
  let d = 0
  const exits = exitWorker({ dir: join(dir, 'exits'), masAdmin: admin, synapse, sleep })
  service = createAgents({
    names: claims,
    masAdmin: admin,
    synapse,
    audit,
    exits,
    randomId: () => `agentlocala${BASE32[(n += 1)]}`,
    randomDevice: () => `DEVICE${String((d += 1)).padStart(4, '0')}`,
    serverName: SERVER,
    asSystem,
    now: () => clock,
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
  if (opts.resume === true) await service.resumeExits()
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const call = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
const agentPath = (suffix = ''): string => `/v1/agents/${encodeURIComponent(AGENT_MXID)}${suffix}`
const personPath = (u: string): string => `/v1/people/${encodeURIComponent(mxid(u))}`

async function createAgent(): Promise<string> {
  const res = await call('tok-alice', 'POST', '/v1/agents', { name: 'Relatórios' })
  expect(res.status).toBe(201)
  return ((await res.json()) as { token: string }).token
}

const audit = async (): Promise<Array<Record<string, unknown>>> =>
  (await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)

async function until(cond: () => boolean | Promise<boolean>, capMs = 15_000): Promise<void> {
  const started = Date.now()
  while (!(await cond())) {
    if (Date.now() - started > capMs) throw new Error('until: cap reached')
    await new Promise((r) => setTimeout(r, 5))
  }
}

const exitFiles = (): Promise<string[]> => readdir(join(dir, 'exits')).catch(() => [])
const agentUser = (): Fake['users'][number] | undefined => fake.users.find((u) => u.username === AGENT)
const liveCredentials = (): Fake['sessions'] =>
  fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && !s.revoked && typeof s.body.expires_in !== 'number')
const room = (entries: Array<[string, string]>): Map<string, string> => new Map(entries)
const person = (u: string, content: Record<string, unknown>, membership?: string): void => {
  fake.state.set(`${ME}|${u}:${SERVER}`, content)
  if (membership !== undefined) fake.state.set(`m.room.member|${mxid(u)}`, { membership })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'org-agents-admin-'))
  fake = seed()
  fake.users.push({ id: 'U-carol', username: 'carol' })
  calls = []
  clock = 1_000_000
  sleeps = []
  onSleep = undefined
  gate = Promise.resolve()
  person('alice', { kind: 'member', name: 'Alice' }, 'join')
  person('bob', { kind: 'member', name: 'Bob' }, 'join')
  person('carol', { kind: 'member', name: 'Carol' }, 'join')
})

afterEach(async () => {
  if (server !== undefined) await new Promise((r) => server!.close(r))
  server = undefined
  await rm(dir, { recursive: true, force: true })
})

// O agente de alice em três salas: bob está em R1; em R2 bob só tem convite pendente (S5); R3 sem bob.
function threeRooms(): void {
  fake.rooms.set(R1, room([[AGENT_MXID, 'join'], [mxid('alice'), 'join'], [mxid('bob'), 'join']]))
  fake.rooms.set(R2, room([[AGENT_MXID, 'join'], [mxid('alice'), 'join'], [mxid('bob'), 'invite']]))
  fake.rooms.set(R3, room([[AGENT_MXID, 'join'], [mxid('alice'), 'join']]))
}

describe('transferência (dec. 3, K3, K7)', () => {
  it('prévia: { stays, leaves } sem mudar nada; convite pendente do destino não conta', async () => {
    await start()
    await createAgent()
    threeRooms()
    const res = await call('tok-alice', 'GET', `${agentPath('/transfer')}?to=${encodeURIComponent(mxid('bob'))}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ stays: 1, leaves: 2 })
    expect(liveCredentials()).toHaveLength(1)
    expect(fake.state.get(AGENT_KEY)).toMatchObject({ operator: 'alice' })
    expect(await exitFiles()).toEqual([])
    expect(fake.exits).toEqual([])
    // A sessão curta da leitura foi revogada.
    expect(fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && !s.revoked)).toHaveLength(1)
  })

  it('arquivo antes de qualquer mudança, depois revoke e operador; saídas com transfer e person', async () => {
    await start()
    const old = await createAgent()
    threeRooms()
    fake.rooms.set(`!inv:${SERVER}`, room([[AGENT_MXID, 'invite'], [mxid('alice'), 'join']]))
    calls = []
    // No instante da primeira saída: o arquivo inteiro, o operador novo e a credencial morta.
    let snapshot: { file: ExitJob; operator: unknown; credentials: number } | undefined
    fake.beforeLeave = () => {
      snapshot ??= {
        file: JSON.parse(readFileSync(join(dir, 'exits', `${AGENT}.json`), 'utf8')) as ExitJob,
        operator: fake.state.get(AGENT_KEY)?.operator,
        credentials: liveCredentials().length,
      }
      return undefined
    }
    const res = await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('bob') })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ stays: 1, leaves: 2 })
    await until(() => snapshot !== undefined)
    expect(snapshot!.file).toEqual({
      agent: AGENT_MXID,
      userId: `U-${AGENT}`,
      code: 'transfer',
      person: mxid('bob'),
      rooms: [R2, R3],
      invites: [`!inv:${SERVER}`],
      final: 'none',
    })
    expect(snapshot!.operator).toBe('bob')
    expect(snapshot!.credentials).toBe(0)

    // Ordem: o survey cunha e revoga a sessão curta; o revoke da credencial vem antes do PUT em #all.
    const firstWrite = calls.findIndex((c) => c.startsWith('PUT /_matrix/client/v3/rooms/!all'))
    const credentialRevoke = calls.findIndex((c, i) => i > calls.indexOf('GET /_matrix/client/v3/joined_rooms') + 1 && c.endsWith('/revoke'))
    expect(credentialRevoke).toBeGreaterThan(-1)
    expect(credentialRevoke).toBeLessThan(firstWrite)

    await until(async () => (await exitFiles()).length === 0)
    expect(fake.exits.map((e) => e.room)).toEqual([R2, R3, `!inv:${SERVER}`])
    for (const e of fake.exits) {
      expect(e.content).toEqual({ membership: 'leave', 'io.tayet.exit': { code: 'transfer', person: mxid('bob') } })
    }
    expect(fake.rooms.get(R1)!.get(AGENT_MXID)).toBe('join')
    expect(fake.state.get(AGENT_KEY)).toEqual({ kind: 'agent', name: 'Relatórios', operator: 'bob', color: 'areia' })
    expect(agentUser()?.deactivated).toBeUndefined()
    // Toda sessão cunhada pelo trabalho foi revogada, e a credencial antiga morreu.
    expect(fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && !s.revoked)).toEqual([])
    expect((await call(old, 'POST', agentPath('/reissue'))).status).toBe(401)
    expect((await audit()).find((e) => e.verb === 'agents.transfer')).toMatchObject({
      outcome: 'transferred',
      actor: 'alice',
      target: AGENT_MXID,
      to: mxid('bob'),
    })
    // Nenhuma linha de audit por sala, e nada de sala no audit.
    expect(JSON.stringify(await audit())).not.toContain('!r')
  })

  it('destino que não opera agente → 409 not_member; o operador atual → 409 same_operator; nada muda', async () => {
    await start()
    await createAgent()
    person('guest', { kind: 'guest', name: 'G' })
    fake.users.push({ id: 'U-guest', username: 'guest' })
    person('pend', { kind: 'member', name: 'P' }, 'invite')
    fake.users.push({ id: 'U-pend', username: 'pend' })
    person('dead', { kind: 'member', name: 'D' }, 'join')
    fake.users.push({ id: 'U-dead', username: 'dead', deactivated: true })
    person('locked', { kind: 'member', name: 'L' }, 'join')
    fake.users.push({ id: 'U-locked', username: 'locked', locked: true })
    person('gone', { removed: true, kind: 'member' }, 'leave')
    fake.users.push({ id: 'U-gone', username: 'gone' })
    for (const to of [mxid('guest'), mxid('pend'), AGENT_MXID, mxid('dead'), mxid('locked'), mxid('gone'), mxid('nobody'), '@bob:outro.server']) {
      const res = await call('tok-alice', 'POST', agentPath('/transfer'), { to })
      expect(res.status, to).toBe(409)
      expect(await res.json()).toEqual({ reason: 'not_member', userId: to })
    }
    const same = await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('alice') })
    expect(same.status).toBe(409)
    expect(await same.json()).toEqual({ reason: 'same_operator' })
    const preview = await call('tok-alice', 'GET', `${agentPath('/transfer')}?to=${encodeURIComponent(mxid('alice'))}`)
    expect(await preview.json()).toEqual({ reason: 'same_operator' })
    expect(liveCredentials()).toHaveLength(1)
    expect(fake.state.get(AGENT_KEY)).toMatchObject({ operator: 'alice' })
    expect(await exitFiles()).toEqual([])
  })

  it('não-admin → 403; alvo humano → 400; agente removido → 404; corpo inválido → 400', async () => {
    await start()
    await createAgent()
    expect((await call('tok-bob', 'POST', agentPath('/transfer'), { to: mxid('carol') })).status).toBe(403)
    expect((await call('tok-bob', 'GET', `${agentPath('/transfer')}?to=${encodeURIComponent(mxid('carol'))}`)).status).toBe(403)
    expect((await call('tok-alice', 'POST', `/v1/agents/${encodeURIComponent(mxid('bob'))}/transfer`, { to: mxid('carol') })).status).toBe(400)
    expect((await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('carol'), extra: 1 })).status).toBe(400)
    expect((await call('tok-alice', 'GET', agentPath('/transfer'))).status).toBe(400)
    fake.state.set(AGENT_KEY, { removed: true, kind: 'agent' })
    expect((await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('carol') })).status).toBe(404)
  })

  it('agente órfão (operador desativado) pode ser transferido', async () => {
    await start()
    await createAgent()
    fake.users.find((u) => u.username === 'alice')!.admin = true
    fake.state.set(AGENT_KEY, { kind: 'agent', name: 'Relatórios', operator: 'carol', color: 'areia' })
    fake.users.find((u) => u.username === 'carol')!.deactivated = true
    const res = await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('bob') })
    expect(res.status).toBe(200)
    expect(fake.state.get(AGENT_KEY)).toMatchObject({ operator: 'bob' })
  })
})

describe('remoção do agente (dec. 6)', () => {
  it('revoke, lápide, resposta; saídas com removal sem person; deactivate só depois da última saída', async () => {
    await start()
    await createAgent()
    threeRooms()
    fake.rooms.set(`!inv:${SERVER}`, room([[AGENT_MXID, 'invite']]))
    calls = []
    const res = await call('tok-alice', 'DELETE', agentPath())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ removed: true })
    expect(liveCredentials()).toEqual([])
    expect(fake.state.get(AGENT_KEY)).toEqual({ removed: true, kind: 'agent' })
    await until(() => agentUser()?.deactivated === true)
    expect(fake.exits.map((e) => e.room)).toEqual([R1, R2, R3, `!inv:${SERVER}`])
    for (const e of fake.exits) expect(e.content).toEqual({ membership: 'leave', 'io.tayet.exit': { code: 'removal' } })
    const lastLeave = calls.map((c) => c.includes('/state/m.room.member/')).lastIndexOf(true)
    const tombstone = calls.findIndex((c) => c.startsWith('PUT /_matrix/client/v3/rooms/!all'))
    const credentialRevoke = calls.findIndex((c, i) => i > calls.indexOf('GET /_matrix/client/v3/sync') + 1 && c.endsWith('/revoke'))
    expect(credentialRevoke).toBeLessThan(tombstone)
    expect(tombstone).toBeLessThan(calls.findIndex((c) => c.includes('/state/m.room.member/')))
    expect(lastLeave).toBeLessThan(calls.findIndex((c) => c.endsWith('/deactivate')))
    await until(async () => (await exitFiles()).length === 0)
  })

  it('429: espera o retry_after_ms + 250 ms e segue', async () => {
    await start()
    await createAgent()
    fake.rooms.set(R1, room([[AGENT_MXID, 'join']]))
    let limited = 2
    fake.beforeLeave = () => (limited-- > 0 ? { status: 429, body: { errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 4360 } } : undefined)
    await call('tok-alice', 'DELETE', agentPath())
    await until(() => agentUser()?.deactivated === true)
    expect(sleeps).toEqual([4610, 4610])
    expect(fake.exits).toHaveLength(1)
  })

  it('sessão curta vencida no meio da lista: cunha outra, segue, e revoga cada uma', async () => {
    await start()
    await createAgent()
    threeRooms()
    let done = 0
    fake.beforeLeave = (_room, session) => {
      // Depois da primeira saída, a sessão curta vence (o MAS a encerra pelo TTL).
      if (done === 1) fake.sessions.find((s) => s.id === session)!.revoked = true
      done += 1
      return undefined
    }
    await call('tok-alice', 'DELETE', agentPath())
    await until(() => agentUser()?.deactivated === true)
    expect(fake.exits.map((e) => e.room)).toEqual([R1, R2, R3])
    const sessions = new Set(fake.exits.map((e) => e.session))
    expect(sessions.size).toBe(2)
    expect(fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && !s.revoked)).toEqual([])
  })

  it('403 ou 404 numa sala contam como saída feita; 5xx repete com backoff', async () => {
    await start()
    await createAgent()
    threeRooms()
    const script: Record<string, number[]> = { [R1]: [403], [R2]: [404], [R3]: [500, 502] }
    fake.beforeLeave = (r) => {
      const next = script[r]?.shift()
      return next === undefined ? undefined : { status: next }
    }
    await call('tok-alice', 'DELETE', agentPath())
    await until(() => agentUser()?.deactivated === true)
    expect(fake.exits.map((e) => e.room)).toEqual([R3])
    expect(sleeps).toEqual([1_000, 2_000])
  })
})

describe('o trabalho retomado (K1)', () => {
  const job = (over: Partial<ExitJob>): ExitJob => ({
    agent: AGENT_MXID,
    userId: `U-${AGENT}`,
    code: 'removal',
    rooms: [R2, R3],
    invites: [],
    final: 'deactivate',
    ...over,
  })
  async function leave(j: ExitJob): Promise<void> {
    await mkdir(join(dir, 'exits'), { recursive: true })
    await writeFile(join(dir, 'exits', `${AGENT}.json`), JSON.stringify(j))
  }

  it('um arquivo deixado no meio: sai só das salas restantes, desativa e apaga o arquivo', async () => {
    fake.users.push({ id: `U-${AGENT}`, username: AGENT })
    fake.state.set(AGENT_KEY, { removed: true, kind: 'agent' })
    threeRooms()
    fake.rooms.get(R1)!.set(AGENT_MXID, 'leave')
    await leave(job({}))
    await start({ resume: true })
    await until(() => agentUser()?.deactivated === true)
    expect(fake.exits.map((e) => e.room)).toEqual([R2, R3])
    await until(async () => (await exitFiles()).length === 0)
  })

  it('a requisição nova sobre o agente espera o trabalho em curso (K4)', async () => {
    fake.users.push({ id: `U-${AGENT}`, username: AGENT })
    fake.state.set(AGENT_KEY, { kind: 'agent', name: 'X', operator: 'bob', color: 'areia' })
    threeRooms()
    await leave(job({ code: 'transfer', person: mxid('bob'), final: 'none' }))
    // A primeira saída leva 429 e o trabalho fica parado na espera até o gate abrir.
    let limited = true
    fake.beforeLeave = () => (limited ? ((limited = false), { status: 429, body: { retry_after_ms: 10 } }) : undefined)
    let open!: () => void
    gate = new Promise<void>((r) => (open = r))
    await start({ resume: true })
    let answered = false
    const reissued = call('tok-alice', 'POST', agentPath('/reissue')).then((r) => {
      answered = true
      return r
    })
    await until(() => sleeps.length === 1)
    await new Promise((r) => setTimeout(r, 50))
    expect(answered).toBe(false)
    open()
    expect((await reissued).status).toBe(201)
    // Quando o reissue respondeu, o trabalho já tinha terminado.
    expect(fake.exits.map((e) => e.room)).toEqual([R2, R3])
    expect((await audit()).find((e) => e.verb === 'agents.reissue')).toMatchObject({ concurrent: true })
  })

  it('transferência que não chegou a trocar o operador: o arquivo sai sem saída nenhuma', async () => {
    fake.users.push({ id: `U-${AGENT}`, username: AGENT })
    fake.state.set(AGENT_KEY, { kind: 'agent', name: 'X', operator: 'alice', color: 'areia' })
    threeRooms()
    await leave(job({ code: 'transfer', person: mxid('bob'), final: 'none' }))
    await start({ resume: true })
    await until(async () => (await exitFiles()).length === 0)
    expect(fake.exits).toEqual([])
    expect(agentUser()?.deactivated).toBeUndefined()
  })
})

describe('leituras (dec. 11, K5)', () => {
  it('GET /v1/org/agents: conversations e orphan; cache de 10 min, apagado pela transferência', async () => {
    await start()
    await createAgent()
    threeRooms()
    const mints = (): number => fake.sessions.filter((s) => s.body.actor_user_id === `U-${AGENT}` && s.body.expires_in === 60).length
    const read = async (): Promise<unknown> => (await call('tok-alice', 'GET', '/v1/org/agents')).json()
    expect(await read()).toEqual({ agents: [{ userId: AGENT_MXID, conversations: 3, orphan: false }] })
    expect(await read()).toEqual({ agents: [{ userId: AGENT_MXID, conversations: 3, orphan: false }] })
    expect(mints()).toBe(1)
    clock += CONVERSATIONS_TTL_MS
    await read()
    expect(mints()).toBe(2)
    expect((await call('tok-alice', 'POST', agentPath('/transfer'), { to: mxid('bob') })).status).toBe(200)
    await until(async () => (await exitFiles()).length === 0)
    const before = mints()
    expect(await read()).toEqual({ agents: [{ userId: AGENT_MXID, conversations: 1, orphan: false }] })
    expect(mints()).toBe(before + 1)
    expect((await call('tok-bob', 'GET', '/v1/org/agents')).status).toBe(403)
  })

  it('orphan nos quatro casos: operador desativado, travado, ausente no MAS, em lápide em #all', async () => {
    await start()
    await createAgent()
    const read = async (): Promise<unknown> => {
      clock += CONVERSATIONS_TTL_MS
      return ((await (await call('tok-alice', 'GET', '/v1/org/agents')).json()) as { agents: Array<{ orphan: boolean }> }).agents[0]!.orphan
    }
    const operatedBy = (operator: string): void => {
      fake.state.set(AGENT_KEY, { kind: 'agent', name: 'Relatórios', operator, color: 'areia' })
    }
    operatedBy('bob')
    expect(await read()).toBe(false)
    fake.users.find((u) => u.username === 'bob')!.deactivated = true
    expect(await read()).toBe(true)
    operatedBy('carol')
    fake.users.find((u) => u.username === 'carol')!.locked = true
    expect(await read()).toBe(true)
    operatedBy('ninguem')
    expect(await read()).toBe(true)
    person('dave', { removed: true, kind: 'member' })
    fake.users.push({ id: 'U-dave', username: 'dave' })
    operatedBy('dave')
    expect(await read()).toBe(true)
  })

  it('GET /v1/agents/mine: só os agentes da sessão, com needsCredential', async () => {
    await start()
    await createAgent()
    threeRooms()
    const mine = async (token: string): Promise<unknown> => (await call(token, 'GET', '/v1/agents/mine')).json()
    expect(await mine('tok-alice')).toEqual({ agents: [{ userId: AGENT_MXID, conversations: 3, needsCredential: false }] })
    expect(await mine('tok-bob')).toEqual({ agents: [] })
    // Só a sessão curta, sem device e com expiração: precisa de credencial.
    for (const s of liveCredentials()) s.revoked = true
    fake.sessions.push({ id: 'sess-of-short', body: { actor_user_id: `U-${AGENT}`, scope: 'urn:matrix:client:api:*', expires_in: 60 } })
    expect(await mine('tok-alice')).toMatchObject({ agents: [{ needsCredential: true }] })
    // Nenhuma sessão.
    fake.sessions.find((s) => s.id === 'sess-of-short')!.revoked = true
    expect(await mine('tok-alice')).toMatchObject({ agents: [{ needsCredential: true }] })
  })
})

describe('reissue pelo operador (dec. 7)', () => {
  it('o operador atual reemite; outro membro → 403; o admin reemite', async () => {
    await start()
    await createAgent()
    fake.state.set(AGENT_KEY, { kind: 'agent', name: 'Relatórios', operator: 'bob', color: 'areia' })
    const byOperator = await call('tok-bob', 'POST', agentPath('/reissue'))
    expect(byOperator.status).toBe(201)
    expect((await audit()).at(-1)).toMatchObject({ verb: 'agents.reissue', outcome: 'reissued', by: 'operator', actor: 'bob' })
    expect((await call('tok-carol', 'POST', agentPath('/reissue'))).status).toBe(403)
    expect((await audit()).at(-1)).toMatchObject({ verb: 'agents.reissue', outcome: 'forbidden', actor: 'carol' })
    expect((await call('tok-alice', 'POST', agentPath('/reissue'))).status).toBe(201)
    expect((await audit()).at(-1)).toMatchObject({ by: 'admin' })
    expect(liveCredentials()).toHaveLength(1)
  })
})

describe('DELETE /v1/people com os agentes da pessoa (dec. 4, W4)', () => {
  async function aliceOperatesForBob(): Promise<void> {
    await start()
    await createAgent()
    // O agente passa a ser de bob, que será removido.
    fake.state.set(AGENT_KEY, { kind: 'agent', name: 'Relatórios', operator: 'bob', color: 'areia' })
    fake.rooms.set(R1, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join'], [mxid('carol'), 'join']]))
    fake.rooms.set(R2, room([[AGENT_MXID, 'join'], [mxid('bob'), 'join']]))
  }
  const bobUser = (): Fake['users'][number] => fake.users.find((u) => u.username === 'bob')!

  it('sem corpo, quem opera agente vivo → 409 operates_agents; nada muda', async () => {
    await aliceOperatesForBob()
    const res = await call('tok-alice', 'DELETE', personPath('bob'))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ reason: 'operates_agents', agents: 1 })
    expect(bobUser().deactivated).toBeUndefined()
    expect(liveCredentials()).toHaveLength(1)
    expect((await audit()).at(-1)).toMatchObject({ verb: 'people.remove', outcome: 'conflict', reason: 'operates_agents', count: 1 })
  })

  it('transferir para a própria pessoa removida → 409 not_member; destino convidado também', async () => {
    await aliceOperatesForBob()
    const self = await call('tok-alice', 'DELETE', personPath('bob'), { agents: 'transfer', to: mxid('bob') })
    expect(self.status).toBe(409)
    expect(await self.json()).toEqual({ reason: 'not_member', userId: mxid('bob') })
    person('guest', { kind: 'guest', name: 'G' })
    fake.users.push({ id: 'U-guest', username: 'guest' })
    expect((await call('tok-alice', 'DELETE', personPath('bob'), { agents: 'transfer', to: mxid('guest') })).status).toBe(409)
    expect(bobUser().deactivated).toBeUndefined()
  })

  it('remove: o agente perde o acesso antes da pessoa; saídas com removal; conta do agente desativada depois', async () => {
    await aliceOperatesForBob()
    calls = []
    const res = await call('tok-alice', 'DELETE', personPath('bob'), { agents: 'remove' })
    expect(res.status).toBe(200)
    expect(liveCredentials()).toEqual([])
    expect(fake.state.get(AGENT_KEY)).toEqual({ removed: true, kind: 'agent' })
    expect(bobUser().deactivated).toBe(true)
    const tombstone = calls.findIndex((c) => c === `PUT /_matrix/client/v3/rooms/!all:${SERVER}/state/${ME}/${AGENT}:${SERVER}`)
    expect(tombstone).toBeLessThan(calls.indexOf('POST /api/admin/v1/users/U-bob/deactivate'))
    await until(() => agentUser()?.deactivated === true)
    expect(fake.exits.map((e) => [e.room, e.content['io.tayet.exit']])).toEqual([
      [R1, { code: 'removal' }],
      [R2, { code: 'removal' }],
    ])
    expect((await audit()).find((e) => e.verb === 'people.remove' && e.outcome === 'removed')).toMatchObject({ agents: 'remove', count: 1 })
  })

  it('transfer: o operador muda antes da remoção; o agente fica onde o destino está', async () => {
    await aliceOperatesForBob()
    calls = []
    const res = await call('tok-alice', 'DELETE', personPath('bob'), { agents: 'transfer', to: mxid('carol') })
    expect(res.status).toBe(200)
    expect(fake.state.get(AGENT_KEY)).toMatchObject({ kind: 'agent', operator: 'carol' })
    const operatorWrite = calls.findIndex((c) => c === `PUT /_matrix/client/v3/rooms/!all:${SERVER}/state/${ME}/${AGENT}:${SERVER}`)
    expect(operatorWrite).toBeLessThan(calls.indexOf('POST /api/admin/v1/users/U-bob/deactivate'))
    await until(async () => (await exitFiles()).length === 0)
    expect(fake.exits.map((e) => [e.room, e.content['io.tayet.exit']])).toEqual([[R2, { code: 'transfer', person: mxid('carol') }]])
    expect(agentUser()?.deactivated).toBeUndefined()
    expect((await audit()).find((e) => e.verb === 'people.remove' && e.outcome === 'removed')).toMatchObject({
      agents: 'transfer',
      count: 1,
      to: mxid('carol'),
    })
  })

  it('sem agente e sem corpo: o comportamento de antes; corpo malformado → 400', async () => {
    await start()
    expect((await call('tok-alice', 'DELETE', personPath('carol'), { agents: 'keep' })).status).toBe(400)
    expect((await call('tok-alice', 'DELETE', personPath('carol'))).status).toBe(200)
    expect(fake.users.find((u) => u.username === 'carol')!.deactivated).toBe(true)
  })
})
