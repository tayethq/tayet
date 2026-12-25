import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { EventType, type MatrixClient } from 'matrix-js-sdk'
import { MatrixGateway } from '../../src/acl/internal/matrix-client'
import { UntranslatableConceptError } from '@tayet/shared'
import { buildCardContent, buildCardEditContent, brandChannelId, eventToMessage } from '@tayet/shared/internal'
import type { AclMode, DomainEvent, Message, OpaqueSession } from '../../src/acl'
import { freshUsers } from '../support/fresh-users'
import { registerFresh } from '../support/provisioning-sync'
import { createRoom, getEvent, HOMESERVER, invite, join, mintToken, synapseReachable, whoami } from '../support/synapse'
import { until } from '../support/until'

const SYNAPSE = synapseReachable()
const clientOf = (gateway: MatrixGateway) => (gateway as unknown as { client: MatrixClient }).client
const telemetry = { untranslated: () => {} }
const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'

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
      if (wait !== undefined && attempt < 10) {
        await new Promise((resolve) => setTimeout(resolve, wait + 100))
        continue
      }
    }
    throw new Error('card send failed')
  }
}

const shows = (message: Message | undefined, title: string): boolean =>
  message?.body.kind === 'card' && message.body.blocks?.length === 1 &&
  message.body.blocks[0]?.kind === 'header' && message.body.blocks[0].text === title

describe.skipIf(!SYNAPSE)('structured cards across an encrypted conversation', () => {
  const sessions = new Set<MatrixGateway>()
  const restoreLogs: Array<() => void> = []
  beforeAll(() => {
    // SDK diagnostics can contain raw event, room and device identifiers.
    for (const level of ['trace', 'debug', 'log', 'info', 'warn', 'error'] as const) {
      const log = vi.spyOn(console, level).mockImplementation(() => {})
      restoreLogs.push(() => log.mockRestore())
    }
  })

  const connect = async (token: string, mode: AclMode = 'strict', listener?: (event: DomainEvent) => void) => {
    const gateway = new MatrixGateway({ mode, telemetry, serverUrl: HOMESERVER }, { searchBackfill: false })
    sessions.add(gateway)
    if (listener) gateway.subscribe(listener)
    await fixture('card session failed to connect', gateway.connect(token as OpaqueSession))
    return gateway
  }
  const disconnect = async (gateway: MatrixGateway) => {
    await fixture('card session failed to disconnect', gateway.disconnect())
    sessions.delete(gateway)
  }
  afterAll(async () => {
    try {
      for (const gateway of sessions) await disconnect(gateway)
    } finally {
      for (const restore of restoreLogs) restore()
    }
  })

  it('reads creation, replacement and reload and rejects the same type from a person', async () => {
    const [person] = await fixture('card reader provisioning failed', freshUsers(['cardreader']))
    const localpart = 'a-card' + Array.from({ length: 8 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('')
    await fixture('card agent provisioning failed', registerFresh(localpart))
    const agentToken = await fixture('card agent session mint failed', mintToken(localpart))
    const [personId, agentId] = await fixture('card fixture identity lookup failed', Promise.all([whoami(person.token), whoami(agentToken)]))
    const room = await fixture('encrypted card room creation failed', createRoom(person.token, {
      name: 'card reading',
      initialState: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
    }))
    await fixture('card agent invite failed', invite(person.token, room, agentId))
    await fixture('card agent join failed', join(agentToken, room))
    const observed = new Map<string, Message>()
    const viewer = await connect(person.token, 'strict', (event) => {
      if (event.t === 'message.received' || event.t === 'message.edited') observed.set(event.message.id, event.message)
    })
    const agent = await connect(agentToken)
    await until('both sessions see the encrypted conversation and its members', () =>
      [viewer, agent].every((gateway) => {
        const conversation = clientOf(gateway).getRoom(room)
        return conversation?.hasEncryptionStateEvent() && [personId, agentId].every((id) => conversation.getMember(id)?.membership === 'join')
      }) || undefined,
    )

    const id = await send(clientOf(agent), room, buildCardContent('Initial', [{ kind: 'header', text: 'Initial' }]))
    expect((await fixture('card wire read failed', getEvent(person.token, room, id))).type === EventType.RoomMessageEncrypted).toBe(true)
    await until('the original blocks arrive', () => shows(observed.get(id), 'Initial') || undefined)

    const replacement = await send(clientOf(agent), room, buildCardEditContent('Updated', [{ kind: 'header', text: 'Updated' }], id))
    expect((await fixture('card replacement wire read failed', getEvent(person.token, room, replacement))).type === EventType.RoomMessageEncrypted).toBe(true)
    await until('the replacement blocks arrive', () => shows(observed.get(id), 'Updated') || undefined)
    expect(observed.has(replacement)).toBe(false)

    const keys = await fixture('card session key export failed', clientOf(viewer).getCrypto()!.exportRoomKeys())
    await disconnect(viewer)
    const reloaded = await connect(await fixture('card reader session mint failed', mintToken(person.name)))
    await fixture('card session key import failed', clientOf(reloaded).getCrypto()!.importRoomKeys(keys))
    const channel = brandChannelId(room)
    await until('the reloaded timeline shows the replacement', async () => {
      const page = await fixture('reloaded card timeline read failed', reloaded.getTimeline(channel))
      return page.items.some((message) => message.id === id && shows(message, 'Updated')) || undefined
    })
    await disconnect(reloaded)
    await disconnect(agent)

    // Isolate the deliberately unsupported send from strict sync handlers, which rethrow asynchronously.
    const sender = await connect(await fixture('person send session mint failed', mintToken(person.name)), 'lenient')
    const sdk = clientOf(sender)
    await until('the person can send in the encrypted room', () => sdk.getRoom(room)?.hasEncryptionStateEvent() || undefined)
    const spoof = await send(sdk, room, buildCardContent('Spoof', [{ kind: 'header', text: 'Spoof' }]))
    const own = await until('the person holds their own event', () => sdk.getRoom(room)?.findEventById(spoof) ?? undefined)
    expect((await fixture('person card wire read failed', getEvent(person.token, room, spoof))).type === EventType.RoomMessageEncrypted).toBe(true)
    await fixture('person card decryption failed', sdk.decryptEventIfNeeded(own))
    expect(own.getSender() === personId).toBe(true)
    expect(own.getOriginalContent().msgtype === 'io.tayet.card').toBe(true)
    expect(() => eventToMessage(own, { mode: 'strict', telemetry, isDm: () => false })).toThrow(UntranslatableConceptError)
    expect(eventToMessage(own, { mode: 'lenient', telemetry, isDm: () => false })?.body.kind === 'unsupported').toBe(true)
  }, 300_000)
})
