import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ESCROW_URL, HS_URL, joinOrgChannel, mintOidcSession, stackUp, startWellKnown, until } from '../support/stack'
import { evt, startSidecar, type SidecarProcess } from '../support/sidecar-process'
import { startHuman, type Human, type Received } from '../support/human'
import { conversationToken } from '../../src/api/ids'
import type { ApiCardStatus, ApiMessage } from '../../src/api/contract'
import { CARD_BLOCK, CARD_MSGTYPE } from '@tayet/shared/internal'

const STACK = stackUp()
const rand = (): string => Math.random().toString(36).slice(2, 8)

describe.skipIf(!STACK)('sidecar ↔ stack: structured cards', () => {
  let alice: string
  let agent: { userId: string; token: string } | undefined
  let wellKnown: Awaited<ReturnType<typeof startWellKnown>>
  let store: string
  let person: Human
  let p: SidecarProcess | undefined
  let url = ''
  let local = ''
  let room = ''
  let conv = ''

  const escrow = (method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${ESCROW_URL}/v1/agents${path}`, {
      method,
      headers: { Authorization: `Bearer ${alice}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { authorization: `Bearer ${local}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, json: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown> }
  }
  const cards = (): string => `/v1/conversations/${conv}/cards`
  const boot = async (): Promise<void> => {
    p = startSidecar(['--server', wellKnown.url, '--token', agent!.token, '--store', store])
    url = (await p.waitFor(evt('api-listening'), 90_000).catch(() => { throw new Error('API did not start') })).url as string
    local = (await readFile(join(store, 'local.token'), 'utf8')).trim()
  }
  const status = async (id: string): Promise<ApiCardStatus> => {
    const res = await call('GET', cards() + '/' + id)
    expect(res.status).toBe(200)
    return res.json as unknown as ApiCardStatus
  }
  const blocks = (text: string) => [{ type: 'section', text }]
  const receive = (body: string): Promise<Received> =>
    person.waitForMessage((m) => m.sender === agent!.userId && m.content.msgtype === CARD_MSGTYPE && m.body === body)
  const edits = (target: string) => person.events().filter((e) => e.relation?.rel_type === 'm.replace' && e.relation.event_id === target)
  const replacement = (content: Record<string, unknown>) => content['m.new_content'] as Record<string, unknown> | undefined

  beforeAll(async () => {
    alice = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgChannel(alice)
    const res = await escrow('POST', '', { name: `Sidecar Card ${rand()}` })
    expect(res.status).toBe(201)
    agent = (await res.json()) as { userId: string; token: string }
    person = await startHuman(alice)
    wellKnown = await startWellKnown(HS_URL)
    store = await mkdtemp(join(tmpdir(), 'sidecar-cards-it-'))
    await boot()
    room = await person.createEncryptedRoom([agent.userId])
    conv = conversationToken(room, false)
    await p!.waitFor((l) => l.evt === 'joined' && l.conversation === conv, 60_000).catch(() => { throw new Error('agent did not join') })
    await person.waitForMembership(room, agent.userId, 'join')
    await until(async () => ((await call('GET', `/v1/conversations/${conv}`)).status === 200 ? true : undefined), 30_000, 'the conversation')
  }, 240_000)

  afterAll(async () => {
    await p?.stop()
    person?.stop()
    if (agent !== undefined) await escrow('DELETE', `/${encodeURIComponent(agent.userId)}`)
    await wellKnown?.close()
    if (store !== undefined) await rm(store, { recursive: true, force: true })
  }, 60_000)

  it('sends a threaded card to a decrypting reader, coalesces edits and keeps the target after a restart', async () => {
    const root = await call('POST', `/v1/conversations/${conv}/messages`, { text: 'Build thread' })
    expect(root.status).toBe(200)
    const thread = (root.json as unknown as ApiMessage).id
    const initial = await call('POST', cards(), { text: 'Build', blocks: blocks('**Running**'), markdown: true, thread })
    expect(initial.status).toBe(200)
    const id = (initial.json as unknown as ApiMessage).id
    const received = await receive('Build')
    expect(received.wireType).toBe('m.room.encrypted')
    expect(received.relation?.rel_type).toBe('m.thread')
    expect(received.content[CARD_BLOCK]).toMatchObject({ blocks: [{ type: 'section', text: { text: '**Running**' } }] })

    const path = cards() + '/' + id
    expect((await call('PUT', path, { blocks: blocks('Warm-up') })).status).toBe(202)
    await person.waitForEvent((e) => e.relation?.event_id === received.eventId && replacement(e.content)?.body === 'Warm-up')
    const before = edits(received.eventId).length
    for (const text of ['First', 'Second', 'Done']) expect((await call('PUT', path, { blocks: blocks(text) })).status).toBe(202)
    expect((await status(id)).pending).toBe(true)
    const edited = await person.waitForEvent((e) => e.relation?.event_id === received.eventId && replacement(e.content)?.body === 'Done', 90_000)
    expect(replacement(edited.content)?.[CARD_BLOCK]).toMatchObject({ blocks: [{ type: 'section', text: { text: 'Done' } }] })
    expect(edits(received.eventId).length - before).toBeLessThanOrEqual(2)
    await until(async () => {
      const current = await status(id)
      return !current.pending && current.message.text === 'Done' ? true : undefined
    }, 60_000, 'the confirmed replacement')
    expect((await status(id)).message.thread === thread).toBe(true)

    await p!.stop()
    await boot()
    await until(async () => (await call('GET', path)).status === 200 ? true : undefined, 60_000, 'the card after restart')
    expect((await call('PUT', path, { blocks: blocks('After restart') })).status).toBe(202)
    await person.waitForEvent((e) => e.relation?.event_id === received.eventId && replacement(e.content)?.body === 'After restart', 90_000)
  }, 300_000)
})
