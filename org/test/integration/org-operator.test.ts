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

// ADR-120 dec. 6, 10 and 15, subslice 2c-1, against the dev-stack: the operator reads the conversations
// of their own agent, takes it out of one (the agent leaves as itself with `io.tayet.exit` = operator),
// edits it and removes it. The operator creates the two rooms (the local stack allows ~2 per minute
// per account).

const UP = stackUp()
const PASSWORD = 'orgoperator123'
const SERVER = 'tayet.local'
const tag = randomBytes(3).toString('hex')
const mxid = (u: string): string => `@${u}:${SERVER}`

describe.skipIf(!UP)('the operator and their own agent against the dev-stack (ADR-120, 2c-1)', () => {
  let alice: string // OIDC, for the org
  const op = { name: `oo${tag}`, id: mxid(`oo${tag}`), compat: '', oidc: '' }
  let agent: { userId: string; token: string } | undefined
  let removed = false

  const org = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${ESCROW_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const agentPath = (suffix = ''): string => `/v1/agents/${encodeURIComponent(agent!.userId)}${suffix}`
  let allRoom: string | undefined
  const orgRecord = async (key: string): Promise<Record<string, unknown> | undefined> => {
    allRoom ??= ((await (await fetch(`${HS_URL}/_matrix/client/v3/directory/room/${encodeURIComponent(`#all:${SERVER}`)}`)).json()) as {
      room_id: string
    }).room_id
    const res = await hs(op.compat, 'GET', `/rooms/${encodeURIComponent(allRoom)}/state/io.tayet.member/${encodeURIComponent(key)}`)
    return res.status === 200 ? res.body : undefined
  }

  beforeAll(async () => {
    alice = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgRoom(compatToken('alice'))
    registerUser(op.name, PASSWORD)
    op.compat = compatToken(op.name)
    await admitMember(op.name, op.compat)
    op.oidc = (await mintOidcSession(op.name, PASSWORD)).accessToken
  }, 180_000)

  afterAll(async () => {
    if (agent !== undefined && !removed) await org(alice, 'DELETE', agentPath()).catch(() => undefined)
    await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(op.id)}`, { agents: 'remove' }).catch(() => undefined)
  }, 120_000)

  it('lists, takes the agent out of one conversation, edits and removes it', async () => {
    // The admin creates the agent for the operator (no policy involved); the operator mints the credential.
    const created = await org(alice, 'POST', '/v1/agents', { name: `Agente O ${tag}`, operator: op.id })
    expect(created.status).toBe(201)
    agent = { userId: ((await created.json()) as { userId: string }).userId, token: '' }
    const reissued = await org(op.oidc, 'POST', agentPath('/reissue'))
    expect(reissued.status).toBe(201)
    agent.token = ((await reissued.json()) as { token: string }).token

    const encryption = { type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }
    const make = async (extra: Record<string, unknown>): Promise<string> => {
      const res = await hs<{ room_id: string }>(op.compat, 'POST', '/createRoom', { preset: 'private_chat', invite: [agent!.userId], ...extra })
      expect(res.status).toBe(200)
      return res.body.room_id
    }
    const named = await make({ name: `canal-${tag}`, initial_state: [encryption] })
    const unnamed = await make({ initial_state: [encryption, { type: 'io.tayet.conversation', state_key: '', content: { kind: 'group' } }] })
    for (const r of [named, unnamed]) expect((await hs(agent.token, 'POST', `/rooms/${encodeURIComponent(r)}/join`, {})).status).toBe(200)

    // Only the operator reads the list.
    expect((await org(alice, 'GET', agentPath('/conversations'))).status).toBe(403)
    const started = performance.now()
    const listed = await org(op.oidc, 'GET', agentPath('/conversations'))
    expect(listed.status).toBe(200)
    console.log(`conversations read: ${Math.round(performance.now() - started)} ms`)
    const expected = [
      { id: named, kind: 'channel', name: `canal-${tag}` },
      { id: unnamed, kind: 'group', members: [{ userId: op.id, name: op.name }] },
    ].sort((a, b) => (a.id < b.id ? -1 : 1))
    expect(await listed.json()).toEqual({ conversations: expected })
    const mine = async (): Promise<unknown> =>
      ((await (await org(op.oidc, 'GET', '/v1/agents/mine')).json()) as { agents: unknown[] }).agents
    expect(await mine()).toEqual([{ userId: agent.userId, conversations: 2, needsCredential: false }])

    // The operator takes the agent out of the named conversation.
    const left = await org(op.oidc, 'DELETE', agentPath(`/conversations/${encodeURIComponent(named)}`))
    expect(left.status).toBe(200)
    expect(await left.json()).toEqual({ left: true })
    const member = await hs(op.compat, 'GET', `/rooms/${encodeURIComponent(named)}/state/m.room.member/${encodeURIComponent(agent.userId)}`)
    expect(member.body).toMatchObject({ membership: 'leave', 'io.tayet.exit': { code: 'operator', person: op.id } })
    expect(member.body.reason).toBeUndefined()
    const seen = await until(
      async () => {
        const res = await hs<{ chunk: Array<{ type: string; state_key?: string; sender: string; content: Record<string, unknown> }> }>(
          op.compat,
          'GET',
          `/rooms/${encodeURIComponent(named)}/messages?dir=b&limit=20`,
        )
        return res.body.chunk?.find((x) => x.type === 'm.room.member' && x.state_key === agent!.userId && x.content.membership === 'leave')
      },
      30_000,
      'agent leave',
    )
    expect(seen.sender).toBe(agent.userId)
    expect(await mine()).toEqual([{ userId: agent.userId, conversations: 1, needsCredential: false }])
    expect((await org(op.oidc, 'DELETE', agentPath(`/conversations/${encodeURIComponent(named)}`))).status).toBe(404)

    // The operator edits the name and removes the agent.
    expect((await org(op.oidc, 'PATCH', agentPath(), { name: `Agente P ${tag}` })).status).toBe(200)
    expect(await orgRecord(agent.userId.slice(1))).toMatchObject({ kind: 'agent', name: `Agente P ${tag}`, operator: op.name })
    const gone = await org(op.oidc, 'DELETE', agentPath())
    expect(gone.status).toBe(200)
    removed = true
    expect(await orgRecord(agent.userId.slice(1))).toEqual({ removed: true, kind: 'agent' })
    const localpart = agent.userId.slice(1, agent.userId.indexOf(':'))
    await until(() => Promise.resolve(masUser(localpart).deactivated_at !== null ? true : undefined), 30_000, 'agent deactivated')
  }, 180_000)
})
