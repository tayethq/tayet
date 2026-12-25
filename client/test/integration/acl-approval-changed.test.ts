import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { EventType, type MatrixClient } from 'matrix-js-sdk'
import { brandChannelId, buildApprovalContent, buildApprovalEditContent } from '@tayet/shared/internal'
import type { DomainEvent, Message, OpaqueSession } from '../../src/acl'
import { MatrixGateway } from '../../src/acl/internal/matrix-client'
import { freshUsers } from '../support/fresh-users'
import { registerFresh } from '../support/provisioning-sync'
import { createRoom, getEvent, HOMESERVER, invite, join, mintToken, synapseReachable, whoami } from '../support/synapse'
import { until } from '../support/until'

const SYNAPSE = synapseReachable()
const options = [{ id: 'ok', label: 'Approve' }]
const clientOf = (gateway: MatrixGateway) => (gateway as unknown as { client: MatrixClient }).client

function fixture<T>(label: string, result: Promise<T>): Promise<T> {
  return result.catch(() => { throw new Error(label) })
}

async function send(client: MatrixClient, room: string, content: Record<string, unknown>): Promise<string> {
  const txn = client.makeTxnId()
  for (let attempt = 0; ; attempt++) {
    try {
      return (await client.sendEvent(room, EventType.RoomMessage, content as never, txn)).event_id
    } catch (error) {
      const wait = (error as { data?: { retry_after_ms?: number } }).data?.retry_after_ms
      if (wait === undefined || attempt >= 10) break
      await new Promise((resolve) => setTimeout(resolve, wait + 100))
    }
  }
  throw new Error('approval send failed')
}

describe.skipIf(!SYNAPSE)('changed approval request in an encrypted conversation', () => {
  const sessions = new Set<MatrixGateway>()
  const restoreLogs: Array<() => void> = []

  beforeAll(() => {
    for (const level of ['trace', 'debug', 'log', 'info', 'warn', 'error'] as const) {
      const log = vi.spyOn(console, level).mockImplementation(() => {})
      restoreLogs.push(() => log.mockRestore())
    }
  })

  async function connect(token: string, listener?: (event: DomainEvent) => void): Promise<MatrixGateway> {
    const session = new MatrixGateway({ mode: 'strict', telemetry: { untranslated: () => {} }, serverUrl: HOMESERVER }, { searchBackfill: false })
    sessions.add(session)
    if (listener) session.subscribe(listener)
    await fixture('approval session failed to connect', session.connect(token as OpaqueSession))
    return session
  }

  afterAll(async () => {
    try {
      for (const session of sessions) await fixture('approval session failed to disconnect', session.disconnect())
    } finally {
      for (const restore of restoreLogs) restore()
    }
  })

  it('shows the server instant live and after reload, then clears it when closed', async () => {
    const [person] = await fixture('approval reader provisioning failed', freshUsers(['changedreader']))
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
    const localpart = 'a-chng' + Array.from({ length: 8 }, () => alphabet.charAt(Math.floor(Math.random() * alphabet.length))).join('')
    await fixture('approval author provisioning failed', registerFresh(localpart))
    const token = await fixture('approval author session mint failed', mintToken(localpart))
    const [personId, agentId] = await fixture('approval identity lookup failed', Promise.all([whoami(person.token), whoami(token)]))
    const room = await fixture('encrypted approval room creation failed', createRoom(person.token, {
      name: 'Changed request',
      initialState: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
    }))
    await fixture('approval author invite failed', invite(person.token, room, agentId))
    await fixture('approval author join failed', join(token, room))

    const observed = new Map<string, Message>()
    const listener = (event: DomainEvent) => {
      if (event.t === 'message.received' || event.t === 'message.edited') observed.set(event.message.id, event.message)
    }
    const reader = await connect(person.token, listener)
    const author = clientOf(await connect(token))
    await until('the author sees both members in the encrypted conversation', () => {
      const channel = author.getRoom(room)
      return channel?.hasEncryptionStateEvent() && channel.getMyMembership() === 'join' &&
        channel.getMember(personId)?.membership === 'join' ? true : undefined
    })

    const card = await send(author, room, buildApprovalContent('Original', undefined, options))
    await until('the original request arrives', () => observed.get(card)?.body.kind === 'approval' || undefined)
    const edit = await send(author, room, buildApprovalEditContent('Edited', undefined, options, false, card))
    const wire = await fixture('approval edit wire read failed', getEvent(person.token, room, edit))
    expect(wire.type === EventType.RoomMessageEncrypted).toBe(true)
    const live = await until('the edit carries the change instant', () => {
      const body = observed.get(card)?.body
      return body?.kind === 'approval' ? body.changedAt : undefined
    })
    expect(live).toBe(wire.origin_server_ts)

    const keys = await fixture('approval room key export failed', clientOf(reader).getCrypto()!.exportRoomKeys())
    await fixture('approval reader failed to disconnect', reader.disconnect())
    sessions.delete(reader)
    observed.clear()
    const reloaded = await connect(await fixture('approval reader session mint failed', mintToken(person.name)), listener)
    await fixture('approval room key import failed', clientOf(reloaded).getCrypto()!.importRoomKeys(keys))
    const afterReload = await until('the reloaded timeline carries the change instant', async () => {
      const page = await fixture('reloaded approval timeline read failed', reloaded.getTimeline(brandChannelId(room)))
      const body = page.items.find((message) => message.id === card)?.body
      return body?.kind === 'approval' ? body.changedAt : undefined
    })
    expect(afterReload).toBe(wire.origin_server_ts)

    await send(author, room, buildApprovalEditContent('Edited', undefined, options, true, card))
    const cleared = await until('the request closes and clears the change instant', () => {
      const body = observed.get(card)?.body
      return body?.kind === 'approval' && body.state.kind === 'closed' ? body.changedAt === undefined : undefined
    })
    expect(cleared).toBe(true)
  }, 360_000)
})
