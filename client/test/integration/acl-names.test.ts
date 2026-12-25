// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAcl, NameInUseError } from '../../src/acl'
import type { Acl } from '../../src/acl'
import { freshUsers } from '../support/fresh-users'
import { admitToOrg, joinOrgChannel } from '../support/org-membership'
import { ESCROW_URL } from '../support/stack-env'
import { HOMESERVER, synapseReachable } from '../support/synapse'
import { until } from '../support/until'

describe.skipIf(!synapseReachable())('organization names through the ACL', () => {
  const sessions: Acl[] = []
  const suffix = `${process.pid}-${Date.now()}`
  const name = `acl-nomes-${suffix}`

  beforeAll(async () => {
    const users = await freshUsers(['nma', 'nmb'], { oidc: ['nma', 'nmb'] })
    await admitToOrg(...users.map(({ token }) => token))
    for (const { token } of users) await joinOrgChannel(token)
    // The route checks readiness before body validation. A 400 proves seeding finished without
    // consuming a reservation, while 503 means the registry is still loading.
    await until('name registry ready', async () => {
      const res = await fetch(ESCROW_URL + '/v1/org/names/reservations', {
        method: 'POST',
        headers: { Authorization: `Bearer ${users[0].token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '' }),
      })
      if (res.status === 400) return true
      if (res.status !== 503) throw new Error(`Names readiness returned ${res.status}`)
      return undefined
    }, { timeoutMs: 60_000, pollMs: 1_000 })
    for (const { token } of users) {
      const acl = createAcl({ mode: 'strict', telemetry: { untranslated: () => {} }, serverUrl: HOMESERVER })
      sessions.push(acl)
      await acl.connect(token as Parameters<Acl['connect']>[0])
    }
  }, 240_000)

  afterAll(async () => {
    await Promise.all(sessions.map((acl) => acl.disconnect()))
  })

  it('rejects normalized collisions across channels and nicknames and frees the old name on rename', async () => {
    const [owner, member] = sessions as [Acl, Acl]
    const channel = await owner.createChannel({ name, kind: 'public' })
    await expect(member.createChannel({ name: `Acl Nomes ${suffix.replace('-', ' ')}`, kind: 'public' }))
      .rejects.toBeInstanceOf(NameInUseError)
    await expect(member.updateMyProfile({ nickname: name })).rejects.toBeInstanceOf(NameInUseError)
    await owner.updateChannel(channel, { name: `acl-nomes-novo-${suffix}` })
    await until('old channel name released', async () => {
      try {
        return await member.createChannel({ name, kind: 'public' })
      } catch (error) {
        if (!(error instanceof NameInUseError)) throw error
        return undefined
      }
    }, { timeoutMs: 30_000, pollMs: 1_000 })
  }, 120_000)
})
