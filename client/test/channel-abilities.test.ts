import { describe, expect, it, vi } from 'vitest'
import { EventType, MatrixError, MatrixEvent, Room, RoomStateEvent } from 'matrix-js-sdk'
import { brandChannelId } from '@tayet/shared/internal'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import type { AclTelemetry, ChannelAbilities, DomainEvent } from '../src/acl'

// ADR-115 (Proposto): getChannelAbilities, one yes or no per verb of the management screen, read off the
// room state the SDK holds. The rooms are the SDK's own Room and RoomState, fed the state the server
// writes at creation (Synapse's presets: name, topic and the archive flag at 50 through state_default,
// power levels at 100, kick at 50, invite at 0 in a private channel and 50 in a public one), so the
// answers come from the SDK's real checks and not from a fake of them.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const DOMAIN = 'tayet.local'
const ME = `@u-operadorxyz2:${DOMAIN}`
const CREATOR = `@u-criadoraxyz2:${DOMAIN}`

const NONE: ChannelAbilities = {
  rename: false,
  editTopic: false,
  addPeople: false,
  removePeople: false,
  setRoles: false,
  setPosting: false,
  archive: false,
}

let seq = 0
const state = (roomId: string, type: string, content: Record<string, unknown>, stateKey = '', sender = CREATOR) =>
  new MatrixEvent({
    type,
    state_key: stateKey,
    content,
    sender,
    room_id: roomId,
    event_id: `$e${++seq}`,
    origin_server_ts: seq,
  })

interface RoomSpec {
  roomId: string
  kind: 'public' | 'private'
  myLevel: number
  myMembership?: 'join' | 'invite' | 'leave'
  marker?: 'group' | 'channel'
  encrypted?: boolean
  power?: Record<string, unknown>
  archived?: boolean
}

function makeRoom(client: unknown, spec: RoomSpec): Room {
  const room = new Room(spec.roomId, client as never, ME)
  const users: Record<string, number> = { [CREATOR]: 100 }
  if (spec.myLevel > 0) users[ME] = spec.myLevel
  const events = [
    state(spec.roomId, EventType.RoomCreate, { creator: CREATOR, room_version: '10' }),
    state(spec.roomId, EventType.RoomMember, { membership: 'join' }, CREATOR, CREATOR),
    state(spec.roomId, EventType.RoomMember, { membership: spec.myMembership ?? 'join' }, ME, ME),
    state(spec.roomId, EventType.RoomJoinRules, { join_rule: spec.kind === 'public' ? 'public' : 'invite' }),
    state(spec.roomId, EventType.RoomPowerLevels, {
      users,
      users_default: 0,
      events: {
        'm.room.name': 50,
        'm.room.power_levels': 100,
        'm.room.history_visibility': 100,
        'm.room.canonical_alias': 50,
        'm.room.avatar': 50,
        'm.room.tombstone': 100,
        'm.room.server_acl': 100,
        'm.room.encryption': 100,
      },
      events_default: 0,
      state_default: 50,
      ban: 50,
      kick: 50,
      redact: 50,
      invite: spec.kind === 'public' ? 50 : 0,
      ...spec.power,
    }),
  ]
  if (spec.marker) events.push(state(spec.roomId, 'io.tayet.conversation', { kind: spec.marker }))
  if (spec.encrypted) events.push(state(spec.roomId, EventType.RoomEncryption, { algorithm: 'm.megolm.v1.aes-sha2' }))
  if (spec.archived) events.push(state(spec.roomId, 'io.tayet.archived', { active: true }))
  room.currentState.setStateEvents(events)
  room.updateMyMembership(spec.myMembership ?? 'join')
  return room
}

function harness(specs: RoomSpec[], direct: Record<string, string[]> = {}) {
  const rooms: Room[] = []
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const emit = (type: string, args: unknown[]) => [...(listeners.get(type) ?? [])].forEach((handler) => handler(...args))
  // The server's answer, and the echo the sync brings back into the room's state (on by default; a test turns it off
  // to hold the echo, or releases a held one with `deliver`).
  const control = { echo: true, held: [] as MatrixEvent[] }
  const deliver = (event: MatrixEvent) => rooms.find((r) => r.roomId === event.getRoomId())!.currentState.setStateEvents([event])
  const sendStateEvent = vi.fn<(
    roomId: string, type: EventType, content: Record<string, unknown>, key: string, opts: { abortSignal: AbortSignal },
  ) => Promise<{ event_id: string }>>(async (roomId, type, content, key) => {
    const event = state(roomId, type, content, key, ME)
    if (control.echo) deliver(event)
    else control.held.push(event)
    return { event_id: event.getId()! }
  })
  const client = {
    on: (type: string, handler: (...args: unknown[]) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(handler)
    },
    off: (type: string, handler: (...args: unknown[]) => void) => listeners.get(type)?.delete(handler),
    stopClient: () => {},
    getCrypto: () => undefined,
    sendStateEvent,
    getUserId: () => ME,
    getRooms: () => rooms,
    getRoom: (id: string) => rooms.find((r) => r.roomId === id) ?? null,
    getAccountData: (type: string) =>
      type === EventType.Direct ? new MatrixEvent({ type, content: direct }) : undefined,
    getDomain: () => DOMAIN,
    isGuest: () => false,
    supportsThreads: () => false,
    getEventMapper: () => (raw: Record<string, unknown>) => new MatrixEvent(raw),
  }
  for (const spec of specs) rooms.push(makeRoom(client, spec))
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = client
  const internal = gateway as unknown as { wireEvents: (c: unknown) => void; powerLevelRooms: Set<string> }
  internal.wireEvents(client)
  for (const room of rooms) {
    room.currentState.on(RoomStateEvent.Events, (...args) => emit(RoomStateEvent.Events, args))
    room.currentState.on(RoomStateEvent.Update, (...args) => emit(RoomStateEvent.Update, args))
  }
  return { gateway, rooms, sendStateEvent, control, deliver, internal, abilities: (roomId: string) => gateway.getChannelAbilities(brandChannelId(roomId)) }
}

describe('ADR-115 dec. 1 — getChannelAbilities', () => {
  it('the creator (level 100) may do all seven', () => {
    const { abilities } = harness([{ roomId: `!c:${DOMAIN}`, kind: 'private', myLevel: 100 }])
    expect(abilities(`!c:${DOMAIN}`)).toEqual({
      rename: true,
      editTopic: true,
      addPeople: true,
      removePeople: true,
      setRoles: true,
      setPosting: true,
      archive: true,
    })
  })

  it('a promoted admin (level 50) does everything but change roles (ADR-026 addendum)', () => {
    const { abilities } = harness([{ roomId: `!c:${DOMAIN}`, kind: 'public', myLevel: 50 }])
    expect(abilities(`!c:${DOMAIN}`)).toEqual({
      rename: true,
      editTopic: true,
      addPeople: true,
      removePeople: true,
      setRoles: false,
  setPosting: false,
      archive: true,
    })
  })

  it('an ordinary member of a public channel may do nothing', () => {
    const { abilities } = harness([{ roomId: `!c:${DOMAIN}`, kind: 'public', myLevel: 0 }])
    expect(abilities(`!c:${DOMAIN}`)).toEqual(NONE)
  })

  it('an ordinary member of a private channel may add people, and only that', () => {
    const { abilities } = harness([{ roomId: `!c:${DOMAIN}`, kind: 'private', myLevel: 0 }])
    expect(abilities(`!c:${DOMAIN}`)).toEqual({ ...NONE, addPeople: true })
  })

  it('a guest who created the channel manages it: the answer is the level, not the kind (ADR-083 dec. 4 is the label)', () => {
    // A guest is read off #all; without #all in the store the session reads as a guest (ADR-083 dec. 3).
    const { gateway, abilities } = harness([{ roomId: `!c:${DOMAIN}`, kind: 'private', myLevel: 100 }])
    expect((gateway as unknown as { kindOf: (mxid: string) => string }).kindOf(ME)).toBe('guest')
    expect(abilities(`!c:${DOMAIN}`)).toEqual({
      rename: true,
      editTopic: true,
      addPeople: true,
      removePeople: true,
      setRoles: true,
      setPosting: true,
      archive: true,
    })
  })

  it('a group conversation answers nothing, even to its creator (ADR-094 dec. 13)', () => {
    const { abilities } = harness([{ roomId: `!g:${DOMAIN}`, kind: 'private', myLevel: 100, marker: 'group' }])
    expect(abilities(`!g:${DOMAIN}`)).toEqual(NONE)
  })

  it('a group turned into a channel answers again', () => {
    const { abilities } = harness([{ roomId: `!g:${DOMAIN}`, kind: 'private', myLevel: 100, marker: 'channel' }])
    expect(abilities(`!g:${DOMAIN}`).setRoles).toBe(true)
  })

  it('a direct conversation answers nothing', () => {
    const { abilities } = harness([{ roomId: `!d:${DOMAIN}`, kind: 'private', myLevel: 100 }], { [CREATOR]: [`!d:${DOMAIN}`] })
    expect(abilities(`!d:${DOMAIN}`)).toEqual(NONE)
  })

  it('a channel the session is not in answers nothing: unknown, invited or left', () => {
    const { abilities } = harness([
      { roomId: `!i:${DOMAIN}`, kind: 'private', myLevel: 100, myMembership: 'invite' },
      { roomId: `!l:${DOMAIN}`, kind: 'private', myLevel: 100, myMembership: 'leave' },
    ])
    expect(abilities(`!unknown:${DOMAIN}`)).toEqual(NONE)
    expect(abilities(`!i:${DOMAIN}`)).toEqual(NONE)
    expect(abilities(`!l:${DOMAIN}`)).toEqual(NONE)
  })

  it('answers nothing before connect, without throwing', () => {
    const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
    expect(gateway.getChannelAbilities(brandChannelId(`!c:${DOMAIN}`))).toEqual(NONE)
  })
})

const POSTING_ROOM = `!posting:${DOMAIN}`
const POSTING_ID = brandChannelId(POSTING_ROOM)

function postingRoom(spec: Partial<RoomSpec> = {}, direct: Record<string, string[]> = {}) {
  const harnessed = harness([{ roomId: POSTING_ROOM, kind: 'public', myLevel: 0, ...spec }], direct)
  const { gateway, rooms } = harnessed
  const roomState = rooms[0]!.currentState
  const levelEvent = (power: Record<string, unknown>) => state(POSTING_ROOM, EventType.RoomPowerLevels, power)
  const updatePower = (power: Record<string, unknown>) => roomState.setStateEvents([levelEvent(power)])
  const read = () => gateway.getChannel(POSTING_ID)
  const content = () => roomState.getStateEvents(EventType.RoomPowerLevels, '')!.getContent()
  return { ...harnessed, roomState, levelEvent, updatePower, read, content }
}

describe('channel posting reads', () => {
  it('omits both fields in a new channel', async () => {
    const channel = await postingRoom().read()
    expect(channel).not.toHaveProperty('postingRestricted')
    expect(channel).not.toHaveProperty('cannotPost')
  })

  it.each([0, 50, 100])('reads a channel threshold of 50 with a session level of %s', async (myLevel) => {
    const h = postingRoom({ myLevel, power: { events_default: 50 } })
    const channel = await h.read()
    expect(channel.postingRestricted).toBe(true)
    if (myLevel === 0) expect(channel.cannotPost).toBe(true)
    else expect(channel).not.toHaveProperty('cannotPost')
    expect(h.abilities(POSTING_ROOM).setPosting).toBe(h.abilities(POSTING_ROOM).setRoles)
  })

  it.each([false, true])('reads only the applicable message type (encrypted = %s)', async (encrypted) => {
    const events = { [EventType.RoomMessage]: 70, [EventType.RoomMessageEncrypted]: 12 }
    const channel = await postingRoom({ encrypted, power: { events, users_default: 12 } }).read()
    if (encrypted) {
      expect(channel).not.toHaveProperty('postingRestricted')
      expect(channel).not.toHaveProperty('cannotPost')
    } else {
      expect(channel).toMatchObject({ postingRestricted: true, cannotPost: true })
    }
  })

  it('reads an encrypted event override that restricts posting', async () => {
    const events = { [EventType.RoomMessage]: 0, [EventType.RoomMessageEncrypted]: 50 }
    const h = postingRoom({ encrypted: true, power: { events } })
    expect(await h.read()).toMatchObject({ postingRestricted: true, cannotPost: true })
  })

  it.each([50, 80])('keeps posting read-only for a creator when the default level is %s', (users_default) => {
    const h = postingRoom({ myLevel: 100, power: { users_default } })
    expect(h.abilities(POSTING_ROOM)).toMatchObject({ setRoles: true, setPosting: false })
  })

  it.each([
    [{}, true],
    [{ marker: 'group' }, false],
    [{ myMembership: 'invite' }, false],
  ] as const)('omits posting fields in ineligible rooms (%j, direct = %s)', async (spec, direct) => {
    const h = postingRoom({ ...spec, power: { events_default: 50 } }, direct ? { [CREATOR]: [POSTING_ROOM] } : {})
    const channel = await h.read()
    expect(channel).not.toHaveProperty('postingRestricted')
    expect(channel).not.toHaveProperty('cannotPost')
    await expect(h.gateway.setChannelPosting(POSTING_ID, 'admins')).rejects.toThrow()
    expect(h.sendStateEvent).not.toHaveBeenCalled()
  })
})

describe('setting channel posting', () => {
  it.each(['admins', 'everyone'] as const)('writes %s without altering synced content', async (posting) => {
    const admins = posting === 'admins'
    const h = postingRoom({
      myLevel: 100,
      power: {
        events_default: admins ? 0 : 50,
        events: {
          [EventType.RoomMessage]: admins ? 0 : 60,
          [EventType.RoomMessageEncrypted]: 25,
          [EventType.Reaction]: 20,
          [EventType.RoomRedaction]: 10,
          [EventType.RoomPowerLevels]: 100,
        },
      },
    })
    const synced = h.roomState.getStateEvents(EventType.RoomPowerLevels, '')!
    const before = structuredClone(h.content())
    await h.gateway.setChannelPosting(POSTING_ID, posting)
    expect(h.sendStateEvent).toHaveBeenCalledExactlyOnceWith(POSTING_ROOM, EventType.RoomPowerLevels, {
      ...before,
      events_default: admins ? 50 : 0,
      events: {
        [EventType.Reaction]: admins ? 0 : 20,
        [EventType.RoomRedaction]: admins ? 0 : 10,
        [EventType.RoomPowerLevels]: 100,
      },
    }, '', { abortSignal: expect.any(AbortSignal) })
    expect(synced.getContent()).toEqual(before)
  })

  it.each(['admins', 'everyone'] as const)('does not write when %s is already live', async (posting) => {
    const h = postingRoom({ power: { events_default: posting === 'admins' ? 50 : 0 } })
    await h.gateway.setChannelPosting(POSTING_ID, posting)
    expect(h.sendStateEvent).not.toHaveBeenCalled()
  })

  it('propagates a server refusal', async () => {
    const h = postingRoom()
    const refusal = new Error('refused')
    h.sendStateEvent.mockRejectedValueOnce(refusal)
    await expect(h.gateway.setChannelPosting(POSTING_ID, 'admins')).rejects.toBe(refusal)
  })

  it('aborts and rejects at the deadline even if the request never settles', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom()
      h.sendStateEvent.mockImplementationOnce(() => new Promise(() => {}))
      const result = expect(h.gateway.setChannelPosting(POSTING_ID, 'admins')).rejects.toThrow('deadline')
      await vi.advanceTimersByTimeAsync(14_999)
      const signal = h.sendStateEvent.mock.calls[0]?.[4].abortSignal
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await result
      expect(signal?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('posting updates from synced state', () => {
  it('waits for the member levels and publishes once per setting, promotion and demotion', async () => {
    const h = postingRoom()
    const changed: DomainEvent[] = []
    h.gateway.subscribe((event) => changed.push(event))
    h.roomState.on(RoomStateEvent.Events, () => expect(changed).toEqual([]))
    const check = (power: Record<string, unknown>, blocked: boolean) => {
      h.updatePower({ ...h.content(), ...power })
      expect(changed.map((event) => event.t)).toEqual(['channel.changed'])
      const event = changed.pop()
      if (event?.t !== 'channel.changed') throw new Error('channel change missing')
      expect(event.channel.postingRestricted).toBe(true)
      if (blocked) expect(event.channel.cannotPost).toBe(true)
      else expect(event.channel).not.toHaveProperty('cannotPost')
      expect(h.internal.powerLevelRooms.size).toBe(0)
    }
    check({ events_default: 50 }, true)
    check({ users: { [CREATOR]: 100, [ME]: 50 } }, false)
    check({ users: { [CREATOR]: 100 } }, true)

    h.roomState.emit(RoomStateEvent.Events, h.levelEvent({}), h.roomState, null)
    expect(changed).toEqual([])
    expect(h.internal.powerLevelRooms.size).toBe(1)
    await h.gateway.disconnect()
    expect(h.internal.powerLevelRooms.size).toBe(0)
  })

  it('keeps an archived channel out of the stream', () => {
    const h = postingRoom({ archived: true })
    const onEvent = vi.fn()
    h.gateway.subscribe(onEvent)
    h.updatePower({ ...h.content(), events_default: 50 })
    expect(onEvent).not.toHaveBeenCalled()
    expect(h.internal.powerLevelRooms.size).toBe(0)
  })
})

// PLANO-CAPACIDADE §8.5 (BG3): one writer of a room's power levels. setRole and setChannelPosting each write the whole
// map; a second write sent before the first one's echo used to start from the local state and erase the first.
describe('the single power levels writer', () => {
  const PEER_A = `@u-pessoaaxyz2:${DOMAIN}`
  const PEER_B = `@u-pessoabxyz2:${DOMAIN}`
  const promote = (h: ReturnType<typeof postingRoom>, user: string) =>
    h.gateway.setRole(POSTING_ID, user as never, 'admin')
  const sent = (h: ReturnType<typeof postingRoom>, n: number) => h.sendStateEvent.mock.calls[n]?.[2]

  it('resolves only once the written event reaches the local state', async () => {
    const h = postingRoom({ myLevel: 100 })
    h.control.echo = false
    let done = false
    const write = promote(h, PEER_A).then(() => (done = true))
    await vi.waitFor(() => expect(h.sendStateEvent).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(done).toBe(false)
    h.deliver(h.control.held.shift()!)
    await write
    expect(h.content().users).toMatchObject({ [PEER_A]: 50 })
  })

  it('two promotions in a row: the second write carries both', async () => {
    const h = postingRoom({ myLevel: 100 })
    h.control.echo = false
    const first = promote(h, PEER_A)
    const second = promote(h, PEER_B)
    await vi.waitFor(() => expect(h.sendStateEvent).toHaveBeenCalledTimes(1))
    // One at a time per room: the second waits for the first one's echo.
    expect(h.sendStateEvent).toHaveBeenCalledTimes(1)
    h.deliver(h.control.held.shift()!)
    await first
    await vi.waitFor(() => expect(h.sendStateEvent).toHaveBeenCalledTimes(2))
    expect(sent(h, 1)?.users).toMatchObject({ [CREATOR]: 100, [ME]: 100, [PEER_A]: 50, [PEER_B]: 50 })
    h.deliver(h.control.held.shift()!)
    await second
    expect(h.content().users).toMatchObject({ [PEER_A]: 50, [PEER_B]: 50 })
  })

  it('a promotion then a posting change: the posting write keeps the promotion', async () => {
    const h = postingRoom({ myLevel: 100 })
    h.control.echo = false
    const role = promote(h, PEER_A)
    const posting = h.gateway.setChannelPosting(POSTING_ID, 'admins')
    await vi.waitFor(() => expect(h.sendStateEvent).toHaveBeenCalledTimes(1))
    h.deliver(h.control.held.shift()!)
    await role
    await vi.waitFor(() => expect(h.sendStateEvent).toHaveBeenCalledTimes(2))
    expect(sent(h, 1)).toMatchObject({ events_default: 50, users: { [PEER_A]: 50 } })
    h.deliver(h.control.held.shift()!)
    await posting
  })

  it('two promotions with no echo: the first misses the deadline, the second still starts from it', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom({ myLevel: 100 })
      h.control.echo = false
      const first = expect(promote(h, PEER_A)).rejects.toThrow('deadline')
      const second = promote(h, PEER_B)
      await vi.advanceTimersByTimeAsync(0)
      expect(h.sendStateEvent).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(15_000)
      await first
      await vi.advanceTimersByTimeAsync(0)
      expect(h.sendStateEvent).toHaveBeenCalledTimes(2)
      expect(sent(h, 1)?.users).toMatchObject({ [PEER_A]: 50, [PEER_B]: 50 })
      h.deliver(h.control.held.pop()!)
      await second
    } finally {
      vi.useRealTimers()
    }
  })

  it('past a missed deadline, a later write still starts from the content written', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom({ myLevel: 100 })
      h.control.echo = false
      const first = expect(promote(h, PEER_A)).rejects.toThrow('deadline')
      await vi.advanceTimersByTimeAsync(15_000)
      await first
      const posting = h.gateway.setChannelPosting(POSTING_ID, 'admins')
      await vi.advanceTimersByTimeAsync(0)
      expect(sent(h, 1)).toMatchObject({ events_default: 50, users: { [PEER_A]: 50 } })
      h.deliver(h.control.held.pop()!)
      await posting
    } finally {
      vi.useRealTimers()
    }
  })

  it('once the written event is in the room, a newer write by someone else is the base', async () => {
    const h = postingRoom({ myLevel: 100 })
    await promote(h, PEER_A)
    h.updatePower({ ...h.content(), users: { ...h.content().users, [PEER_A]: 0 } })
    await promote(h, PEER_B)
    expect(sent(h, 1)?.users).toMatchObject({ [PEER_A]: 0, [PEER_B]: 50 })
  })

  // §8.5 RM2: a 429 waits the time the server gave and tries again, within the same deadline.
  const limited = (retryAfterMs: number) =>
    new MatrixError({ errcode: 'M_LIMIT_EXCEEDED', error: 'Too Many Requests', retry_after_ms: retryAfterMs }, 429)

  it('a 429 with a short wait, then success: resolves with the right content, rebuilt from the newest', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom({ myLevel: 100 })
      h.sendStateEvent.mockRejectedValueOnce(limited(2_000))
      let done = false
      const write = promote(h, PEER_A).then(() => (done = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(h.sendStateEvent).toHaveBeenCalledTimes(1)
      // Someone else's write lands while this one waits: the retry starts from it.
      h.updatePower({ ...h.content(), events_default: 50 })
      await vi.advanceTimersByTimeAsync(1_999)
      expect(h.sendStateEvent).toHaveBeenCalledTimes(1)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await write
      expect(h.sendStateEvent).toHaveBeenCalledTimes(2)
      expect(sent(h, 1)).toMatchObject({ events_default: 50, users: { [PEER_A]: 50 } })
      expect(h.content()).toMatchObject({ events_default: 50, users: { [PEER_A]: 50 } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a 429 whose wait runs past the deadline rejects with it, without waiting', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom({ myLevel: 100 })
      const refusal = limited(15_000)
      h.sendStateEvent.mockRejectedValueOnce(refusal)
      const write = expect(promote(h, PEER_A)).rejects.toBe(refusal)
      await vi.advanceTimersByTimeAsync(0)
      await write
      expect(h.sendStateEvent).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a 429 with no time rejects with it', async () => {
    const h = postingRoom({ myLevel: 100 })
    const refusal = new MatrixError({ errcode: 'M_LIMIT_EXCEEDED', error: 'Too Many Requests' }, 429)
    h.sendStateEvent.mockRejectedValueOnce(refusal)
    await expect(promote(h, PEER_A)).rejects.toBe(refusal)
    expect(h.sendStateEvent).toHaveBeenCalledTimes(1)
  })

  it('the retries share one deadline: a wait that fits alone but not after the first rejects', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom({ myLevel: 100 })
      const second = limited(6_000)
      h.sendStateEvent.mockRejectedValueOnce(limited(9_000)).mockRejectedValueOnce(second)
      const write = expect(promote(h, PEER_A)).rejects.toBe(second)
      await vi.advanceTimersByTimeAsync(9_000)
      await write
      expect(h.sendStateEvent).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the room queue still works after a 429 absorbed and a 429 rejected', async () => {
    vi.useFakeTimers()
    try {
      const h = postingRoom({ myLevel: 100 })
      const refusal = limited(20_000)
      // Calls in order: A limited, A again (accepted), B limited past the deadline, the posting (accepted).
      const accept = h.sendStateEvent.getMockImplementation()!
      h.sendStateEvent.mockRejectedValueOnce(limited(1_000)).mockImplementationOnce(accept).mockRejectedValueOnce(refusal)
      const first = promote(h, PEER_A)
      const second = expect(promote(h, PEER_B)).rejects.toBe(refusal)
      const posting = h.gateway.setChannelPosting(POSTING_ID, 'admins')
      await vi.advanceTimersByTimeAsync(1_000)
      await first
      await second
      await vi.advanceTimersByTimeAsync(0)
      await posting
      expect(h.sendStateEvent).toHaveBeenCalledTimes(4)
      expect(h.content()).toMatchObject({ events_default: 50, users: { [PEER_A]: 50 } })
      expect(h.content().users?.[PEER_B]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
