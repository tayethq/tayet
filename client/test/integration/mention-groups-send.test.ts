// @vitest-environment jsdom
import { randomBytes } from 'node:crypto'
import type { MatrixClient } from 'matrix-js-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAcl, type Acl, type DomainEvent, type MentionGroupId, type UserId } from '../../src/acl'
import { MatrixGateway } from '../../src/acl/internal/matrix-client'
import { freshUsers } from '../support/fresh-users'
import { mintOidcSession } from '../support/mint-oidc'
import { admitToOrg, joinOrgChannel } from '../support/org-membership'
import { ESCROW_URL } from '../support/stack-env'
import { HOMESERVER, createRoom, findOwnEvent, invite, join, leave, synapseReachable, whoami } from '../support/synapse'

const handle = `send-group-${randomBytes(4).toString('hex')}`
const options = { mode: 'strict' as const, telemetry: { untranslated: () => {} }, serverUrl: HOMESERVER }
const mark = 'io.tayet.mention_groups'

async function until<T>(get: () => T | undefined | Promise<T | undefined>, timeout = 90_000): Promise<T> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await get()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('timed out waiting for mention group send')
}

describe.skipIf(!synapseReachable())('group marks on the stack', () => {
  let prevEscrow: string | undefined
  let adminToken: string | undefined
  let admin: Acl
  let sender: Acl
  let recipient: MatrixGateway
  let tokenA: string
  let tokenB: string
  let personB: UserId
  let groupId: MentionGroupId | undefined
  const rooms: string[] = []
  const received: DomainEvent[] = []

  beforeAll(async () => {
    prevEscrow = process.env.TAYET_ESCROW_URL
    process.env.TAYET_ESCROW_URL = ESCROW_URL
    adminToken = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgChannel(adminToken)
    const [a, b] = await freshUsers(['gsa', 'gsb'])
    tokenA = a.token
    tokenB = b.token
    await admitToOrg(tokenA, tokenB)
    await Promise.all([joinOrgChannel(tokenA), joinOrgChannel(tokenB)])
    personB = (await whoami(tokenB)) as UserId
    admin = createAcl(options)
    sender = createAcl(options)
    recipient = new MatrixGateway(options)
    recipient.subscribe((event) => received.push(event))
    await admin.connect(adminToken as Parameters<Acl['connect']>[0])
    await sender.connect(tokenA as Parameters<Acl['connect']>[0])
    await recipient.connect(tokenB as Parameters<Acl['connect']>[0])
    await admin.createMentionGroup({
      name: `Backend ${handle}`, handle, description: null,
      members: [(await whoami(tokenA)) as UserId, personB],
    })
    groupId = (await until(() => sender.listMentionGroups().find((g) => g.handle === handle && g.members.includes(personB)))).id
  }, 240_000)

  afterAll(async () => {
    try {
      if (groupId) await admin.setMentionGroupActive(groupId, false)
    } finally {
      for (const room of rooms) await Promise.allSettled([leave(tokenA, room), leave(tokenB, room)])
      await Promise.allSettled([admin?.disconnect(), sender?.disconnect(), recipient?.disconnect()])
      if (adminToken) {
        await fetch(`${HOMESERVER}/_matrix/client/v3/logout`, {
          method: 'POST', headers: { Authorization: `Bearer ${adminToken}` },
        })
      }
      if (prevEscrow === undefined) delete process.env.TAYET_ESCROW_URL
      else process.env.TAYET_ESCROW_URL = prevEscrow
    }
  }, 120_000)

  it.each([false, true])('expands and delivers the marker (encrypted=%s)', async (encrypted) => {
    if (!groupId) throw new Error('missing mention group')
    const id = groupId
    const roomId = await createRoom(tokenA, {
      name: `${handle}-${encrypted ? 'encrypted' : 'clear'}`,
      initialState: encrypted ? [{
        type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' },
      }] : undefined,
    })
    rooms.push(roomId)
    await invite(tokenA, roomId, personB)
    await join(tokenB, roomId)
    const channel = await until(async () => (await sender.getChannels()).find((c) => c.id === roomId))
    await until(async () => (await sender.getMembers(channel.id)).find((m) => m.user.id === personB && m.state === 'active'))
    const text = `Check @${handle} in ${encrypted ? 'encrypted' : 'clear'}`
    const sent = await sender.sendMessage(channel.id, { kind: 'text', text }, { groups: [id] })
    const wire = await findOwnEvent(tokenA, roomId, sent)
    expect(wire.type).toBe(encrypted ? 'm.room.encrypted' : 'm.room.message')
    if (encrypted) expect(wire.content).not.toHaveProperty([mark])
    const message = await until(() => received.find(
      (e): e is Extract<DomainEvent, { t: 'message.received' | 'message.edited' }> =>
        (e.t === 'message.received' || e.t === 'message.edited') &&
        e.message.body.kind === 'text' && e.message.body.text === text,
    ))
    expect(message.message).toMatchObject({
      mentionsMe: true,
      body: { rich: [{ t: 'p', children: [expect.anything(), { t: 'mention', group: id, handle }, expect.anything()] }] },
    })
    const sdk = (recipient as unknown as { client: MatrixClient }).client
    const event = await until(() => sdk.getRoom(roomId)?.findEventById(wire.event_id))
    expect(event.getOriginalContent()).toMatchObject({
      [mark]: [{ id, handle }],
      'm.mentions': { user_ids: [personB] },
    })
  }, 180_000)
})
