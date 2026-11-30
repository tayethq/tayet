// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createAcl } from '../../src/acl'
import type { Acl, AclTelemetry, AgentExit, ChannelId, DomainEvent, PageCursor, UserId } from '../../src/acl'
import { mintOidcSession } from '../support/mint-oidc'
import { admitToOrg, joinOrgChannel, orgSystemSession } from '../support/org-membership'
import { ESCROW_URL } from '../support/stack-env'
import { createRoom, HOMESERVER, invite, join, mintToken, sendText, setDisplayName, synapseReachable, whoami } from '../support/synapse'
import { liftMessageRatelimit, mintAdminToken, PROBE_USER } from '../support/synapse-admin'
import { freshUsers } from '../support/fresh-users'

// ADR-120 (Proposto) dec. 9, PLANO-ADMIN 2a-3 (M1, M2, P7): a real transfer, and the exit it leaves read through
// the ACL by a member and by a guest — live, and from an old page in a session born after the conversation moved
// on. The agent is born with alice (the admin fixture) as its operator, joins a room of the member M with the
// guest G, and is transferred to A, who is not in that room: it leaves with `transfer` and A as the person. The
// member confirms A as the current operator in #all; the guest cannot (no #all). Auto-skip without the stack.

const SYNAPSE = synapseReachable()
const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const asId = (raw: string): UserId => raw as unknown as UserId
const asChannel = (raw: string): ChannelId => raw as unknown as ChannelId

async function until<T>(get: () => T | undefined | Promise<T | undefined>, timeoutMs = 90_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await get()
    if (v !== undefined) return v
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 250))
  }
}

describe.skipIf(!SYNAPSE)('agent exits through the ACL (ADR-120 dec. 9, 2a-3)', () => {
  let prevEscrow: string | undefined
  let aliceToken: string
  const acls: Acl[] = []
  const ids = { a: '', m: '', g: '' }
  const names = { m: '', g: '' }
  let memberToken = ''
  let agent = ''
  let agentName = ''
  let roomId = ''
  let member: Acl
  let guest: Acl
  const memberEvents: DomainEvent[] = []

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
    const [a, m, g] = await freshUsers(['exa', 'exm', 'exg'])
    names.m = m.name
    names.g = g.name
    memberToken = m.token
    await admitToOrg(a.token, m.token)
    const org = await orgSystemSession()
    await join(a.token, org.roomId)
    await join(m.token, org.roomId)
    ids.a = await whoami(a.token)
    ids.m = await whoami(m.token)
    ids.g = await whoami(g.token)
    await setDisplayName(a.token, ids.a, `Operadora ${a.name}`)
    // M sends the messages that push the exit out of a new session's window.
    await liftMessageRatelimit(mintAdminToken(PROBE_USER), ids.m)
    agentName = `Saidor ${Math.random().toString(36).slice(2, 8)}`
    const res = await fetch(`${ESCROW_URL}/v1/agents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: agentName }),
    })
    expect(res.status).toBe(201)
    const created = (await res.json()) as { userId: string; token: string }
    agent = created.userId
    roomId = await createRoom(m.token, { name: `saidas-${m.name}` })
    await invite(m.token, roomId, agent)
    await join(created.token, roomId)
    await invite(m.token, roomId, ids.g)
    await join(g.token, roomId)
    member = await connect(m.token)
    guest = await connect(g.token)
    member.subscribeChannel(asChannel(roomId), (e) => memberEvents.push(e))
  }, 240_000)

  afterAll(async () => {
    for (const acl of acls) await acl.disconnect().catch(() => undefined)
    if (agent) await fetch(`${ESCROW_URL}/v1/agents/${encodeURIComponent(agent)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${aliceToken}` } })
    if (prevEscrow === undefined) delete process.env.TAYET_ESCROW_URL
    else process.env.TAYET_ESCROW_URL = prevEscrow
  }, 60_000)

  const onlyExit = async (acl: Acl): Promise<AgentExit | undefined> => {
    const exits = await acl.listAgentExits(asChannel(roomId))
    return exits.length > 0 ? exits[0] : undefined
  }

  it('the transfer to A leaves the room: the member reads A, live, by agentExits.changed', async () => {
    const admin = await connect(aliceToken)
    await admin.transferAgent(asId(agent), asId(ids.a))
    const exit = await until(async () => {
      const found = await onlyExit(member)
      return found?.person !== undefined ? found : undefined
    })
    expect(exit).toMatchObject({ agent: asId(agent), agentAt: { name: agentName }, code: 'transfer', person: asId(ids.a), byYou: false })
    expect(exit.agentAt.color).toBeDefined()
    const changed = memberEvents.flatMap((e) => (e.t === 'agentExits.changed' ? [e.exits] : []))
    expect(changed.at(-1)?.map((e) => e.id)).toEqual([exit.id])
    // Not a message, never an unread.
    expect(memberEvents.some((e) => e.t === 'message.received' && (e.message.id as unknown as string) === (exit.id as unknown as string))).toBe(false)
  }, 180_000)

  it('the guest reads the same exit live, without the person and without the colour', async () => {
    const exit = await until(() => onlyExit(guest))
    expect(exit).toMatchObject({ agent: asId(agent), agentAt: { name: agentName }, code: 'transfer', byYou: false })
    expect(exit.person).toBeUndefined()
    expect(exit.agentAt.color).toBeUndefined()
  }, 120_000)

  it('an old page: a session born after 35 messages finds the exit only once it pages back to it', async () => {
    for (let i = 0; i < 35; i += 1) await sendText(memberToken, roomId, `depois ${i}`)
    for (const [who, expectPerson] of [
      [names.m, true],
      [names.g, false],
    ] as const) {
      // A new token is a new device: the server's /sync cache does not answer the old snapshot.
      const fresh = await connect(await mintToken(who))
      const channel = asChannel(roomId)
      await until(async () => ((await fresh.getChannels()).some((c) => c.id === channel) ? true : undefined))
      const first = await fresh.getTimeline(channel)
      expect(await fresh.listAgentExits(channel)).toEqual([])
      let cursor: PageCursor | undefined = first.nextCursor
      for (let page = 0; page < 4 && cursor && (await fresh.listAgentExits(channel)).length === 0; page += 1) {
        cursor = (await fresh.getTimeline(channel, { cursor })).nextCursor
      }
      const [exit] = await fresh.listAgentExits(channel)
      expect(exit).toMatchObject({ agentAt: { name: agentName }, code: 'transfer' })
      if (expectPerson) expect(exit!.person).toBe(asId(ids.a))
      else expect(exit!.person).toBeUndefined()
    }
  }, 240_000)
})
