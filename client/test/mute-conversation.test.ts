import { afterEach, describe, expect, it, vi } from 'vitest'
import { MatrixError } from 'matrix-js-sdk'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { createAcl } from '../src/acl'
import { RULE_DEADLINE_MS } from '../src/acl/internal/push-rules'
import type { AclTelemetry, Channel, ChannelId, DomainEvent } from '../src/acl'
import { brandChannelId } from '@tayet/shared/internal'

// Mute a conversation, the gateway side: the two verbs, the `muted` field on every channel the ACL hands out, and
// the re-emission when the push rules change by the sync. No SDK, no network: the client is a fake with rooms, the
// SDK's cached rules, a fake server of room rules behind authedRequest and the listeners the ACL wires.

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@me:server'
const MUTE = [{ set_tweak: 'io.tayet.mute', value: true }]
const PUSH = (value: string) => ['notify', { set_tweak: 'io.tayet.push', value }]

type Spec = { dm?: boolean; group?: boolean; archived?: boolean; joined?: boolean }

function room(roomId: string, spec: Spec) {
  const state: Record<string, unknown> = {}
  const ev = (content: Record<string, unknown>) => ({ getContent: () => content, getType: () => '', getRoomId: () => roomId })
  if (spec.group) state['io.tayet.conversation'] = ev({ kind: 'group' })
  if (spec.archived) state['io.tayet.archived'] = ev({ active: true })
  const members = [ME, '@bob:server', ...(spec.group ? ['@ana:server'] : [])].map((userId) => ({
    userId,
    rawDisplayName: userId.slice(1, userId.indexOf(':')),
    name: userId.slice(1, userId.indexOf(':')),
    membership: 'join',
    powerLevel: 0,
    getMxcAvatarUrl: () => undefined,
  }))
  return {
    roomId,
    name: roomId.slice(1, roomId.indexOf(':')),
    myUserId: ME,
    getMyMembership: () => (spec.joined === false ? 'leave' : 'join'),
    isSpaceRoom: () => false,
    getJoinRule: () => (spec.dm || spec.group ? 'invite' : 'public'),
    getCanonicalAlias: () => null,
    getMembers: () => members,
    getJoinedMembers: () => members,
    getMember: (id: string) => members.find((m) => m.userId === id) ?? null,
    getJoinedMemberCount: () => members.length,
    hasEncryptionStateEvent: () => false,
    getUnreadNotificationCount: () => 0,
    getThreads: () => [],
    getLiveTimeline: () => ({ getEvents: () => [] }),
    currentState: { maySendEvent: () => true, roomId, getStateEvents: (type: string, key: string) => (key === '' ? (state[type] ?? null) : null) },
  }
}

const rule = (id: string, actions: unknown[]) => ({ rule_id: id, default: false, enabled: true, actions })

function harness(rooms: Record<string, Spec>, opts: { cache?: Record<string, unknown[]>; server?: Record<string, unknown[]> } = {}) {
  const roomMap = new Map(Object.entries(rooms).map(([id, spec]) => [id, room(id, spec)]))
  const server = new Map(Object.entries(opts.server ?? opts.cache ?? {}))
  const cache = { global: { room: Object.entries(opts.cache ?? {}).map(([id, a]) => rule(id, a)), override: [] as unknown[] } }
  const listeners = new Map<string, Array<(...a: unknown[]) => void>>()
  let gate: ((method: string) => Promise<void>) | undefined
  let failNext: unknown
  const calls: string[] = []
  let foldRelease: (() => void) | undefined
  const dms = Object.entries(rooms)
    .filter(([, s]) => s.dm)
    .map(([id]) => id)
  const client = {
    getUserId: () => ME,
    getDeviceId: () => 'DEV',
    getDevices: async () => ({ devices: [{ device_id: 'DEV' }] }),
    getRooms: () => [...roomMap.values()],
    getRoom: (id: string) => roomMap.get(id) ?? null,
    getAccountData: (type: string) => (type === 'm.direct' ? { getContent: () => ({ '@bob:server': dms }) } : undefined),
    pushRules: cache,
    getPushRules: async () => {
      await new Promise<void>((r) => (foldRelease = r))
      return cache
    },
    addPushRule: async () => ({}),
    setPushRuleEnabled: async () => ({}),
    http: {
      authedRequest: async (method: string, path: string, _q: unknown, body: unknown, o?: { abortSignal?: AbortSignal }) => {
        const read = method === 'GET' && path === '/pushrules/global/'
        if (!read && !path.startsWith('/pushrules/global/room/')) throw new MatrixError({ errcode: 'M_NOT_FOUND', error: 'x' }, 404)
        const roomId = read ? '' : decodeURIComponent(path.slice('/pushrules/global/room/'.length))
        calls.push(read ? 'GET' : `${method} ${roomId}`)
        if (gate) await gate(method)
        if (o?.abortSignal?.aborted) throw new Error('aborted')
        if (failNext) {
          const e = failNext
          failNext = undefined
          throw e
        }
        if (read) return { room: [...server].map(([id, a]) => rule(id, a)) }
        if (method === 'PUT') server.set(roomId, (body as { actions: unknown[] }).actions)
        if (method === 'DELETE' && !server.delete(roomId)) throw Object.assign(new Error('missing'), { httpStatus: 404 })
        return {}
      },
    },
    on: (ev: string, fn: (...a: unknown[]) => void) => listeners.set(ev, [...(listeners.get(ev) ?? []), fn]),
    off: () => {},
    getCrypto: () => undefined,
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  Object.assign(gateway as unknown as Record<string, unknown>, { client, live: true })
  const events: DomainEvent[] = []
  gateway.subscribe((e) => events.push(e))
  const priv = gateway as unknown as {
    startPushRules(c: unknown): void
    startAccessDetection(c: unknown): Promise<void>
    pushRules: { reset(): void }
    publishedMuted: Set<string>
  }
  // What `connect` does once the client is ready.
  const ready = async () => {
    priv.startPushRules(client)
    await priv.startAccessDetection(client)
  }
  const setCache = (rules: Record<string, unknown[]>) => {
    cache.global.room = Object.entries(rules).map(([id, a]) => rule(id, a))
  }
  // The sync delivers the push rules: the SDK replaces its cache, then emits the account-data event.
  const pushRulesEvent = (rules?: Record<string, unknown[]>) => {
    if (rules) setCache(rules)
    for (const fn of listeners.get('accountData') ?? []) fn({ getType: () => 'm.push_rules', getContent: () => ({}) })
  }
  const changed = () =>
    events.filter((e): e is Extract<DomainEvent, { t: 'channel.changed' }> => e.t === 'channel.changed').map((e) => e.channel)
  return {
    gateway,
    client,
    server,
    events,
    calls,
    changed,
    ready,
    setCache,
    pushRulesEvent,
    priv,
    releaseFold: () => foldRelease?.(),
    setGate: (g: typeof gate) => (gate = g),
    failNext: (e: unknown) => (failNext = e),
  }
}

const id = (raw: string): ChannelId => brandChannelId(raw)
const keysOf = (c: Channel | undefined) => (c ? Object.keys(c) : [])

afterEach(() => vi.useRealTimers())

describe('muteConversation / unmuteConversation', () => {
  it('each verb rejects for a conversation the session is not in, with no request', async () => {
    const h = harness({ '!ch:s': {}, '!left:s': { joined: false } })
    await h.ready()
    await expect(h.gateway.muteConversation(id('!nope:s'))).rejects.toBeInstanceOf(Error)
    await expect(h.gateway.muteConversation(id('!left:s'))).rejects.toBeInstanceOf(Error)
    await expect(h.gateway.unmuteConversation(id('!nope:s'))).rejects.toBeInstanceOf(Error)
    expect(h.calls.filter((c) => !c.startsWith('GET'))).toEqual([])
  })

  it('a resolved verb emits channel.changed with muted: true, or without the field', async () => {
    const h = harness({ '!ch:s': {} })
    await h.ready()
    await h.gateway.muteConversation(id('!ch:s'))
    expect(h.changed().at(-1)).toMatchObject({ id: id('!ch:s'), muted: true })
    expect(h.gateway.getChannel(id('!ch:s')).muted).toBe(true)
    await h.gateway.unmuteConversation(id('!ch:s'))
    expect(keysOf(h.changed().at(-1))).not.toContain('muted')
    expect(h.calls).toEqual(['PUT !ch:s', 'DELETE !ch:s'])
  })

  it('the deadline rejects and leaves the state, also behind a held request; that gesture then sends nothing', async () => {
    vi.useFakeTimers()
    const h = harness({ '!dm:s': { dm: true }, '!ch:s': {} })
    let release!: () => void
    h.setGate(() => new Promise<void>((r) => (release = r)))
    await h.ready() // the sweep reads !dm:s and holds
    const seen = h.gateway.muteConversation(id('!ch:s')).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(RULE_DEADLINE_MS)
    expect(await seen).toBeInstanceOf(Error)
    h.setGate(undefined)
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).not.toContain('PUT !ch:s')
    expect(h.gateway.getChannel(id('!ch:s')).muted).toBeUndefined()
    expect(h.changed().some((c) => c.muted)).toBe(false)
  })

  it('a response after the deadline changes nothing locally', async () => {
    vi.useFakeTimers()
    const h = harness({ '!ch:s': {} })
    await h.ready()
    const answered: Array<() => void> = []
    h.setGate(() => new Promise<void>((r) => answered.push(r)))
    const seen = h.gateway.muteConversation(id('!ch:s')).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(RULE_DEADLINE_MS + 1)
    expect(await seen).toBeInstanceOf(Error)
    answered.forEach((r) => r())
    await vi.advanceTimersByTimeAsync(0)
    expect(h.gateway.getChannel(id('!ch:s')).muted).toBeUndefined()
    expect(h.changed()).toEqual([])
  })

  it('a failure rejects and leaves the state', async () => {
    const h = harness({ '!ch:s': {} })
    await h.ready()
    h.failNext(Object.assign(new Error('boom'), { httpStatus: 500 }))
    await expect(h.gateway.muteConversation(id('!ch:s'))).rejects.toBeInstanceOf(Error)
    expect(h.gateway.getChannel(id('!ch:s')).muted).toBeUndefined()
    expect(h.changed()).toEqual([])
  })

  it('an archived conversation the session is in emits channel.changed with archived, by a gesture', async () => {
    const h = harness({ '!arch:s': { archived: true } })
    await h.ready()
    await h.gateway.muteConversation(id('!arch:s'))
    expect(h.changed().at(-1)).toMatchObject({ id: id('!arch:s'), archived: true, muted: true })
  })

  it('createAcl exposes and forwards both verbs', async () => {
    const mute = vi.spyOn(MatrixGateway.prototype, 'muteConversation').mockResolvedValue()
    const unmute = vi.spyOn(MatrixGateway.prototype, 'unmuteConversation').mockResolvedValue()
    const acl = createAcl({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
    await acl.muteConversation(id('!a:s'))
    await acl.unmuteConversation(id('!b:s'))
    expect(mute).toHaveBeenCalledWith(id('!a:s'))
    expect(unmute).toHaveBeenCalledWith(id('!b:s'))
    mute.mockRestore()
    unmute.mockRestore()
  })
})

describe('the muted field', () => {
  it('is on getChannels, getArchivedChannels, getChannel; absent, not false, when not muted', async () => {
    const h = harness(
      { '!ch:s': {}, '!plain:s': {}, '!dm:s': { dm: true }, '!arch:s': { archived: true } },
      { cache: { '!ch:s': MUTE, '!dm:s': MUTE, '!arch:s': MUTE } },
    )
    await h.ready()
    const active = h.gateway.getChannels()
    expect(active.find((c) => c.id === id('!ch:s'))?.muted).toBe(true)
    expect(active.find((c) => c.id === id('!dm:s'))?.muted).toBe(true)
    expect(keysOf(active.find((c) => c.id === id('!plain:s')))).not.toContain('muted')
    expect(h.gateway.getArchivedChannels()[0]).toMatchObject({ id: id('!arch:s'), muted: true })
    expect(h.gateway.getChannel(id('!ch:s')).muted).toBe(true)
    expect(keysOf(h.gateway.getChannel(id('!plain:s')))).not.toContain('muted')
  })

  it('is on channel.added and channel.changed', async () => {
    const h = harness({ '!ch:s': {} }, { cache: { '!ch:s': MUTE } })
    await h.ready()
    const priv = h.gateway as unknown as { emitChannelChanged(r: unknown): void; toPublishedChannel(r: unknown, c: unknown): Channel; ctx(): unknown }
    priv.emitChannelChanged(h.client.getRoom('!ch:s'))
    expect(h.changed().at(-1)?.muted).toBe(true)
    // channel.added goes through the same translation.
    expect(priv.toPublishedChannel(h.client.getRoom('!ch:s'), priv.ctx()).muted).toBe(true)
  })
})

describe('the push-rules event', () => {
  it('emits channel.changed only for the conversations whose state changed, both ways', async () => {
    const h = harness({ '!a:s': {}, '!b:s': {}, '!c:s': { group: true } }, { cache: { '!a:s': MUTE } })
    await h.ready()
    h.pushRulesEvent({ '!b:s': MUTE, '!c:s': PUSH('group') })
    const got = h.changed().map((c) => [c.id, c.muted ?? null])
    expect(got).toEqual(
      expect.arrayContaining([
        [id('!a:s'), null],
        [id('!b:s'), true],
      ]),
    )
    expect(got).toHaveLength(2)
  })

  it('an event that changes nothing emits nothing', async () => {
    const h = harness({ '!a:s': {} }, { cache: { '!a:s': MUTE } })
    await h.ready()
    h.pushRulesEvent({ '!a:s': MUTE })
    h.pushRulesEvent()
    expect(h.changed()).toEqual([])
  })

  it('a session that starts muted emits on the first unmute by the sync; a later session has its own baseline', async () => {
    const h = harness({ '!a:s': {} }, { cache: { '!a:s': MUTE } })
    await h.ready()
    h.pushRulesEvent({})
    expect(h.changed().map((c) => c.muted ?? null)).toEqual([null])
    // The next session starts muted again (another device muted it in between).
    h.priv.publishedMuted.clear()
    h.setCache({ '!a:s': MUTE })
    await h.ready()
    h.pushRulesEvent({})
    expect(h.changed().map((c) => c.muted ?? null)).toEqual([null, null])
  })

  it('an archived conversation the session is in emits with archived on a change by the sync', async () => {
    const h = harness({ '!arch:s': { archived: true } })
    await h.ready()
    h.pushRulesEvent({ '!arch:s': MUTE })
    expect(h.changed()).toEqual([expect.objectContaining({ id: id('!arch:s'), archived: true, muted: true })])
  })

  it('a room that joins already muted and is then unmuted by the sync emits', async () => {
    const h = harness({ '!a:s': {} })
    await h.ready()
    const late = room('!late:s', {})
    ;(h.client as unknown as { getRooms: () => unknown[] }).getRooms = () => [h.client.getRoom('!a:s'), late]
    ;(h.client as unknown as { getRoom: (x: string) => unknown }).getRoom = (x: string) =>
      x === '!late:s' ? late : x === '!a:s' ? room('!a:s', {}) : null
    h.setCache({ '!late:s': MUTE })
    const priv = h.gateway as unknown as { toPublishedChannel(r: unknown, c: unknown): Channel; ctx(): unknown }
    expect(priv.toPublishedChannel(late, priv.ctx()).muted).toBe(true) // published by its channel.added
    h.pushRulesEvent({})
    expect(h.changed()).toEqual([expect.objectContaining({ id: id('!late:s') })])
    expect(keysOf(h.changed()[0])).not.toContain('muted')
  })

  it('what a gesture wrote stands until the next push-rules event, then the cached rules decide', async () => {
    const h = harness({ '!a:s': {} })
    await h.ready()
    await h.gateway.muteConversation(id('!a:s'))
    expect(h.gateway.getChannel(id('!a:s')).muted).toBe(true)
    // An event already in transit, without the change: the cache is the state again, and the screen hears it.
    h.pushRulesEvent({})
    expect(h.gateway.getChannel(id('!a:s')).muted).toBeUndefined()
    h.pushRulesEvent({ '!a:s': MUTE })
    expect(h.gateway.getChannel(id('!a:s')).muted).toBe(true)
    expect(h.changed().map((c) => c.muted ?? null)).toEqual([true, null, true])
  })

  it('the recomputation also runs when the fold rules read settles (it replaces the cache with no event)', async () => {
    const h = harness({ '!a:s': {} })
    await h.ready()
    h.setCache({ '!a:s': MUTE })
    expect(h.changed()).toEqual([])
    h.releaseFold()
    await vi.waitFor(() => expect(h.changed()).toEqual([expect.objectContaining({ id: id('!a:s'), muted: true })]))
  })

  it('a read before the recomputation leaves the published state, so the recomputation still emits', async () => {
    const h = harness({ '!a:s': {}, '!b:s': {} })
    await h.ready()
    h.setCache({ '!a:s': MUTE })
    expect(h.gateway.getChannel(id('!a:s')).muted).toBe(true)
    expect(h.gateway.getChannels().find((c) => c.id === id('!a:s'))?.muted).toBe(true)
    expect(h.gateway.getArchivedChannels()).toEqual([])
    expect(h.priv.publishedMuted.has('!a:s')).toBe(false)
    expect(h.changed()).toEqual([])
    h.releaseFold()
    await vi.waitFor(() => expect(h.changed()).toEqual([expect.objectContaining({ id: id('!a:s'), muted: true })]))
    expect(h.priv.publishedMuted.has('!a:s')).toBe(true)
  })
})
