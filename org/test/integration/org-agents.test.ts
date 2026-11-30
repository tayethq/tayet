import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import {
  admitMember,
  compatToken,
  ESCROW_URL,
  hs,
  HS_URL,
  joinOrgRoom,
  masUser,
  mintOidcSession,
  registerUser,
  stackUp,
  until,
} from '../support/stack.ts'

// ADR-120, subfatia 2a-1 (PLANO-ADMIN §8.12), contra a dev-stack: a transferência, a remoção do agente
// e a remoção de pessoa com destino fazem o agente sair com `io.tayet.exit`, pelo próprio agente, e só
// a remoção desativa a conta, depois da última saída. A stack local limita a criação de salas a ~2 por
// minuto por conta: no máximo 3 salas por conta criadora (alice 3, carol 2, bob 1).

const UP = stackUp()
const PASSWORD = 'orgagents123'
const SERVER = 'tayet.local'
const tag = randomBytes(3).toString('hex')
const mxid = (u: string): string => `@${u}:${SERVER}`

interface Agent {
  userId: string
  token: string
}
interface Member {
  name: string
  id: string
  compat: string
  oidc: string
}

describe.skipIf(!UP)('agentes na administração contra a dev-stack (ADR-120, 2a-1)', () => {
  let alice: string // OIDC, para o org
  let aliceHs: string // compat, para o client API
  let bob: Member
  let carol: Member
  let dave: Member
  let erin: Member
  const agents: Agent[] = []
  const people: string[] = []

  const org = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${ESCROW_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const agentPath = (a: Agent, suffix = ''): string => `/v1/agents/${encodeURIComponent(a.userId)}${suffix}`

  async function member(prefix: string): Promise<Member> {
    const name = `${prefix}${tag}`
    registerUser(name, PASSWORD)
    const compat = compatToken(name)
    await admitMember(name, compat)
    people.push(mxid(name))
    return { name, id: mxid(name), compat, oidc: (await mintOidcSession(name, PASSWORD)).accessToken }
  }

  async function createAgent(label: string): Promise<Agent> {
    const res = await org(alice, 'POST', '/v1/agents', { name: `Agente ${label} ${tag}` })
    expect(res.status).toBe(201)
    const a = (await res.json()) as Agent
    agents.push(a)
    return a
  }

  async function room(creator: string, name: string): Promise<string> {
    const res = await hs<{ room_id: string }>(creator, 'POST', '/createRoom', { name: `${name}-${tag}`, preset: 'private_chat' })
    expect(res.status).toBe(200)
    return res.body.room_id
  }
  const invite = async (by: string, roomId: string, who: string): Promise<void> => {
    expect((await hs(by, 'POST', `/rooms/${encodeURIComponent(roomId)}/invite`, { user_id: who })).status).toBe(200)
  }
  const join = async (token: string, roomId: string): Promise<void> => {
    expect((await hs(token, 'POST', `/rooms/${encodeURIComponent(roomId)}/join`, {})).status).toBe(200)
  }
  const memberEvent = async (viewer: string, roomId: string, who: string): Promise<Record<string, unknown> | undefined> => {
    const res = await hs(viewer, 'GET', `/rooms/${encodeURIComponent(roomId)}/state/m.room.member/${encodeURIComponent(who)}`)
    return res.status === 200 ? res.body : undefined
  }
  // A saída do agente como outro membro a vê: o evento de estado e o remetente, pelo /messages.
  async function exitSeen(viewer: string, roomId: string, agent: string): Promise<{ sender: string; content: Record<string, unknown> }> {
    return until(
      async () => {
        const res = await hs<{ chunk: Array<{ type: string; state_key?: string; sender: string; content: Record<string, unknown> }> }>(
          viewer,
          'GET',
          `/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=20`,
        )
        const e = res.body.chunk?.find((x) => x.type === 'm.room.member' && x.state_key === agent && x.content.membership === 'leave')
        return e === undefined ? undefined : { sender: e.sender, content: e.content }
      },
      30_000,
      'agent leave',
    )
  }
  let allRoom: string | undefined
  const orgRecord = async (key: string): Promise<Record<string, unknown> | undefined> => {
    allRoom ??= ((await (await fetch(`${HS_URL}/_matrix/client/v3/directory/room/${encodeURIComponent(`#all:${SERVER}`)}`)).json()) as {
      room_id: string
    }).room_id
    // Lido por bob, que entrou em #all no beforeAll.
    const res = await hs(bob.compat, 'GET', `/rooms/${encodeURIComponent(allRoom)}/state/io.tayet.member/${encodeURIComponent(key)}`)
    return res.status === 200 ? res.body : undefined
  }
  const whoami = async (token: string): Promise<number> => (await hs(token, 'GET', '/account/whoami')).status

  beforeAll(async () => {
    alice = (await mintOidcSession('alice', 'alicepass123')).accessToken
    aliceHs = compatToken('alice')
    // alice creates the agents: whoever will operate one has to have joined #all (ADR-120 dec. 1).
    await joinOrgRoom(aliceHs)
    bob = await member('ob')
    carol = await member('oc')
    dave = await member('od')
    erin = await member('oe')
  }, 180_000)

  afterAll(async () => {
    for (const a of agents) await org(alice, 'DELETE', agentPath(a)).catch(() => undefined)
    for (const id of people) await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(id)}`, { agents: 'remove' }).catch(() => undefined)
  }, 120_000)

  it('transferência: fica onde o novo operador está, sai do resto com transfer e person; credencial antiga 401', async () => {
    const a = await createAgent('T')
    // R1: alice, bob e o agente (sala de três). R2: bob só com convite pendente. R3: sem bob.
    const r1 = await room(aliceHs, 'xfer-1')
    const r2 = await room(aliceHs, 'xfer-2')
    const r3 = await room(aliceHs, 'xfer-3')
    for (const r of [r1, r2, r3]) {
      await invite(aliceHs, r, a.userId)
      await join(a.token, r)
    }
    await invite(aliceHs, r1, bob.id)
    await join(bob.compat, r1)
    await invite(aliceHs, r2, bob.id)

    const preview = await org(alice, 'GET', `${agentPath(a, '/transfer')}?to=${encodeURIComponent(bob.id)}`)
    expect(await preview.json()).toEqual({ stays: 1, leaves: 2 })
    const started = performance.now()
    const res = await org(alice, 'POST', agentPath(a, '/transfer'), { to: bob.id })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ stays: 1, leaves: 2 })
    console.log(`transfer response: ${Math.round(performance.now() - started)} ms`)
    expect(await orgRecord(a.userId.slice(1))).toMatchObject({ kind: 'agent', operator: bob.name })
    // A credencial revogada pode valer por < 1 s (ADR-086 dec. 8): 401 com teto.
    await until(async () => ((await whoami(a.token)) === 401 ? true : undefined), 5_000, 'old credential 401')

    for (const r of [r2, r3]) {
      const seen = await exitSeen(aliceHs, r, a.userId)
      expect(seen.sender).toBe(a.userId)
      expect(seen.content['io.tayet.exit']).toEqual({ code: 'transfer', person: bob.id })
      expect(seen.content.reason).toBeUndefined()
    }
    console.log(`transfer last exit: ${Math.round(performance.now() - started)} ms`)
    expect((await memberEvent(aliceHs, r1, a.userId))?.membership).toBe('join')
    expect(masUser(a.userId.slice(1, a.userId.indexOf(':'))).deactivated_at).toBeNull()

    // O novo operador vê o agente, precisando de credencial, e a gera ele mesmo (dec. 7).
    const mine = async (): Promise<unknown> => (await org(bob.oidc, 'GET', '/v1/agents/mine')).json()
    expect(await mine()).toEqual({ agents: [{ userId: a.userId, conversations: 1, needsCredential: true }] })
    const reissued = await org(bob.oidc, 'POST', agentPath(a, '/reissue'))
    expect(reissued.status).toBe(201)
    a.token = ((await reissued.json()) as { token: string }).token
    expect(await mine()).toEqual({ agents: [{ userId: a.userId, conversations: 1, needsCredential: false }] })
    expect((await org(carol.oidc, 'POST', agentPath(a, '/reissue'))).status).toBe(403)
    const listed = ((await (await org(alice, 'GET', '/v1/org/agents')).json()) as { agents: Array<{ userId: string }> }).agents
    expect(listed.find((x) => x.userId === a.userId)).toEqual({ userId: a.userId, conversations: 1, orphan: false })
    expect((await org(bob.oidc, 'GET', '/v1/org/agents')).status).toBe(403)
  }, 180_000)

  it('remoção do agente: lápide na resposta, saídas com removal pelo agente, conta desativada depois', async () => {
    const a = await createAgent('R')
    const r4 = await room(carol.compat, 'rm-1')
    const r5 = await room(carol.compat, 'rm-2')
    await invite(carol.compat, r4, a.userId)
    await join(a.token, r4)
    await invite(carol.compat, r5, a.userId) // convite pendente: recusado no trabalho

    const res = await org(alice, 'DELETE', agentPath(a))
    expect(res.status).toBe(200)
    expect(await orgRecord(a.userId.slice(1))).toEqual({ removed: true, kind: 'agent' })
    for (const r of [r4, r5]) {
      const seen = await exitSeen(carol.compat, r, a.userId)
      expect(seen.sender).toBe(a.userId)
      expect(seen.content['io.tayet.exit']).toEqual({ code: 'removal' })
    }
    const localpart = a.userId.slice(1, a.userId.indexOf(':'))
    await until(() => Promise.resolve(masUser(localpart).deactivated_at !== null ? true : undefined), 30_000, 'agent deactivated')
    agents.splice(agents.indexOf(a), 1)
  }, 180_000)

  it('DELETE /v1/people: sem corpo → 409; com remove, o agente sai; com transfer, muda de operador', async () => {
    const c = await createAgent('C')
    const d = await createAgent('D')
    expect((await org(alice, 'POST', agentPath(c, '/transfer'), { to: dave.id })).status).toBe(200)
    expect((await org(alice, 'POST', agentPath(d, '/transfer'), { to: erin.id })).status).toBe(200)
    // D numa sala com bob: fica nela quando for de bob.
    const r6 = await room(bob.compat, 'people-1')
    await invite(bob.compat, r6, d.userId)
    const dToken = ((await (await org(alice, 'POST', agentPath(d, '/reissue'))).json()) as { token: string }).token
    await join(dToken, r6)

    const bare = await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(dave.id)}`)
    expect(bare.status).toBe(409)
    expect(await bare.json()).toEqual({ reason: 'operates_agents', agents: 1 })
    expect(masUser(dave.name).deactivated_at).toBeNull()
    const self = await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(dave.id)}`, { agents: 'transfer', to: dave.id })
    expect(self.status).toBe(409)
    expect(await self.json()).toEqual({ reason: 'not_member', userId: dave.id })

    expect((await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(dave.id)}`, { agents: 'remove' })).status).toBe(200)
    expect(await orgRecord(c.userId.slice(1))).toEqual({ removed: true, kind: 'agent' })
    expect(masUser(dave.name).deactivated_at).not.toBeNull()
    await until(() => Promise.resolve(masUser(c.userId.slice(1, c.userId.indexOf(':'))).deactivated_at !== null ? true : undefined), 30_000, 'C deactivated')

    expect((await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(erin.id)}`, { agents: 'transfer', to: bob.id })).status).toBe(200)
    expect(await orgRecord(d.userId.slice(1))).toMatchObject({ kind: 'agent', operator: bob.name })
    await until(async () => ((await whoami(dToken)) === 401 ? true : undefined), 5_000, 'D credential 401')
    expect((await memberEvent(bob.compat, r6, d.userId))?.membership).toBe('join')
    const mine = ((await (await org(bob.oidc, 'GET', '/v1/agents/mine')).json()) as { agents: Array<{ userId: string; conversations: number }> })
      .agents
    expect(mine.find((x) => x.userId === d.userId)).toEqual({ userId: d.userId, conversations: 1, needsCredential: true })
    people.splice(people.indexOf(dave.id), 1)
    people.splice(people.indexOf(erin.id), 1)
    agents.splice(agents.indexOf(c), 1)
  }, 180_000)
})
