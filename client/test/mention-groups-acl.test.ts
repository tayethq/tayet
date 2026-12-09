import { describe, expect, it } from 'vitest'
import { brandUserId } from '@tayet/shared/internal'
import { MentionGroupDraftError, MentionGroupHandleTakenError, OrgAccessDeniedError, PeopleUnavailableError } from '../src/acl'
import type { AclTelemetry, DomainEvent, MentionGroupDraft, MentionGroupId } from '../src/acl'
import { createPeopleClient, type PeopleClient } from '../src/acl/internal/escrow-client'
import { MatrixGateway } from '../src/acl/internal/matrix-client'

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const ME = '@lara:tayet.local'
const ORG = '!all:tayet.local'
const SYSTEM = '@system:tayet.local'
const GROUP = 'io.tayet.group'
const MEMBER = 'io.tayet.member'
const B = brandUserId('@bob:tayet.local')
const AGENT = brandUserId('@a-abcdefgh2345:tayet.local')
const GUEST = brandUserId('@guest:tayet.local')
const INVITED = brandUserId('@pending:tayet.local')
const TOMBSTONE = brandUserId('@removed:tayet.local')
const LEFT = brandUserId('@left:tayet.local')
const ONLY_PEOPLE = [AGENT, GUEST, INVITED, TOMBSTONE, LEFT]
const ID = 'group/1' as MentionGroupId
const DRAFT: MentionGroupDraft = { name: 'Backend', handle: 'backend', description: null, members: [B] }

const stateEvent = (type: string, key: string, content: unknown, sender = SYSTEM) => ({
  getType: () => type,
  getStateKey: () => key,
  getContent: () => content,
  getSender: () => sender,
  getRoomId: () => ORG,
})
const groupEvent = (content: unknown = { ...DRAFT, active: true }, sender = SYSTEM, key: string = ID) =>
  stateEvent(GROUP, key, content, sender)

function harness(opts: { groups?: ReturnType<typeof groupEvent>[]; joined?: boolean; people?: Partial<PeopleClient> } = {}) {
  let joined = opts.joined ?? true
  const groups = opts.groups ?? []
  const records = new Map([
    [B, { kind: 'member' }], [AGENT, { kind: 'member' }], [GUEST, { kind: 'guest' }],
    [INVITED, { kind: 'member' }], [TOMBSTONE, { kind: 'member', removed: true }], [LEFT, { kind: 'member' }],
  ])
  const room = {
    roomId: ORG,
    getMyMembership: () => joined ? 'join' : 'leave',
    getCanonicalAlias: () => '#all:tayet.local',
    getMember: (id: string) => ({
      membership: id === INVITED ? 'invite' : id === LEFT ? 'leave' : 'join',
    }),
    currentState: {
      roomId: ORG,
      getStateEvents: (type: string, key?: string) => {
        if (type === GROUP && key === undefined) return groups
        if (type === MEMBER && key !== undefined) {
          const record = records.get(brandUserId(`@${key}`))
          return record ? stateEvent(MEMBER, key, record) : null
        }
        return key === undefined ? [] : null
      },
    },
  }
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const fakeClient = {
    on: (e: unknown, h: (...args: unknown[]) => void) => handlers.set(String(e), h),
    off: () => {},
    getUserId: () => ME,
    getRooms: () => [room],
    getRoom: (id: string) => id === ORG ? room : null,
    getAccountData: () => undefined,
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = fakeClient
  ;(gateway as unknown as { people: Partial<PeopleClient> | undefined }).people = opts.people
  ;(gateway as unknown as { wireEvents: (c: unknown) => void }).wireEvents(fakeClient)
  const changed: DomainEvent[] = []
  gateway.subscribe((e) => {
    if (e.t === 'mentionGroups.changed') changed.push(e)
  })
  return {
    gateway,
    changed,
    fireState: (event: ReturnType<typeof stateEvent>, roomId = ORG) =>
      handlers.get('RoomState.events')!(event, { roomId }, null),
    fireMember: (roomId: string) =>
      handlers.get('RoomState.members')!(null, room.currentState, { userId: GUEST, roomId, membership: 'leave', powerLevel: 0 }),
    sync: (isJoined: boolean) => {
      joined = isJoined
      handlers.get('sync')!('SYNCING', null)
    },
  }
}

function answering(status: number, body: unknown = {}, raw = false) {
  const seen: Array<{ url: string; method?: string; body: unknown }> = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method, body: JSON.parse(init.body as string) as unknown })
    return new Response(raw ? String(body) : JSON.stringify(body), { status })
  }) as typeof fetch
  return { people: createPeopleClient({ baseUrl: 'http://org.test/', token: 'tok', fetchFn }), seen }
}

describe('mention groups from the sync', () => {
  it('keeps only joined people with live member records and keeps groups with no eligible members', () => {
    const { gateway } = harness({
      groups: [
        groupEvent({ ...DRAFT, members: [B, ...ONLY_PEOPLE], active: true }),
        groupEvent({ ...DRAFT, members: ONLY_PEOPLE, active: false }, SYSTEM, 'inactive'),
      ],
    })
    expect(gateway.listMentionGroups()).toEqual([
      { id: ID, ...DRAFT, active: true },
      { id: 'inactive', ...DRAFT, members: [], active: false },
    ])
  })

  it('ignores foreign senders, empty ids and invalid state', () => {
    expect(harness({ groups: [
      groupEvent(undefined, ME),
      groupEvent(undefined, '@system:other.test'),
      groupEvent(undefined, SYSTEM, ''),
      groupEvent({ ...DRAFT, active: 'true' }),
    ] }).gateway.listMentionGroups()).toEqual([])
    expect(harness({ groups: [groupEvent()], joined: false }).gateway.listMentionGroups()).toEqual([])
  })

  it('emits on both state types, membership in #all, and #all appearing or disappearing', () => {
    const h = harness({ joined: false, groups: [groupEvent()] })
    const changed = { t: 'mentionGroups.changed' }
    h.fireState(groupEvent())
    expect(h.changed).toEqual([])
    h.sync(true)
    expect(h.changed.splice(0)).toEqual([changed])
    h.fireState(groupEvent())
    expect(h.changed.splice(0)).toEqual([changed])
    h.fireState(stateEvent(MEMBER, B.slice(1), { kind: 'member' }))
    expect(h.changed.splice(0)).toEqual([changed])
    h.fireMember(ORG)
    expect(h.changed.splice(0)).toEqual([changed])
    h.fireMember('!other:tayet.local')
    h.fireState(groupEvent(), '!other:tayet.local')
    expect(h.changed).toEqual([])
    h.sync(false)
    expect(h.changed.splice(0)).toEqual([changed])
    h.sync(false)
    expect(h.changed).toEqual([])
  })
})

describe('mention group writes through the ACL', () => {
  it('normalizes the draft and writes all three verbs without changing the list before sync', async () => {
    const { people, seen } = answering(200, { id: ID })
    const { gateway, changed } = harness({ people, groups: [groupEvent()] })
    await gateway.createMentionGroup({ ...DRAFT, name: '  Backend  ', description: ' ', members: [B, B] })
    await gateway.updateMentionGroup(ID, { ...DRAFT, name: ' New name ', description: ' Details ' })
    await gateway.setMentionGroupActive(ID, false)
    expect(seen).toEqual([
      { url: 'http://org.test/v1/org/groups', method: 'POST', body: DRAFT },
      { url: 'http://org.test/v1/org/groups/group%2F1', method: 'PUT', body: { ...DRAFT, name: 'New name', description: 'Details' } },
      { url: 'http://org.test/v1/org/groups/group%2F1/active', method: 'PUT', body: { active: false } },
    ])
    expect(gateway.listMentionGroups()).toEqual([{ id: ID, ...DRAFT, active: true }])
    expect(changed).toEqual([])
  })

  it.each([
    [400, 'name', 'name'],
    [400, 'handle', 'handle'],
    [400, 'description', 'description'],
    [400, 'members', 'members'],
    [409, 'not_member', 'members'],
  ])('maps %i %s to the %s draft field', async (status, reason, field) => {
    const { gateway } = harness(answering(status, { reason }))
    await expect(gateway.createMentionGroup(DRAFT)).rejects.toMatchObject({ constructor: MentionGroupDraftError, field })
  })

  it.each([
    [400, {}],
    [400, { reason: 'handle_taken' }],
    [409, { reason: 'name' }],
    [409, []],
    [400, null],
    [409, null],
    [400, 'not json', true],
    [409, 'not json', true],
    [413, { reason: 'too_large' }],
    [418, {}],
    [404, { error: 'not_found' }],
  ])('maps %i %j to the generic write refusal', async (status, body, raw = false) => {
    const { gateway } = harness(answering(status, body, raw))
    await expect(gateway.updateMentionGroup(ID, DRAFT)).rejects.toMatchObject({
      constructor: Error, message: 'Mention group write rejected',
    })
  })

  it('maps conflict and unavailability to their typed errors', async () => {
    await expect(harness(answering(409, { reason: 'handle_taken' })).gateway.createMentionGroup(DRAFT))
      .rejects.toBeInstanceOf(MentionGroupHandleTakenError)
    await expect(harness(answering(502)).gateway.setMentionGroupActive(ID, false)).rejects.toBeInstanceOf(PeopleUnavailableError)
    await expect(harness().gateway.createMentionGroup(DRAFT)).rejects.toBeInstanceOf(PeopleUnavailableError)
    const fetchFn = () => Promise.reject(new Error('connection refused'))
    const people = createPeopleClient({ baseUrl: 'http://org.test', token: 'tok', fetchFn })
    await expect(harness({ people }).gateway.setMentionGroupActive(ID, false)).rejects.toBeInstanceOf(PeopleUnavailableError)
  })

  it('validates locally in order, and active writes need no local group or membership', async () => {
    const { people, seen } = answering(200)
    const { gateway } = harness({ people })
    const invalid = { ...DRAFT, name: ' ', handle: 'X', description: '😀'.repeat(121), members: [] }
    await expect(gateway.createMentionGroup(invalid)).rejects.toMatchObject({ field: 'name' })
    await expect(gateway.updateMentionGroup(ID, { ...invalid, name: '😀'.repeat(40) })).rejects.toMatchObject({ field: 'handle' })
    await expect(gateway.createMentionGroup({ ...invalid, name: 'OK', handle: 'ok' })).rejects.toMatchObject({ field: 'description' })
    await expect(gateway.createMentionGroup({ ...DRAFT, members: [] })).rejects.toMatchObject({ field: 'members' })
    for (const member of ONLY_PEOPLE) {
      await expect(gateway.updateMentionGroup(ID, { ...DRAFT, members: [B, member] })).rejects.toMatchObject({ field: 'members' })
    }
    await expect(harness({ people, joined: false }).gateway.createMentionGroup(DRAFT)).rejects.toMatchObject({ field: 'members' })
    expect(seen).toEqual([])
    await expect(harness({ people, joined: false }).gateway.setMentionGroupActive(ID, false)).resolves.toBeUndefined()
    expect(seen).toHaveLength(1)
  })

  it('closes the admin surface on forbidden', async () => {
    const { people } = answering(403)
    const { gateway } = harness({ people: { ...people, isAdmin: async () => true } })
    expect(await gateway.isOrgAdmin()).toBe(true)
    await expect(gateway.setMentionGroupActive(ID, false)).rejects.toBeInstanceOf(OrgAccessDeniedError)
    expect(await gateway.isOrgAdmin()).toBe(false)
  })
})
