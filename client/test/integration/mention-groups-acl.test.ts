// @vitest-environment jsdom
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAcl, type Acl, type AclTelemetry, type MentionGroupId, type UserId } from '../../src/acl'
import { freshUsers } from '../support/fresh-users'
import { mintOidcSession } from '../support/mint-oidc'
import { admitToOrg, joinOrgChannel, orgSystemSession } from '../support/org-membership'
import { ESCROW_URL } from '../support/stack-env'
import { HOMESERVER, join, leave, synapseReachable, whoami } from '../support/synapse'

const SYNAPSE = synapseReachable()
const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const handle = `acl-group-${randomBytes(4).toString('hex')}`

async function until<T>(get: () => T | undefined, timeoutMs = 60_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const value = get()
    if (value !== undefined) return value
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

describe.skipIf(!SYNAPSE)('mention groups through the ACL against the dev-stack', () => {
  let prevEscrow: string | undefined
  let roomId: string
  let tokenB: string
  let userA: UserId
  let userB: UserId
  let admin: Acl
  let member: Acl
  let created = false
  let groupId: MentionGroupId | undefined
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
    const aliceToken = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgChannel(aliceToken)
    const [a, b] = await freshUsers(['gma', 'gmb'])
    tokenB = b.token
    ;({ roomId } = await orgSystemSession())
    await admitToOrg(a.token, b.token)
    await join(a.token, roomId)
    await join(b.token, roomId)
    userA = (await whoami(a.token)) as UserId
    userB = (await whoami(b.token)) as UserId
    admin = await connect(aliceToken)
    member = await connect(a.token)
  }, 240_000)

  afterAll(async () => {
    try {
      if (created) {
        const id = groupId ?? (await until(() => admin.listMentionGroups().find((g) => g.handle === handle))).id
        await admin.setMentionGroupActive(id, false)
      }
    } finally {
      for (const acl of acls) await acl.disconnect().catch(() => undefined)
      if (prevEscrow === undefined) delete process.env.TAYET_ESCROW_URL
      else process.env.TAYET_ESCROW_URL = prevEscrow
    }
  }, 120_000)

  it('lists both people, then filters the departing person and emits a fresh change', async () => {
    let changes = 0
    const unsubscribe = member.subscribe((event) => {
      if (event.t === 'mentionGroups.changed') changes += 1
    })
    try {
      await admin.createMentionGroup({ name: 'Backend', handle, description: null, members: [userA, userB] })
      created = true
      const group = await until(() => member.listMentionGroups().find((g) =>
        g.handle === handle && g.members.includes(userA) && g.members.includes(userB),
      ))
      groupId = group.id
      expect(group.members).toHaveLength(2)
      const beforeLeave = changes
      await leave(tokenB, roomId)
      await until(() => {
        const current = member.listMentionGroups().find((g) => g.id === group.id)
        return current?.members.length === 1 && current.members[0] === userA && changes > beforeLeave ? current : undefined
      })
    } finally {
      unsubscribe()
    }
  }, 150_000)
})
