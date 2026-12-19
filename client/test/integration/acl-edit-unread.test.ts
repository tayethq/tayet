import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MatrixClient } from 'matrix-js-sdk'
import {
  buildApprovalAnswerContent,
  buildApprovalContent,
  buildApprovalEditContent,
  buildCommandsContent,
  buildCommandsEditContent,
  buildEditContent,
  buildPanelContent,
  buildPanelEditContent,
  buildTextContent,
} from '@tayet/shared/internal'
import type { Acl, AclTelemetry, ChannelId, MessageId } from '../../src/acl'
import { FOLD_RULES } from '../../src/acl/internal/fold-rules'
import { MatrixGateway } from '../../src/acl/internal/matrix-client'
import { freshUsers } from '../support/fresh-users'
import { registerFresh } from '../support/provisioning-sync'
import { createRoom, getEvent, HOMESERVER, invite, join, mintToken, setDisplayName, synapseReachable, whoami } from '../support/synapse'

const SYNAPSE = synapseReachable()
const telemetry: AclTelemetry = { untranslated: () => {} }
const viewerName = 'EditUnreadViewer'
const options = [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }]
const base32 = 'abcdefghijklmnopqrstuvwxyz234567'
const zero = { count: 0, mentions: 0 }
const barrierOnly = { count: 1, mentions: 0 }

type Participant = { token: string; id: string; acl: MatrixGateway; client: MatrixClient }
type Counts = { notification_count?: number; highlight_count?: number }
type JoinedRoom = {
  unread_notifications?: Counts
  unread_thread_notifications?: Record<string, Counts>
  timeline?: { events: { event_id: string }[] }
}

async function until<T>(label: string, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 60_000
  do {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 200))
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${label}`)
}

async function freshSync(token: string, roomId: string): Promise<JoinedRoom> {
  const filter = JSON.stringify({ room: { rooms: [roomId], timeline: { limit: 20 } } })
  const res = await fetch(`${HOMESERVER}/_matrix/client/v3/sync?filter=${encodeURIComponent(filter)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Fresh sync returned HTTP ${res.status}`)
  const sync = (await res.json()) as { rooms?: { join?: Record<string, JoinedRoom> } }
  const room = sync.rooms?.join?.[roomId]
  if (!room) throw new Error('Fresh sync omitted the joined room')
  return room
}

function unreadFromSync(room: JoinedRoom) {
  return [room.unread_notifications, ...Object.values(room.unread_thread_notifications ?? {})].reduce(
    (sum, entry) => ({
      count: sum.count + (entry?.notification_count ?? 0),
      mentions: sum.mentions + (entry?.highlight_count ?? 0),
    }),
    zero,
  )
}

describe.skipIf(!SYNAPSE)('edits do not count as unread', () => {
  const gateways: MatrixGateway[] = []
  let viewer: Participant
  let writer: Participant
  let agent: Participant

  async function connect(token: string, id: string): Promise<Participant> {
    const acl = new MatrixGateway({ mode: 'strict', telemetry, serverUrl: HOMESERVER }, { searchBackfill: false })
    gateways.push(acl)
    await acl.connect(token as Parameters<Acl['connect']>[0])
    const client = (acl as unknown as { client: MatrixClient }).client
    return { token, id, acl, client }
  }

  beforeAll(async () => {
    const [reader, person] = await freshUsers(['editv', 'editw'])
    const viewerId = await whoami(reader.token)
    await setDisplayName(reader.token, viewerId, viewerName)
    const localpart = 'a-edit' + Array.from({ length: 8 }, () => base32.charAt(Math.floor(Math.random() * base32.length))).join('')
    await registerFresh(localpart)
    const agentToken = await mintToken(localpart)

    viewer = await connect(reader.token, viewerId)
    writer = await connect(person.token, await whoami(person.token))
    agent = await connect(agentToken, await whoami(agentToken))
    await until('the viewer’s fold rules', async () => {
      const overrides = (await viewer.client.getPushRules()).global.override ?? []
      return FOLD_RULES.every(({ ruleId, relType }) => overrides.some((rule) =>
        rule.rule_id === ruleId && rule.enabled && rule.actions.length === 0 && rule.conditions?.length === 1 &&
        rule.conditions[0]?.kind === 'event_property_is' &&
        rule.conditions[0].key === 'content.m\\.relates_to.rel_type' && rule.conditions[0].value === relType,
      )) ? true : undefined
    })
  }, 240_000)

  afterAll(async () => {
    await Promise.all(gateways.map((acl) => acl.disconnect()))
  }, 60_000)

  async function roomFor(encrypted = false) {
    const roomId = await createRoom(viewer.token, {
      name: `edit-unread-${randomUUID()}`,
      initialState: encrypted
        ? [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }]
        : undefined,
    })
    for (const { token, id } of [writer, agent]) {
      await invite(viewer.token, roomId, id)
      await join(token, roomId)
    }
    const members = [viewer, writer, agent]
    for (const { client } of members) {
      await until('room membership and viewer display name in sync', () => {
        const room = client.getRoom(roomId)
        return room?.getMember(viewer.id)?.rawDisplayName === viewerName &&
          members.every(({ id }) => room.getMember(id)?.membership === 'join') &&
          room.hasEncryptionStateEvent() === encrypted ? true : undefined
      })
    }

    const channelId = roomId as unknown as ChannelId
    const aclUnread = () => viewer.acl.getChannels().find((channel) => channel.id === channelId)?.unread
    const seen = async (eventId: string) => until('the message in the viewer’s live sync', () => {
      const event = viewer.client.getRoom(roomId)?.findEventById(eventId)
      return event?.getType() === 'm.room.message' ? event : undefined
    })
    const markRead = async () => {
      await viewer.acl.markRead(channelId)
      await until('the read receipt to clear the counts', async () => {
        const unread = aclUnread()
        if (unread?.count !== 0 || unread.mentions !== 0) return undefined
        const server = unreadFromSync(await freshSync(viewer.token, roomId))
        return server.count === 0 && server.mentions === 0 ? true : undefined
      })
    }
    const send = async (from: Participant, content: Record<string, unknown>) => {
      const { event_id: id } = await from.client.sendMessage(roomId, content as never)
      if (encrypted) expect((await getEvent(viewer.token, roomId, id)).type).toBe('m.room.encrypted')
      return id
    }
    const readOriginal = async (eventId: string, counted = true) => {
      await seen(eventId)
      if (counted) await until('the original’s unread count', () => (aclUnread()?.count === 1 ? true : undefined))
      await markRead()
    }
    const expectOnlyBarrier = async () => {
      const id = await send(writer, buildTextContent('barrier'))
      await seen(id)
      const unread = await until('a positive ACL count after the barrier', () => {
        const counts = aclUnread()
        return counts && counts.count >= 1 ? counts : undefined
      })
      const sync = await until('the barrier in fresh sync with a positive count', async () => {
        const result = await freshSync(viewer.token, roomId)
        return result.timeline?.events.some((event) => event.event_id === id) &&
          unreadFromSync(result).count >= 1 ? result : undefined
      })
      expect(unreadFromSync(sync), 'fresh sync unread and highlights').toEqual(barrierOnly)
      expect(unread, 'ACL unread and mentions').toEqual(barrierOnly)
    }

    await markRead()
    return { roomId, send, readOriginal, expectOnlyBarrier }
  }

  for (const encrypted of [false, true]) {
    const mode = encrypted ? 'encrypted' : 'cleartext'

    it(`${mode}: three agent edits naming the viewer`, async () => {
      const room = await roomFor(encrypted)
      const target = await room.send(agent, buildTextContent('Status'))
      await room.readOriginal(target)
      for (let step = 1; step <= 3; step++) {
        await room.send(agent, buildEditContent(`Update ${step} for ${viewerName}`, undefined, target))
      }
      await room.expectOnlyBarrier()
    }, 300_000)

    it(`${mode}: a person answers and the agent closes the card naming the viewer`, async () => {
      const room = await roomFor(encrypted)
      const target = await room.send(agent, buildApprovalContent('Publish the release?', undefined, options))
      await room.readOriginal(target)
      await room.send(writer, buildApprovalAnswerContent(target, 'approve', 'Approve'))
      await room.send(agent, buildApprovalEditContent(`Approved by ${viewerName}`, undefined, options, true, target))
      await room.expectOnlyBarrier()
    }, 300_000)
  }

  for (const kind of ['panel', 'commands'] as const) {
    it(`cleartext: an agent edits its ${kind} naming the viewer`, async () => {
      const room = await roomFor()
      const anchor = await until('the room creation event', () =>
        agent.client.getRoom(room.roomId)?.currentState.getStateEvents('m.room.create', '')?.getId())
      const commands = [{ name: 'ship', description: 'Publish the release' }]
      const target = await room.send(agent, kind === 'panel'
        ? buildPanelContent('Release status', undefined, undefined, anchor)
        : buildCommandsContent(commands, anchor))
      await room.readOriginal(target, false)
      const text = `Release status for ${viewerName}`
      await room.send(agent, kind === 'panel'
        ? buildPanelEditContent({ text }, target)
        : buildCommandsEditContent({ commands: [{ name: 'ship', description: text }] }, target))
      await room.expectOnlyBarrier()
    }, 300_000)
  }

  it('cleartext: a person edits her own message through the ACL naming the viewer', async () => {
    const room = await roomFor()
    const target = await room.send(writer, buildTextContent('Release status'))
    await room.readOriginal(target)
    await writer.acl.editMessage(target as unknown as MessageId, { kind: 'text', text: `Release status for ${viewerName}` })
    await room.expectOnlyBarrier()
  }, 300_000)
})
