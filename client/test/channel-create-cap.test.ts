import { withNames } from './support/names-fake'
import { describe, it, expect } from 'vitest'
import { MatrixGateway } from '../src/acl/internal/matrix-client'
import { CHANNEL_CREATE_MAX_MEMBERS, TooManyMembersError } from '../src/acl'
import type { AclTelemetry, UserId } from '../src/acl'
import { directInviteHttp } from './support/direct-invite'

// PLANO-CAPACIDADE §8.5 (BG2, BG7): a channel is created with at most CHANNEL_CREATE_MAX_MEMBERS people,
// because the batch invite and the custody's invite that follows it both count against the server's
// per-room invite burst. Above it the ACL refuses with a domain error before anything is written. The
// custody's invite stays a call of its own, outside the batch (F1).

const ME = '@me:tayet.local'
const COFRE = '@cofre:tayet.local'
const ROOM = '!room:tayet.local'
const noopTelemetry: AclTelemetry = { untranslated: () => {} }

function harness() {
  const createRoom: Array<{ invite?: string[] }> = []
  const invites: string[] = []
  const fakeClient = {
    getUserId: () => ME,
    getRooms: () => [],
    getRoom: () => ({
      roomId: ROOM,
      getMember: (uid: string) => (uid === COFRE ? { userId: COFRE, membership: 'invite' } : null),
    }),
    createRoom: (o: { invite?: string[] }) => {
      createRoom.push(o)
      return Promise.resolve({ room_id: ROOM })
    },
    http: directInviteHttp((_roomId: string, userId: string) => {
      invites.push(userId)
      return Promise.resolve(undefined)
    }),
    getAccountData: () => undefined,
    setAccountData: () => Promise.resolve(undefined),
  }
  const gateway = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x' })
  ;(gateway as unknown as { client: unknown }).client = fakeClient
  withNames(gateway)
  return { gateway, createRoom, invites }
}

const people = (n: number): UserId[] => Array.from({ length: n }, (_, i) => `@p${i}:tayet.local` as UserId)

describe(`createChannel: at most ${CHANNEL_CREATE_MAX_MEMBERS} members (PLANO-CAPACIDADE §8.5)`, () => {
  it('the limit is 99', () => {
    expect(CHANNEL_CREATE_MAX_MEMBERS).toBe(99)
  })

  it.each(['private', 'public'] as const)('%s channel with 99 members is created, the batch has exactly them', async (kind) => {
    const { gateway, createRoom, invites } = harness()
    await gateway.createChannel({ name: 'obra', kind, members: people(CHANNEL_CREATE_MAX_MEMBERS) })
    expect(createRoom).toHaveLength(1)
    expect(createRoom[0]!.invite).toHaveLength(CHANNEL_CREATE_MAX_MEMBERS)
    // The custody is invited apart (F1), only into the encrypted channel, and never in the batch.
    expect(createRoom[0]!.invite).not.toContain(COFRE)
    expect(invites).toEqual(kind === 'private' ? [COFRE] : [])
  })

  it.each(['private', 'public'] as const)('%s channel with 100 members is refused with TooManyMembersError, nothing written', async (kind) => {
    const { gateway, createRoom, invites } = harness()
    const attempt = gateway.createChannel({ name: 'obra', kind, members: people(CHANNEL_CREATE_MAX_MEMBERS + 1) })
    await expect(attempt).rejects.toBeInstanceOf(TooManyMembersError)
    await expect(attempt).rejects.toMatchObject({ name: 'TooManyMembersError' })
    expect(createRoom).toHaveLength(0)
    expect(invites).toHaveLength(0)
  })
})
