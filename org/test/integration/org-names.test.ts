import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import { nameKeys } from '../../src/names.ts'
import { admitMember, compatToken, ESCROW_URL, hs, joinOrgRoom, mintOidcSession, orgRoom, registerUser, stackUp, until } from '../support/stack.ts'

const UP = stackUp()
// The dev-stack's throwaway key (infra/dev-stack/compose.yaml).
const keys = nameKeys('abababababababababababababababababababababababababababababababab')
const ORG_CONTAINER = (process.env.TAYET_MAS_CONTAINER ?? 'spike-mas-1').replace('-mas-', '-org-')
const PATH = '/v1/org/names/reservations'
const tag = randomBytes(4).toString('hex')
// The first boot of a stack with many named rooms seeds them all under the default rate limit.
const SEED_CAP_MS = 40 * 60_000

type StateEvent = { type: string; state_key: string; sender: string; content: Record<string, unknown> }

describe.skipIf(!UP)('the name registry against the dev-stack', () => {
  let oidc: string
  let compat: string
  let roomPath: string
  // Another member: no rights in alice's rooms.
  let other: { compat: string; oidc: string; id: string }

  const org = (method: string, path: string, body?: unknown, token = oidc): Promise<Response> =>
    fetch(`${ESCROW_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const entry = async (name: string): Promise<StateEvent | undefined> => {
    const state = await hs<StateEvent[]>(compat, 'GET', `${roomPath}/state`)
    return state.body.find((e) => e.type === 'io.tayet.name' && e.state_key === keys.nameKey(name))
  }
  const createRoom = async (name: string, preset = 'private_chat'): Promise<string> => {
    const created = await hs<{ room_id: string }>(compat, 'POST', '/createRoom', { name, preset })
    expect(created.status).toBe(200)
    return created.body.room_id
  }
  const reserve = async (name: string, room?: string, token = oidc): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await org('POST', PATH, room === undefined ? { name } : { name, room }, token)
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const firm = (room: string) => ({ class: 'unique', kind: 'channel', holder: keys.holderKey(room) })

  const seeded = `Semeado ${tag}`
  let seededRoom: string

  beforeAll(async () => {
    oidc = (await mintOidcSession('alice', 'alicepass123')).accessToken
    compat = compatToken('alice')
    await joinOrgRoom(compat)
    roomPath = `/rooms/${encodeURIComponent(await orgRoom())}`
    const otherName = `nm${tag}`
    registerUser(otherName, 'orgnames123')
    const otherCompat = compatToken(otherName)
    await admitMember(otherName, otherCompat)
    other = { compat: otherCompat, oidc: (await mintOidcSession(otherName, 'orgnames123')).accessToken, id: `@${otherName}:tayet.local` }
    // A channel the registry never saw: created straight on the server, then the org service restarts.
    seededRoom = await createRoom(seeded)
    execFileSync('docker', ['restart', ORG_CONTAINER], { stdio: 'ignore' })
    await until(async () => {
      const res = await fetch(`${ESCROW_URL}${PATH}`, { method: 'POST', headers: { Authorization: `Bearer ${oidc}` } }).catch(() => undefined)
      return res !== undefined && res.status !== 503 && res.status !== 502 ? true : undefined
    }, 120_000, 'the names index')
    await until(async () => {
      const res = await org('PUT', '/v1/org/names/nickname', { name: '' }, oidc)
      return res.status === 204 ? entry(seeded) : undefined
    }, SEED_CAP_MS, 'the completed seed and seeded entry')
  }, SEED_CAP_MS + 180_000)

  it('the seed writes the channel as system, by its keyed name, and the type is pinned at 100', async () => {
    expect(await entry(seeded)).toMatchObject({ sender: '@system:tayet.local', content: firm(seededRoom) })
    const state = await hs<StateEvent[]>(compat, 'GET', `${roomPath}/state`)
    expect(state.body.find((e) => e.type === 'm.room.power_levels' && e.state_key === '')?.content.events)
      .toMatchObject({ 'io.tayet.name': 100 })
    // Nothing in clear: neither the name nor the room id.
    expect(JSON.stringify(state.body.filter((e) => e.type === 'io.tayet.name'))).not.toContain(tag)
  })

  it('a variant with hyphens and upper case is in use', async () => {
    expect(await reserve(`SEMEADO-${tag}`)).toEqual({ status: 409, body: { reason: 'name_in_use' } })
  })

  it('reserve, create the room, confirm: the firm entry is written; a rename releases the old one', async () => {
    const name = `Canal ${tag}`
    const reserved = await reserve(name)
    expect(reserved.status).toBe(201)
    const room = await createRoom(name)
    expect((await org('POST', `${PATH}/${String(reserved.body.ficha)}/confirm`, { room })).status).toBe(204)
    expect((await entry(name))?.content).toEqual(firm(room))

    const renamed = `Canal novo ${tag}`
    const again = await reserve(renamed, room)
    expect(again.status).toBe(201)
    expect((await hs(compat, 'PUT', `/rooms/${encodeURIComponent(room)}/state/m.room.name/`, { name: renamed })).status).toBe(200)
    expect((await org('POST', `${PATH}/${String(again.body.ficha)}/confirm`, { room })).status).toBe(204)
    expect((await entry(renamed))?.content).toEqual(firm(room))
    expect((await entry(name))?.content).toEqual({})
    const free = await reserve(name)
    expect(free.status).toBe(201)
    expect((await org('DELETE', `${PATH}/${String(free.body.ficha)}`)).status).toBe(204)
  })

  it("another member cannot confirm against alice's private room: 403, and alice's entry is intact", async () => {
    const name = `Privado ${tag}`
    const reserved = await reserve(name)
    const room = await createRoom(name)
    expect((await org('POST', `${PATH}/${String(reserved.body.ficha)}/confirm`, { room })).status).toBe(204)
    // The other member cannot even read the room's state.
    expect((await hs(other.compat, 'GET', `/rooms/${encodeURIComponent(room)}/state/m.room.name/`)).status).toBe(403)
    const theirs = await reserve(`Livre ${tag}`, undefined, other.oidc)
    expect(theirs.status).toBe(201)
    const res = await org('POST', `${PATH}/${String(theirs.body.ficha)}/confirm`, { room }, other.oidc)
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 403, body: { reason: 'forbidden' } })
    expect((await entry(name))?.content).toEqual(firm(room))
    expect(await entry(`Livre ${tag}`)).toBeUndefined()
    expect((await org('DELETE', `${PATH}/${String(theirs.body.ficha)}`, undefined, other.oidc)).status).toBe(204)
  }, 60_000)

  it('in a public channel the other member reads the state but stops at the level check: 403', async () => {
    // Created straight on the server after the seed: its name is not in the registry.
    const name = `Publico ${tag}`
    const room = await createRoom(name, 'public_chat')
    expect((await hs(other.compat, 'POST', `/join/${encodeURIComponent(room)}`, {})).status).toBe(200)
    expect((await hs(other.compat, 'GET', `/rooms/${encodeURIComponent(room)}/state/m.room.name/`)).status).toBe(200)
    const theirs = await reserve(name, undefined, other.oidc)
    expect(theirs.status).toBe(201)
    const res = await org('POST', `${PATH}/${String(theirs.body.ficha)}/confirm`, { room }, other.oidc)
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 403, body: { reason: 'forbidden' } })
    expect(await entry(name)).toBeUndefined()
    expect((await org('DELETE', `${PATH}/${String(theirs.body.ficha)}`, undefined, other.oidc)).status).toBe(204)
    // The room's creator, at 100, confirms the same name.
    const mine = await reserve(name)
    expect((await org('POST', `${PATH}/${String(mine.body.ficha)}/confirm`, { room })).status).toBe(204)
    expect((await entry(name))?.content).toEqual(firm(room))
  }, 60_000)
  const createAgent = (name: string) => org('POST', '/v1/agents', { name, operator: other.id })
  const invite = (name: string, stem: string) => org('POST', '/v1/people', {
    name, kind: 'member', email: `${stem}-${tag}@example.test`,
  })
  const result = async (response: Response) => ({ status: response.status, body: await response.json() })

  it('refuses to create an agent with the name of a channel', async () => {
    expect(await result(await createAgent(seeded))).toEqual({ status: 409, body: { reason: 'name_taken' } })
  }, 60_000)

  it('refuses to save a group whose handle is an agent name', async () => {
    const handle = `agent-${tag}`
    expect((await createAgent(handle)).status).toBe(201)
    const group = await org('POST', '/v1/org/groups', { name: 'Group', handle, description: null, members: [other.id] })
    expect(await result(group)).toEqual({ status: 409, body: { reason: 'handle_taken' } })
  }, 120_000)

  it('refuses to invite a person with the name of a channel', async () => {
    expect(await result(await invite(seeded, 'taken'))).toEqual({ status: 409, body: { reason: 'name_in_use' } })
  }, 60_000)

  it('renaming an agent frees the old name for another agent', async () => {
    const name = `Agente antigo ${tag}`
    const created = await createAgent(name)
    expect(created.status).toBe(201)
    const { userId } = await created.json() as { userId: string }
    expect((await org('PATCH', `/v1/agents/${encodeURIComponent(userId)}`, { name: `Agente novo ${tag}` })).status).toBe(200)
    expect((await entry(name))?.content).toEqual({})
    expect((await createAgent(name)).status).toBe(201)
  }, 120_000)

  it('setting a new nickname takes it, and a later nickname frees it', async () => {
    const nickname = async (name: string) => {
      const change = () => org('PUT', '/v1/org/names/nickname', { name }, other.oidc)
      let res = await change()
      if (res.status === 429) {
        const delay = Number(res.headers.get('Retry-After'))
        expect(Number.isInteger(delay) && delay > 0).toBe(true)
        await setTimeout(delay * 1000)
        res = await change()
      }
      expect(res.status).toBe(204)
    }
    const name = `Apelido ${tag}`
    await nickname(name)
    expect(await result(await createAgent(name))).toEqual({ status: 409, body: { reason: 'name_taken' } })
    await nickname(`Outro apelido ${tag}`)
    expect((await entry(name))?.content).toEqual({})
    expect((await createAgent(name)).status).toBe(201)
  }, 180_000)

  it('removing an invited person frees their name', async () => {
    const name = `Pessoa ${tag}`
    const invited = await invite(name, 'remove')
    expect(invited.status).toBe(201)
    const { userId } = await invited.json() as { userId: string }
    expect(await result(await createAgent(name))).toEqual({ status: 409, body: { reason: 'name_taken' } })
    expect((await org('DELETE', `/v1/people/${encodeURIComponent(userId)}`)).status).toBe(200)
    expect((await entry(name))?.content).toEqual({})
    expect((await createAgent(name)).status).toBe(201)
  }, 120_000)

})
