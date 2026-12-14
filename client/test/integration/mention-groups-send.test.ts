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
const mark = 'io.tayet.mentions'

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
    const sent = await sender.sendMessage(channel.id, { kind: 'text', text, rich: [{ t: 'p', children: [
      { t: 'text', text: 'Check ' }, { t: 'mention', ref: 0, label: handle },
      { t: 'text', text: ` in ${encrypted ? 'encrypted' : 'clear'}` },
    ] }] }, { chips: [{ group: id }] })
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
      [mark]: [{ group: id, handle }],
      formatted_body: expect.stringContaining(`<span data-tayet-mention="0">@${handle}</span>`),
      'm.mentions': { user_ids: [personB] },
    })

    if (!encrypted) return
    const measurements = []
    for (const { size, formatted, anchored } of [
      { size: 14_850, formatted: false, anchored: true },
      { size: 25_082, formatted: false, anchored: false },
      { size: 15_100, formatted: true, anchored: false },
    ]) {
      const filler = 'x'.repeat(size - ' @Ana'.length)
      const text = filler + ' @Ana'
      expect(Buffer.byteLength(text)).toBe(size)
      const ref = { t: 'mention' as const, ref: 0, label: 'Ana' }
      const plain = { t: 'text' as const, text: filler }
      const id = await sender.sendMessage(channel.id, { kind: 'text', text, rich: [{ t: 'p', children: [
        formatted ? { t: 'strong', children: [plain] } : plain, { t: 'text', text: ' ' }, ref,
      ] }] }, { mentions: [personB], chips: [{ user: personB }] })
      const wire = await findOwnEvent(tokenA, roomId, id)
      expect(wire.type).toBe('m.room.encrypted')
      const event = await until(() => {
        const candidate = sdk.getRoom(roomId)?.findEventById(wire.event_id)
        return candidate?.getType() === 'm.room.message' && !candidate.isDecryptionFailure() ? candidate : undefined
      })
      const clear = event.getOriginalContent()
      expect(clear).toHaveProperty([mark], anchored ? [{ user: personB, label: 'Ana' }] : [])
      expect(clear).toHaveProperty(['m.mentions', 'user_ids'], [personB])
      expect(clear.formatted_body !== undefined).toBe(anchored || formatted)
      expect(String(clear.formatted_body).includes('data-tayet-mention')).toBe(anchored)
      const clearBytes = Buffer.byteLength(JSON.stringify(clear))
      const wireBytes = Buffer.byteLength(JSON.stringify(wire.content))
      measurements.push({ size, formatted, anchored, clearBytes, wireBytes, sent: true })
      if (anchored) {
        expect(clearBytes).toBeGreaterThan(29_800)
        expect(clearBytes).toBeLessThanOrEqual(30_000)
      }
      expect(wireBytes).toBeGreaterThan(clearBytes)
    }
    console.info('ADR-130 encrypted mention measurements', measurements)
  }, 240_000)
})
