import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { admitMember, compatToken, ESCROW_URL, hs, joinOrgRoom, mintOidcSession, orgRoom, registerUser, stackUp } from '../support/stack.ts'

const UP = stackUp()
const PASSWORD = 'orggroups123'
const ROOT = '/v1/org/groups'
const handle = `backend-${randomBytes(4).toString('hex')}`
const mxid = (name: string): string => `@${name}:tayet.local`

describe.skipIf(!UP)('mention groups against the dev-stack', () => {
  let admin: string
  let member: { id: string; compat: string; oidc: string }
  let guest: string
  let roomPath: string
  const activeGroups = new Set<string>()

  const org = (token: string, method: string, path: string, body: unknown): Promise<Response> =>
    fetch(`${ESCROW_URL}${ROOT}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  beforeAll(async () => {
    admin = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgRoom(compatToken('alice'))
    roomPath = `/rooms/${encodeURIComponent(await orgRoom())}`
    const memberName = `gm${randomBytes(4).toString('hex')}`
    const guestName = `gg${randomBytes(4).toString('hex')}`
    registerUser(memberName, PASSWORD)
    const compat = compatToken(memberName)
    await admitMember(memberName, compat)
    member = { id: mxid(memberName), compat, oidc: (await mintOidcSession(memberName, PASSWORD)).accessToken }
    registerUser(guestName, PASSWORD)
    await admitMember(guestName, compatToken(guestName), { kind: 'guest', join: false })
    guest = mxid(guestName)
  }, 180_000)

  afterAll(async () => {
    for (const id of activeGroups) {
      expect((await org(admin, 'PUT', `/${encodeURIComponent(id)}/active`, { active: false })).status).toBe(200)
    }
  }, 60_000)

  it('writes as system, enforces admin and membership, and pins all four state types', async () => {
    const draft = { name: 'Backend', handle, description: null, members: [member.id] }
    const created = await org(admin, 'POST', '', draft)
    expect(created.status).toBe(200)
    const { id } = (await created.json()) as { id: string }
    activeGroups.add(id)
    const path = `/${encodeURIComponent(id)}`
    const updated = { ...draft, name: 'Backend team', description: 'On call' }
    expect((await org(admin, 'PUT', path, updated)).status).toBe(200)
    expect((await org(member.oidc, 'POST', '', draft)).status).toBe(403)
    const duplicate = await org(admin, 'POST', '', draft)
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toEqual({ reason: 'handle_taken' })
    const withGuest = await org(admin, 'POST', '', { ...draft, handle: `${handle}-guest`, members: [guest] })
    expect(withGuest.status).toBe(409)
    expect(await withGuest.json()).toEqual({ reason: 'not_member', userId: guest })
    expect((await org(admin, 'PUT', `${path}/active`, { active: false })).status).toBe(200)
    activeGroups.delete(id)

    const state = await hs<Array<{ type: string; state_key: string; sender: string; content: Record<string, unknown> }>>(
      member.compat, 'GET', `${roomPath}/state`,
    )
    expect(state.status).toBe(200)
    expect(state.body.find((e) => e.type === 'io.tayet.group' && e.state_key === id)).toMatchObject({
      sender: '@system:tayet.local',
      content: { ...updated, active: false },
    })
    expect(state.body.find((e) => e.type === 'm.room.power_levels' && e.state_key === '')?.content.events).toMatchObject({
      'io.tayet.member': 100,
      'io.tayet.policy': 100,
      'io.tayet.organization': 100,
      'io.tayet.group': 100,
    })
  }, 120_000)
})
