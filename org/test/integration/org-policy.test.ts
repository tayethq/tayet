import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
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
} from '../support/stack.ts'

// ADR-120 dec. 1 and 2 (Proposto), subslice 2b-1, against the dev-stack: the creation policy in #all
// (only `system` writes it), creation by a member, the 409 for a guest or a pending person, and the
// admin creating for someone else, who then gets the credential by the reissue. The policy is shared
// state of the stack: the suite leaves it at `members`, the value the absent event means.

const UP = stackUp()
const PASSWORD = 'orgpolicy123'
const SERVER = 'tayet.local'
const POLICY = 'io.tayet.policy'
const tag = randomBytes(3).toString('hex')
const mxid = (u: string): string => `@${u}:${SERVER}`

interface Person {
  name: string
  id: string
  compat: string
  oidc: string
}

describe.skipIf(!UP)('agent-creation policy against the dev-stack (ADR-120, 2b-1)', () => {
  let alice: string // OIDC, for the org
  let aliceHs: string // compat, for the client API
  let bob: Person
  const agents: string[] = []
  const people: string[] = []
  let room: string

  const org = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${ESCROW_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const policyPath = (): string => `/rooms/${encodeURIComponent(room)}/state/${POLICY}/`
  // The policy as a joined member reads it from #all: undefined when there is no event.
  const policyEvent = async (): Promise<Record<string, unknown> | undefined> => {
    const res = await hs(bob.compat, 'GET', policyPath())
    return res.status === 200 ? res.body : undefined
  }

  async function person(prefix: string, opts: { kind?: 'member' | 'guest'; join?: boolean } = {}): Promise<Person> {
    const name = `${prefix}${tag}`
    registerUser(name, PASSWORD)
    const compat = compatToken(name)
    await admitMember(name, compat, opts)
    people.push(mxid(name))
    return { name, id: mxid(name), compat, oidc: (await mintOidcSession(name, PASSWORD)).accessToken }
  }

  async function created(res: Response): Promise<Record<string, unknown>> {
    expect(res.status).toBe(201)
    const body = (await res.json()) as Record<string, unknown>
    agents.push(body.userId as string)
    return body
  }

  beforeAll(async () => {
    alice = (await mintOidcSession('alice', 'alicepass123')).accessToken
    aliceHs = compatToken('alice')
    await joinOrgRoom(aliceHs)
    room = await orgRoom()
    bob = await person('pb')
  }, 180_000)

  afterAll(async () => {
    await org(alice, 'PUT', '/v1/org/policy', { agents: 'members' }).catch(() => undefined)
    for (const a of agents) await org(alice, 'DELETE', `/v1/agents/${encodeURIComponent(a)}`).catch(() => undefined)
    for (const id of people) await org(alice, 'DELETE', `/v1/people/${encodeURIComponent(id)}`, { agents: 'remove' }).catch(() => undefined)
  }, 120_000)

  it('member creates their own agent: without the event (fresh stack) or with members', async () => {
    const before = await policyEvent()
    // A stack that already ran this suite keeps the event at `members` (a state event cannot be deleted).
    console.log(`policy event before: ${before === undefined ? 'absent' : JSON.stringify(before)}`)
    if (before !== undefined) expect(before).toEqual({ agents: 'members' })
    const body = await created(await org(bob.oidc, 'POST', '/v1/agents', { name: `Agente Própria ${tag}` }))
    expect(typeof body.token).toBe('string')
    expect((await hs(body.token as string, 'GET', '/account/whoami')).status).toBe(200)
  }, 120_000)

  it('only system writes the policy: member and admin get 403 on a direct write to #all', async () => {
    expect((await hs(bob.compat, 'PUT', policyPath(), { agents: 'admins' })).status).toBe(403)
    expect((await hs(aliceHs, 'PUT', policyPath(), { agents: 'admins' })).status).toBe(403)
    // The org writes it as system; a member reads it from #all.
    const res = await org(alice, 'PUT', '/v1/org/policy', { agents: 'admins' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ agents: 'admins' })
    expect(await policyEvent()).toEqual({ agents: 'admins' })
    expect((await org(bob.oidc, 'PUT', '/v1/org/policy', { agents: 'members' })).status).toBe(403)

    // With admins: the member is refused for the policy, the admin is not.
    const refused = await org(bob.oidc, 'POST', '/v1/agents', { name: `Agente Recusada ${tag}` })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'forbidden', reason: 'policy' })
    await created(await org(alice, 'POST', '/v1/agents', { name: `Agente Admin ${tag}` }))

    expect((await org(alice, 'PUT', '/v1/org/policy', { agents: 'members' })).status).toBe(200)
    expect(await policyEvent()).toEqual({ agents: 'members' })
  }, 120_000)

  it('a guest and a pending person get 409 not_member, before the policy', async () => {
    const guest = await person('pg', { kind: 'guest' })
    const pending = await person('pp', { join: false })
    for (const who of [guest, pending]) {
      const res = await org(who.oidc, 'POST', '/v1/agents', { name: `Agente ${who.name}` })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ reason: 'not_member', userId: who.id })
      // And as the operator the admin chooses.
      const chosen = await org(alice, 'POST', '/v1/agents', { name: `Agente Para ${who.name}`, operator: who.id })
      expect(chosen.status).toBe(409)
      expect(await chosen.json()).toEqual({ reason: 'not_member', userId: who.id })
    }
  }, 120_000)

  it('admin creates for another member: 201 without a credential; it is in their mine, and their reissue hands it over', async () => {
    const carol = await person('pc')
    const res = await org(alice, 'POST', '/v1/agents', { name: `Agente Da Carol ${tag}`, operator: carol.id })
    const body = await created(res)
    expect(Object.keys(body).sort()).toEqual(['color', 'name', 'userId'])
    const mine = (await (await org(carol.oidc, 'GET', '/v1/agents/mine')).json()) as { agents: unknown[] }
    expect(mine.agents).toEqual([{ userId: body.userId, conversations: 0, needsCredential: true }])
    // A member cannot pick someone else.
    expect((await org(bob.oidc, 'POST', '/v1/agents', { name: `Agente Outro ${tag}`, operator: carol.id })).status).toBe(403)

    const reissued = await org(carol.oidc, 'POST', `/v1/agents/${encodeURIComponent(body.userId as string)}/reissue`)
    expect(reissued.status).toBe(201)
    const { token } = (await reissued.json()) as { token: string }
    expect((await hs<{ user_id: string }>(token, 'GET', '/account/whoami')).body.user_id).toBe(body.userId)
    const after = (await (await org(carol.oidc, 'GET', '/v1/agents/mine')).json()) as { agents: unknown[] }
    expect(after.agents).toEqual([{ userId: body.userId, conversations: 0, needsCredential: false }])
  }, 120_000)
})
