// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createAcl, NotMemberError, OperatesAgentsError } from '../../src/acl'
import type { Acl, AclTelemetry, OrgAgent, UserId } from '../../src/acl'
import { mintOidcSession } from '../support/mint-oidc'
import { admitToOrg, joinOrgChannel, orgSystemSession } from '../support/org-membership'
import { ESCROW_URL } from '../support/stack-env'
import { HOMESERVER, join, synapseReachable, whoami } from '../support/synapse'
import { freshUsers } from '../support/fresh-users'

// ADR-120 (Proposto), PLANO-ADMIN 2a-2: the client's agent reads and verbs against the real org service, through
// the ACL — getOrgAgents (the operator read from #all), getOwnAgents, the transfer's preview and the transfer,
// and the removal of a person with each choice for the agents. `alice` is the admin fixture; A, B, C and the
// guest are fresh per run. The agent is born operated by alice (creation for someone else is 2b) and reaches A
// by a transfer. Auto-skip without the stack (issue #7).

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

describe.skipIf(!SYNAPSE)('agents in the Admin through the ACL (ADR-120, 2a-2)', () => {
  let prevEscrow: string | undefined
  let aliceToken: string
  let admin: Acl
  let operatorA: Acl
  const ids = { a: '', b: '', c: '', guest: '' }
  let agent = ''
  let removed = false
  const acls: Acl[] = []

  async function connect(token: string): Promise<Acl> {
    const acl = createAcl({ mode: 'strict', telemetry: noopTelemetry, serverUrl: HOMESERVER })
    acls.push(acl)
    await acl.connect(token as Parameters<Acl['connect']>[0])
    return acl
  }
  const row = async (acl: Acl): Promise<OrgAgent | undefined> => (await acl.getOrgAgents()).find((r) => r.agent === asId(agent))

  beforeAll(async () => {
    prevEscrow = process.env.TAYET_ESCROW_URL
    process.env.TAYET_ESCROW_URL = ESCROW_URL
    aliceToken = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgChannel(aliceToken)
    const [a, b, c, guest] = await freshUsers(['oaa', 'oab', 'oac', 'oag'])
    await admitToOrg(a.token, b.token, c.token)
    const { roomId } = await orgSystemSession()
    for (const u of [a, b, c]) await join(u.token, roomId)
    ids.a = await whoami(a.token)
    ids.b = await whoami(b.token)
    ids.c = await whoami(c.token)
    ids.guest = await whoami(guest.token)
    const res = await fetch(`${ESCROW_URL}/v1/agents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Agente Admin ${Math.random().toString(36).slice(2, 8)}` }),
    })
    expect(res.status).toBe(201)
    agent = ((await res.json()) as { userId: string }).userId
    admin = await connect(aliceToken)
    operatorA = await connect(a.token)
  }, 240_000)

  afterAll(async () => {
    for (const acl of acls) await acl.disconnect().catch(() => undefined)
    if (agent && !removed) {
      await fetch(`${ESCROW_URL}/v1/agents/${encodeURIComponent(agent)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${aliceToken}` } })
    }
    if (prevEscrow === undefined) delete process.env.TAYET_ESCROW_URL
    else process.env.TAYET_ESCROW_URL = prevEscrow
  }, 60_000)

  it('getOrgAgents lists the live agent with its operator from #all, not an orphan', async () => {
    const r = await until(async () => {
      const found = await row(admin)
      return found?.operator !== undefined ? found : undefined
    })
    expect(r).toMatchObject({ agent: asId(agent), conversations: 0, orphan: false })
  }, 120_000)

  it('preview and transfer to A: numbers; the operator turns to A in #all; A reads it in getOwnAgents needing a credential', async () => {
    expect(await admin.previewAgentTransfer(asId(agent), asId(ids.a))).toEqual({ stays: 0, leaves: 0 })
    expect(await admin.transferAgent(asId(agent), asId(ids.a))).toEqual({ stays: 0, leaves: 0 })
    await until(async () => ((await row(admin))?.operator === asId(ids.a) ? true : undefined))
    const own = await until(async () => (await operatorA.getOwnAgents()).find((r) => r.agent === asId(agent)))
    expect(own).toEqual({ agent: asId(agent), conversations: 0, needsCredential: true })
  }, 120_000)

  it('transfer refusals: a guest → NotMemberError; the current operator → rejected', async () => {
    await expect(admin.previewAgentTransfer(asId(agent), asId(ids.guest))).rejects.toBeInstanceOf(NotMemberError)
    await expect(admin.transferAgent(asId(agent), asId(ids.a))).rejects.toThrow('Transfer rejected')
  }, 60_000)

  it('removing A: without a choice → OperatesAgentsError; to the person removed → NotMemberError; transfer to B keeps the agent', async () => {
    await expect(admin.removePerson(asId(ids.a))).rejects.toBeInstanceOf(OperatesAgentsError)
    await expect(admin.removePerson(asId(ids.a), { kind: 'transfer', to: asId(ids.a) })).rejects.toBeInstanceOf(NotMemberError)
    await admin.removePerson(asId(ids.a), { kind: 'transfer', to: asId(ids.b) })
    const r = await until(async () => {
      const found = await row(admin)
      return found?.operator === asId(ids.b) ? found : undefined
    })
    expect(r.orphan).toBe(false)
  }, 120_000)

  it('transfer to C, then removing C with "remove too": the agent leaves the list', async () => {
    await admin.transferAgent(asId(agent), asId(ids.c))
    await until(async () => ((await row(admin))?.operator === asId(ids.c) ? true : undefined))
    await admin.removePerson(asId(ids.c), { kind: 'remove' })
    removed = true
    // The agent account is deactivated by the exits job after its last exit (ADR-120 dec. 6).
    await until(async () => ((await row(admin)) === undefined ? true : undefined), 90_000)
  }, 180_000)
})
