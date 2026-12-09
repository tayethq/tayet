import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createAcl } from '../../src/acl'
import type { Acl, AclTelemetry, DomainEvent, Message, MessageBody, MessageId } from '../../src/acl'
import { createRoom, HOMESERVER, invite, join, mintToken, synapseReachable, whoami } from '../support/synapse'
import { registerFresh } from '../support/provisioning-sync'
import { freshUsers, type FreshUser } from '../support/fresh-users'
import { APPROVAL_BLOCK, APPROVAL_MSGTYPE, APPROVAL_RESPONSE_BLOCK, APPROVAL_RESPONSE_MSGTYPE, RESPONSE_REL_TYPE } from '@tayet/shared/internal'

// A card that names who may answer it, against the real server, in an encrypted conversation with three
// people and an agent account (the reserved `a-` localpart, born here only in the test). The card names
// two of the three. The third person's verb is refused, and an answer they send by the protocol reaches
// the server and leaves the card open for everyone; then a named person answers and the card resolves
// for everyone. No id, token or body is ever in the output.
// Auto-skip without the stack (issue #7); fileParallelism:false serializes the gates.

const SYNAPSE = synapseReachable()
const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' },
  { id: 'reject', label: 'Recusar' },
]

async function until<T>(get: () => T | undefined | Promise<T | undefined>, timeoutMs = 150_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await get()
    if (v !== undefined) return v
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function agentLocalpart(): string {
  let tail = ''
  for (let i = 0; i < 8; i++) tail += BASE32[Math.floor(Math.random() * BASE32.length)]
  return `a-answ${tail}`
}

let txn = 0
// A burst of sends meets the server's message rate limit: wait as long as it says and send again with
// the same transaction id (the server dedupes it).
async function send(token: string, roomId: string, content: Record<string, unknown>): Promise<string> {
  txn += 1
  const url = `${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/answ${txn}_${process.pid}`
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(content),
    })
    if (res.status === 429 && attempt < 10) {
      const wait = ((await res.json().catch(() => ({}))) as { retry_after_ms?: number }).retry_after_ms ?? 1000
      await new Promise((r) => setTimeout(r, wait + 100))
      continue
    }
    if (!res.ok) throw new Error(`send -> ${res.status}`)
    return ((await res.json()) as { event_id: string }).event_id
  }
}

const rawAnswer = (cardId: string, option: string): Record<string, unknown> => ({
  msgtype: APPROVAL_RESPONSE_MSGTYPE,
  body: option,
  [APPROVAL_RESPONSE_BLOCK]: { option },
  'm.relates_to': { rel_type: RESPONSE_REL_TYPE, event_id: cardId },
})

type Card = Extract<MessageBody, { kind: 'approval' }>
const cardOf = (events: DomainEvent[], cardId: string): Message[] =>
  events.flatMap((e) => ((e.t === 'message.received' || e.t === 'message.edited') && e.message.id === (cardId as unknown as MessageId) ? [e.message] : []))
const lastCard = (events: DomainEvent[], cardId: string): Card | undefined => {
  const body = cardOf(events, cardId).at(-1)?.body
  return body?.kind === 'approval' ? body : undefined
}

describe.skipIf(!SYNAPSE)('approval card that names who may answer — three people, encrypted conversation', () => {
  let people: readonly FreshUser[]
  let ids: string[]
  let acls: Acl[]
  const events: DomainEvent[][] = [[], [], []]
  let agentToken: string
  let roomId: string
  let name: string

  const forwardRelations = async (cardId: string, token: string): Promise<Array<{ event_id: string }>> => {
    const res = await fetch(
      `${HOMESERVER}/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(cardId)}/${encodeURIComponent(RESPONSE_REL_TYPE)}?dir=f&limit=50`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    if (!res.ok) throw new Error(`relations -> ${res.status}`)
    return ((await res.json()) as { chunk: Array<{ event_id: string }> }).chunk
  }
  const seenByAll = async (cardId: string): Promise<void> => {
    for (const ev of events) await until(() => cardOf(ev, cardId)[0])
  }

  beforeAll(async () => {
    people = await freshUsers(['answa', 'answb', 'answc'])
    ids = await Promise.all(people.map((p) => whoami(p.token)))
    const localpart = agentLocalpart()
    await registerFresh(localpart)
    agentToken = await mintToken(localpart)
    acls = people.map(() => createAcl({ mode: 'strict', telemetry: noopTelemetry, serverUrl: HOMESERVER }))
    acls.forEach((acl, i) => acl.subscribe((e) => events[i]!.push(e)))
    for (let i = 0; i < acls.length; i++) await acls[i]!.connect(people[i]!.token as Parameters<Acl['connect']>[0])

    name = `tayet-answerers-${process.pid}-${Math.floor(Math.random() * 1e6)}`
    roomId = await createRoom(people[0]!.token, {
      name,
      initialState: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
    })
    for (const token of [people[1]!.token, people[2]!.token, agentToken]) {
      await invite(people[0]!.token, roomId, await whoami(token))
      await join(token, roomId)
    }
    for (const ev of events) {
      await until(() => ev.find((e) => e.t === 'channel.changed' && e.channel.name === `#${name}`))
    }
  }, 300_000)

  afterAll(async () => {
    for (const acl of acls ?? []) await acl.disconnect()
  })

  it('the person outside the list answers first and the card stays open; a named person answers and it resolves', async () => {
    // People 0 and 1 are named; person 2 is not.
    const cardId = await send(agentToken, roomId, {
      msgtype: APPROVAL_MSGTYPE,
      body: 'Liberar o orçamento?',
      [APPROVAL_BLOCK]: { options: OPTIONS, answerers: [ids[0], ids[1]] },
    })
    await seenByAll(cardId)
    for (const ev of events) expect(lastCard(ev, cardId)).toMatchObject({ answerers: [ids[0], ids[1]], state: { kind: 'open' } })

    // The verb refuses the person who is not named; an answer sent by the protocol reaches the server.
    await expect(acls[2]!.answerApproval(cardId as unknown as MessageId, 'reject')).rejects.toThrow('approval card not open')
    await send(people[2]!.token, roomId, rawAnswer(cardId, 'reject'))
    await until(async () => ((await forwardRelations(cardId, people[0]!.token)).length === 1 ? true : undefined))
    // A barrier: a later message reaches everyone, so the outside answer did too.
    const barrier = await send(agentToken, roomId, { msgtype: APPROVAL_MSGTYPE, body: 'Barreira', [APPROVAL_BLOCK]: { options: OPTIONS } })
    await seenByAll(barrier)
    for (const ev of events) expect(lastCard(ev, cardId)?.state).toEqual({ kind: 'open' })

    await acls[1]!.answerApproval(cardId as unknown as MessageId, 'approve')
    for (const ev of events) {
      await until(() => {
        const s = lastCard(ev, cardId)?.state
        return s?.kind === 'answered' && s.by === ids[1] && s.option === 'approve' ? s : undefined
      })
    }
  }, 300_000)
})

describe('ACL card answerers (availability)', () => {
  it(SYNAPSE ? 'stack reachable' : 'stack down — skipped', () => {
    expect(typeof SYNAPSE).toBe('boolean')
  })
})
