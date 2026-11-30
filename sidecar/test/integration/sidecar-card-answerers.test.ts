import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ESCROW_URL, HS_URL, joinOrgChannel, mintOidcSession, stackUp, startWellKnown, until, whoamiStatus } from '../support/stack'
import { evt, startSidecar, type SidecarProcess } from '../support/sidecar-process'
import { startHuman, type Human } from '../support/human'
import { conversationToken, personToken } from '../../src/api/ids'
import type { ApiApprovalStatus, ApiMessage } from '../../src/api/contract'
import { connect, isOpen, type Frame as SocketFrame, type RawSocket } from '../support/slack-socket'

// A card that names who may answer it, against the stack: the agent asks through POST
// /v1/conversations/:id/approvals of dist/cli.js with `answerers` naming two of three people in an
// encrypted room. The card goes out with the list and with the named people in its mentions (none asked
// for). A request naming someone outside the conversation, or the agent itself, is refused with nothing
// sent. The person outside the list answers BY THE PROTOCOL first: no `approval.answered`, no seal, one
// `not-an-answerer` log line; then a named person answers → the event, the seal, GET state answered with
// the list. Then a restart: the file keeps only the mark, and the boot reads the list from the card on the
// server before judging the answers given while the agent was down. Last, a card with a list that the agent
// removes: the server serves it pruned with the removal under unsigned, and after a restart the card leaves
// the watch on the first pass (one line, no retry). Then the Slack layer: chat.postMessage with an `actions` block
// and `approvers` in an approval `metadata` naming two people; the person outside answers and no
// `block_actions` reaches the socket; a named person answers and it does. ONE encrypted room; one `a-` account per
// run is left deactivated on the stack, and one person per run is registered.

const STACK = stackUp()
const rand = (): string => Math.random().toString(36).slice(2, 8)
const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' },
  { id: 'reject', label: 'Rejeitar', style: 'danger' },
]
const MAS_CONTAINER = process.env.TAYET_MAS_CONTAINER ?? 'spike-mas-1'
const MAS_CONFIG = process.env.TAYET_MAS_CONFIG ?? '/config/config.yaml'

// A person of this run only (MAS-local), with a compatibility token Synapse already accepts.
async function freshPerson(prefix: string): Promise<string> {
  const name = `${prefix}${process.pid}${Math.floor(Math.random() * 1e6)}`
  execSync(`docker exec ${MAS_CONTAINER} mas-cli manage register-user -c ${MAS_CONFIG} --yes --ignore-password-complexity --password gatepass123 ${name} 2>&1`, { encoding: 'utf8' })
  const out = execSync(`docker exec ${MAS_CONTAINER} mas-cli manage issue-compatibility-token -c ${MAS_CONFIG} ${name} 2>&1`, { encoding: 'utf8' })
  const token = /mct_[A-Za-z0-9_]+/.exec(out)?.[0]
  if (token === undefined) throw new Error('could not mint the third person’s token')
  await until(async () => ((await whoamiStatus(token)) === 200 ? true : undefined), 30_000, 'the third person’s token active')
  return token
}

interface Frame {
  event?: string
  data?: Record<string, unknown>
}

// Minimal SSE reader (a copy of sidecar-approval.test.ts's).
function openEvents(url: string, token: string) {
  const frames: Frame[] = []
  const ctrl = new AbortController()
  void (async () => {
    const res = await fetch(`${url}/v1/events`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal })
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      let i
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const f: Frame = {}
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) f.event = line.slice(7)
          else if (line.startsWith('data: ')) f.data = JSON.parse(line.slice(6)) as Record<string, unknown>
        }
        if (f.event !== undefined) frames.push(f)
      }
    }
  })().catch(() => {})
  return { frames, close: () => ctrl.abort() }
}

describe.skipIf(!STACK)('sidecar ↔ stack: a card that names who may answer it', () => {
  let alice: string
  let agent: { userId: string; token: string }
  let wellKnown: Awaited<ReturnType<typeof startWellKnown>>
  let store: string
  let people: Human[] = []
  let p: SidecarProcess | undefined
  let url = ''
  let local = ''
  let room = ''
  let conv = ''
  let stream: ReturnType<typeof openEvents> | undefined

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
  const approvals = (): string => `/v1/conversations/${conv}/approvals`
  const answeredOf = (id: string): Array<Record<string, unknown>> => stream!.frames.filter((f) => f.event === 'approval.answered' && f.data?.id === id).map((f) => f.data!)
  const closesOf = (card: string) => people[0]!.events().filter((e) => e.relation?.rel_type === 'm.replace' && e.relation.event_id === card)
  const boot = async (): Promise<void> => {
    p = startSidecar(['--server', wellKnown.url, '--token', agent.token, '--store', store])
    url = (await p.waitFor(evt('api-listening'), 90_000)).url as string
    local = (await readFile(join(store, 'local.token'), 'utf8')).trim()
    stream = openEvents(url, local)
  }
  const fileCards = async (): Promise<Array<Record<string, unknown>>> => (JSON.parse(await readFile(join(store, 'approvals.json'), 'utf8')) as { cards: Array<Record<string, unknown>> }).cards

  beforeAll(async () => {
    alice = (await mintOidcSession('alice', 'alicepass123')).accessToken
    await joinOrgChannel(alice)
    const bob = (await mintOidcSession('bob', 'bobpass123')).accessToken
    const third = await freshPerson('ans')
    const res = await escrow('POST', '', { name: `Sidecar Answerers ${rand()}` })
    expect(res.status).toBe(201)
    agent = (await res.json()) as { userId: string; token: string }
    // Each person's token answers whoami before its client starts (the gate runs files side by side on the
    // stack; a whoami that is not 200 at that moment would start a client with no account). Status only.
    const ready = (token: string, who: string): Promise<true> =>
      until(
        async () => {
          const status = await whoamiStatus(token)
          if (status !== 200) process.stderr.write(`ANSWERERS_WHOAMI ${who} status=${status}\n`)
          return status === 200 ? true : undefined
        },
        60_000,
        `${who}'s token active`,
      )
    people = []
    for (const [token, who] of [[alice, 'first'], [bob, 'second'], [third, 'third']] as const) {
      await ready(token, who)
      people.push(await startHuman(token))
    }
    wellKnown = await startWellKnown(HS_URL)
    store = await mkdtemp(join(tmpdir(), 'sidecar-answerers-it-'))
    await boot()
  }, 240_000)

  afterAll(async () => {
    stream?.close()
    await p?.stop()
    for (const h of people) h.stop()
    if (agent !== undefined) await escrow('DELETE', `/${encodeURIComponent(agent.userId)}`)
    await wellKnown?.close()
    if (store !== undefined) await rm(store, { recursive: true, force: true })
  }, 60_000)

  it('1. alice invites the agent and two people to an encrypted room; all join', async () => {
    const [a, b, c] = people as [Human, Human, Human]
    room = await a.createEncryptedRoom([agent.userId, b.userId, c.userId])
    conv = conversationToken(room, false)
    await p!.waitFor((l) => l.evt === 'joined' && l.conversation === conv, 60_000)
    await b.join(room)
    await c.join(room)
    for (const u of [agent.userId, b.userId, c.userId]) await a.waitForMembership(room, u, 'join')
    await until(async () => ((await call('GET', `/v1/conversations/${conv}`)).status === 200 ? true : undefined), 30_000, 'the conversation')
  }, 120_000)

  it('2. naming someone outside the conversation, or the agent itself: 400 invalid_argument, nothing sent', async () => {
    const before = people[0]!.events().length
    for (const answerers of [[personToken(`@nobody${rand()}:${agent.userId.split(':')[1]}`)], [personToken(agent.userId)], [personToken(people[1]!.userId), personToken(people[1]!.userId)]]) {
      const r = await call('POST', approvals(), { text: `Recusado ${rand()}`, options: OPTIONS, answerers })
      expect([r.status, (r.json.error as { code?: string } | undefined)?.code]).toEqual([400, 'invalid_argument'])
    }
    // A barrier: a later message reaches alice, so a refused card would have too. Only this run’s agent counts:
    // alice is in the rooms of the files that run beside this one.
    const barrier = `Barreira ${rand()}`
    expect((await call('POST', `/v1/conversations/${conv}/messages`, { text: barrier })).status).toBe(200)
    await people[0]!.waitForMessage((m) => m.body === barrier)
    expect(people[0]!.events().slice(before).filter((e) => e.sender === agent.userId && e.content.msgtype === 'io.tayet.approval')).toEqual([])
  }, 120_000)

  it('3. the card names bob and the third person; alice answers first and nothing happens; bob answers → the event and the seal', async () => {
    const [a, b, c] = people as [Human, Human, Human]
    const named = [personToken(b.userId), personToken(c.userId)]
    const text = `Liberar o orçamento ${rand()}?`
    const r = await call('POST', approvals(), { text, options: OPTIONS, answerers: named })
    expect(r.status).toBe(200)
    const msg = r.json as unknown as ApiMessage
    expect(msg).toMatchObject({ conversation: conv, text, mentions: named, approval: { options: OPTIONS, state: 'open', answerers: named } })
    const ts = msg.id
    const got = await a.waitForMessage((m) => m.body === text)
    expect(got.wireType).toBe('m.room.encrypted')
    expect(got.content['io.tayet.approval']).toEqual({ options: OPTIONS, answerers: [b.userId, c.userId] })
    // The named are mentioned though the agent asked for no mention.
    expect(got.content['m.mentions']).toEqual({ user_ids: [b.userId, c.userId] })
    const card = got.eventId
    expect(await fileCards()).toEqual([{ conversation: conv, id: ts, options: OPTIONS, named: true }])

    await a.answerApproval(room, card, 'reject', 'Rejeitar')
    await p!.waitFor((l) => l.evt === 'approval-answer-ignored' && l.reason === 'not-an-answerer', 60_000)
    await new Promise((res) => setTimeout(res, 2_000))
    expect(answeredOf(ts)).toEqual([])
    expect(closesOf(card)).toEqual([])
    expect(((await call('GET', `${approvals()}/${ts}`)).json as unknown as ApiApprovalStatus).approval).toEqual({ options: OPTIONS, state: 'open', answerers: named })

    await b.answerApproval(room, card, 'approve', 'Aprovar')
    await until(() => (answeredOf(ts).length === 1 ? true : undefined), 60_000, 'the named answer’s event')
    expect(answeredOf(ts)).toEqual([{ type: 'approval.answered', conversation: conv, id: ts, option: 'approve', by: personToken(b.userId), at: expect.any(Number) as number }])
    const seal = await a.waitForEvent((e) => {
      const next = e.content['m.new_content'] as Record<string, unknown> | undefined
      const block = next?.['io.tayet.approval'] as { closed?: unknown } | undefined
      return e.relation?.rel_type === 'm.replace' && e.relation.event_id === card && block?.closed === true
    }, 60_000)
    expect((seal.content['m.new_content'] as Record<string, unknown>)['io.tayet.approval']).toEqual({ options: OPTIONS, answerers: [b.userId, c.userId], closed: true })
    const state = await until(async () => {
      const s = (await call('GET', `${approvals()}/${ts}`)).json as unknown as ApiApprovalStatus
      return s.approval?.state === 'answered' ? s : undefined
    }, 30_000, 'the sealed state')
    expect(state.approval).toEqual({ options: OPTIONS, state: 'answered', answer: { option: 'approve', by: personToken(b.userId), at: answeredOf(ts)[0]!.at }, answerers: named })
    await until(async () => ((await fileCards()).length === 0 ? true : undefined), 30_000, 'the card out of the file')
    expect(closesOf(card)).toHaveLength(1)
  }, 240_000)

  it('4. restart: the file says only that the card has a list; the boot reads who from the card on the server; the outside answer given while down never goes out, the named one does', async () => {
    const [a, b, c] = people as [Human, Human, Human]
    const named = [personToken(c.userId)]
    const text = `Assinar o contrato ${rand()}?`
    const r = await call('POST', approvals(), { text, options: OPTIONS, answerers: named })
    expect(r.status).toBe(200)
    const ts = (r.json as unknown as ApiMessage).id
    const card = (await a.waitForMessage((m) => m.body === text)).eventId
    expect(await fileCards()).toEqual([{ conversation: conv, id: ts, options: OPTIONS, named: true }])
    stream?.close()
    expect(await p!.stop()).toBe(0)
    // While the agent is down: bob (not named) answers first, then the named person.
    await b.answerApproval(room, card, 'reject', 'Rejeitar')
    await c.answerApproval(room, card, 'approve', 'Aprovar')
    await boot()
    await p!.waitFor(evt('approvals-loaded'), 60_000)
    await until(() => (answeredOf(ts).length === 1 ? true : undefined), 90_000, 'the named answer’s event after the boot')
    expect(answeredOf(ts)).toEqual([{ type: 'approval.answered', conversation: conv, id: ts, option: 'approve', by: personToken(c.userId), at: expect.any(Number) as number }])
    await a.waitForEvent((e) => {
      const next = e.content['m.new_content'] as Record<string, unknown> | undefined
      const block = next?.['io.tayet.approval'] as { closed?: unknown } | undefined
      return e.relation?.rel_type === 'm.replace' && e.relation.event_id === card && block?.closed === true
    }, 60_000)
    await until(async () => ((await fileCards()).length === 0 ? true : undefined), 30_000, 'the card out of the file')
    expect(answeredOf(ts)).toHaveLength(1)
  }, 300_000)

  it('5. a card with a list that the agent removed: the server serves it removed; after a restart it leaves the watch on the first pass, no retry', async () => {
    const [a, b] = people as [Human, Human, Human]
    const text = `Fechar o trimestre ${rand()}?`
    const r = await call('POST', approvals(), { text, options: OPTIONS, answerers: [personToken(b.userId)] })
    expect(r.status).toBe(200)
    const ts = (r.json as unknown as ApiMessage).id
    const card = (await a.waitForMessage((m) => m.body === text)).eventId
    expect((await call('DELETE', `/v1/conversations/${conv}/messages/${ts}`)).status).toBe(204)
    // The server's copy of the removed card, as the agent reads it: pruned, the removal under unsigned.
    const raw = await until(async () => {
      const res = await fetch(`${HS_URL}/_matrix/client/v3/rooms/${encodeURIComponent(room)}/event/${encodeURIComponent(card)}`, { headers: { authorization: `Bearer ${agent.token}` } })
      const body = (await res.json()) as { unsigned?: { redacted_because?: unknown }; content?: Record<string, unknown> }
      return res.status === 200 && body.unsigned?.redacted_because !== undefined ? body : undefined
    }, 30_000, 'the removed card on the server')
    expect(raw.content).toEqual({})
    expect(await fileCards()).toEqual([{ conversation: conv, id: ts, options: OPTIONS, named: true }])
    stream?.close()
    expect(await p!.stop()).toBe(0)
    await boot()
    await p!.waitFor((l) => l.evt === 'approval-card-gone' && l.stage === 'answerers', 90_000)
    await until(async () => ((await fileCards()).length === 0 ? true : undefined), 30_000, 'the removed card out of the file')
    await new Promise((res) => setTimeout(res, 2_000))
    expect(p!.lines.filter((l) => l.evt === 'approval-check-failed')).toEqual([])
    expect(answeredOf(ts)).toEqual([])
  }, 300_000)

  it('6. the Slack layer: approvers in an approval metadata; the person outside answers and no block_actions goes out; a named person answers and it does', async () => {
    const [a, b, c] = people as [Human, Human, Human]
    const slack = async (method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const res = await fetch(`${url}/slack/api/${method}`, { method: 'POST', headers: { authorization: `Bearer ${local}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return (await res.json()) as Record<string, unknown>
    }
    const opened = await slack('apps.connections.open', {})
    expect(opened.ok).toBe(true)
    const conn = await connect(opened.url as string)
    if (!isOpen(conn)) throw new Error(`socket refused: ${conn.status}`)
    const sock: RawSocket = conn
    try {
      await sock.next((f) => f.type === 'hello', 30_000)
      const text = `Aprovar o pagamento ${rand()}?`
      const named = [personToken(b.userId), personToken(c.userId)]
      const posted = await slack('chat.postMessage', {
        channel: conv,
        text,
        blocks: [{ type: 'actions', block_id: 'pay', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Aprovar' }, action_id: 'approve', style: 'primary' }, { type: 'button', text: { type: 'plain_text', text: 'Rejeitar' }, action_id: 'reject', style: 'danger' }] }],
        metadata: { event_type: 'approval', event_payload: { approvers: named } },
      })
      expect(posted.ok).toBe(true)
      const ts = posted.ts as string
      const got = await a.waitForMessage((m) => m.body === text)
      // Only this run's agent: the card is the one this agent sent.
      expect(got.sender).toBe(agent.userId)
      expect(got.content['io.tayet.approval']).toEqual({ options: OPTIONS, answerers: [b.userId, c.userId] })
      const card = got.eventId
      const clicks = (): SocketFrame[] => sock.frames.filter((f) => f.type === 'interactive' && (f.payload as { container?: { message_ts?: unknown } } | undefined)?.container?.message_ts === ts)
      const ignored = (): number => p!.lines.filter((l) => l.evt === 'approval-answer-ignored' && l.reason === 'not-an-answerer').length
      const before = ignored()

      await a.answerApproval(room, card, 'reject', 'Rejeitar')
      await until(() => (ignored() > before ? true : undefined), 60_000, 'the outside answer ignored')
      await new Promise((res) => setTimeout(res, 2_000))
      expect(clicks()).toEqual([])
      expect(closesOf(card)).toEqual([])

      await c.answerApproval(room, card, 'approve', 'Aprovar')
      const click = await sock.next((f) => clicks().includes(f), 60_000)
      sock.send({ envelope_id: click.envelope_id })
      const payload = click.payload as Record<string, unknown>
      expect(payload).toMatchObject({ type: 'block_actions', user: { id: personToken(c.userId) }, channel: { id: conv }, container: { message_ts: ts } })
      expect((payload.actions as Array<Record<string, unknown>>)[0]).toMatchObject({ action_id: 'approve', block_id: 'pay' })
      expect(clicks()).toHaveLength(1)
    } finally {
      sock.ws.terminate()
    }
  }, 240_000)
})
