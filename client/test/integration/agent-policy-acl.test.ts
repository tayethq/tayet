// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createAcl, NotMemberError } from '../../src/acl'
import type { Acl, AclTelemetry, UserId } from '../../src/acl'
import { mintOidcSession } from '../support/mint-oidc'
import { admitToOrg, joinOrgChannel, orgSystemSession } from '../support/org-membership'
import { ESCROW_URL } from '../support/stack-env'
import { HOMESERVER, join, synapseReachable, whoami } from '../support/synapse'
import { freshUsers } from '../support/fresh-users'

// ADR-120 (Proposto) dec. 1 and 2, PLANO-ADMIN 2b-2 (N1, N3): through the ACL against the real org service — the
// admin creates an agent for someone else (no credential; it reaches that person's "Seus agentes" needing one),
// a guest as the operator is NotMemberError, and the policy is read from #all by a member, an admin and a guest.
// N8: the policy is global state of the test stack — nothing here writes it; the read is checked against the
// raw state of #all, whatever it holds. `alice` is the admin fixture; A and the guest are fresh per run.
// Auto-skip without the stack (issue #7).

const SYNAPSE = synapseReachable()
const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const asId = (raw: string): UserId => raw as unknown as UserId

async function until<T>(get: () => T | undefined | Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await get()
    if (v !== undefined) return v
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 250))
  }
}

describe.skipIf(!SYNAPSE)('the policy and the create with an operator through the ACL (ADR-120, 2b-2)', () => {
  let prevEscrow: string | undefined
  let aliceToken: string
  let admin: Acl
  let operatorA: Acl
  let guestAcl: Acl
  const ids = { a: '', guest: '' }
  const created: string[] = []
  const acls: Acl[] = []

  async function connect(token: string): Promise<Acl> {
    const acl = createAcl({ mode: 'strict', telemetry: noopTelemetry, serverUrl: HOMESERVER })
    acls.push(acl)
    await acl.connect(token as Parameters<Acl['connect']>[0])
    return acl
  }

  beforeAll(async () => {
    prevEscrow = process.env.TAYET_ESCROW_URL
    process.env.TAYET_ESCROW_URL = ESCROW_URL
    aliceToken = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgChannel(aliceToken)
    const [a, guest] = await freshUsers(['ppa', 'ppg'])
    await admitToOrg(a.token)
    const { roomId } = await orgSystemSession()
    await join(a.token, roomId)
    ids.a = await whoami(a.token)
    ids.guest = await whoami(guest.token)
    admin = await connect(aliceToken)
    operatorA = await connect(a.token)
    guestAcl = await connect(guest.token)
  }, 240_000)

  afterAll(async () => {
    for (const acl of acls) await acl.disconnect().catch(() => undefined)
    for (const agent of created) {
      await fetch(`${ESCROW_URL}/v1/agents/${encodeURIComponent(agent)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${aliceToken}` } })
    }
    if (prevEscrow === undefined) delete process.env.TAYET_ESCROW_URL
    else process.env.TAYET_ESCROW_URL = prevEscrow
  }, 60_000)

  it('reads the policy of #all: a member and an admin read what the state holds; a guest reads admins (N1)', async () => {
    const { roomId } = await orgSystemSession()
    const res = await fetch(`${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/io.tayet.policy/`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    })
    // Without the event the read is members; with one, its value (the org writes only members or admins).
    const expected = res.status === 404 ? 'members' : ((await res.json()) as { agents?: unknown }).agents === 'members' ? 'members' : 'admins'
    await until(() => (admin.getAgentPolicy() === expected ? true : undefined))
    await until(() => (operatorA.getAgentPolicy() === expected ? true : undefined))
    expect(guestAcl.getAgentPolicy()).toBe('admins')
  })

  it('the admin creates for A: no credential, and A finds it needing one (N3)', async () => {
    const name = `Agente de A ${Math.random().toString(36).slice(2, 8)}`
    const made = await admin.createAgent(name, 'salvia', asId(ids.a))
    created.push(made.userId as unknown as string)
    expect(made.token).toBeUndefined()
    expect(Object.keys(made)).toEqual(['userId'])
    const mine = await until(async () => (await operatorA.getOwnAgents()).find((r) => r.agent === made.userId))
    expect(mine.needsCredential).toBe(true)
    const row = await until(async () => (await admin.getOrgAgents()).find((r) => r.agent === made.userId && r.operator !== undefined))
    expect(row.operator).toBe(asId(ids.a))
  })

  it('a guest as the operator is NotMemberError, and nothing is created (N3)', async () => {
    const name = `Agente do convidado ${Math.random().toString(36).slice(2, 8)}`
    await expect(admin.createAgent(name, 'areia', asId(ids.guest))).rejects.toBeInstanceOf(NotMemberError)
    const people = await admin.listPeople()
    expect(people.some((p) => p.user.displayName === name)).toBe(false)
  })
})
