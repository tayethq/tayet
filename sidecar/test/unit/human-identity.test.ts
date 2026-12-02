import { describe, it, expect } from 'vitest'
import { resolveIdentity, TokenDeviceRaceError, type Introspection, type TokenFx } from '../support/mint'

// startHuman's identity (issue #7: three `Cannot enable encryption on MatrixClient with unknown userId`
// setups of sidecar-approvers, §8.R20) against fake effects — no stack, no real clock. The probe runs
// first, then whoami with its status checked; every error names the person and never holds the token.

// An OIDC session token, as mintOidcSession returns for alice and bob.
const TOKEN = 'mat_0123456789abcdefghijklmnopqrstuvWXYZ_crc123'

type Whoami = { status: number; body: Record<string, unknown> }
const ok: Whoami = { status: 200, body: { user_id: '@alice:tayet.local', device_id: 'DEV1' } }
const unknownToken: Whoami = { status: 401, body: { errcode: 'M_UNKNOWN_TOKEN' } }

// whoami: one answer per call, the last one repeating. introspect: one active flag per call.
function fake(whoami: Whoami[], introspection: boolean[]): { fx: TokenFx; introspections: () => number } {
  let clock = 0
  let calls = 0
  let introCount = 0
  const fx: TokenFx = {
    fetch: () => {
      const w = whoami[Math.min(calls++, whoami.length - 1)]!
      return Promise.resolve(new Response(JSON.stringify(w.body), { status: w.status }))
    },
    introspect: (): Promise<Introspection> => {
      const active = introspection[Math.min(introCount++, introspection.length - 1)] ?? false
      return Promise.resolve({ status: 200, active })
    },
    exec: () => '',
    now: () => clock,
    sleep: (ms) => {
      clock += ms
      return Promise.resolve()
    },
    warn: () => {},
  }
  return { fx, introspections: () => introCount }
}

const failure = (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('resolved') }, (e: unknown) => e as Error)

describe('startHuman identity — probe + checked whoami (§8.R20)', () => {
  it('(i) whoami 200 with the identity: user and device, zero introspection', async () => {
    const f = fake([ok], [])
    await expect(resolveIdentity(TOKEN, 'alice', f.fx)).resolves.toEqual({ userId: '@alice:tayet.local', deviceId: 'DEV1' })
    expect(f.introspections()).toBe(0)
  })

  it('(ii) whoami 401 with MAS active: TokenDeviceRaceError naming the person, no token in clear', async () => {
    const f = fake([unknownToken], [true])
    const err = await failure(resolveIdentity(TOKEN, 'bob', f.fx))
    expect(err).toBeInstanceOf(TokenDeviceRaceError)
    expect(err.message).toMatch(/^startHuman bob: token-activation probe: MAS device race — whoami 401 M_UNKNOWN_TOKEN/)
    expect(err.message).toContain('active=true')
    expect(err.message).not.toContain(TOKEN)
    expect(f.introspections()).toBe(1)
  })

  it('(iii) whoami 401 with MAS inactive to the deadline: error naming the person and the status', async () => {
    const f = fake([unknownToken], [false])
    const err = await failure(resolveIdentity(TOKEN, 'third', f.fx))
    expect(err).not.toBeInstanceOf(TokenDeviceRaceError)
    expect(err.message).toMatch(/^startHuman third: token-activation probe: token not active after \d+ms/)
    expect(err.message).toContain('last=401 M_UNKNOWN_TOKEN')
    expect(err.message).toContain('at budget: MAS introspection HTTP 200 active=false')
    expect(err.message).not.toContain(TOKEN)
  })

  it('(iv) whoami 200 without user_id: error naming the person, never a client with no account', async () => {
    const f = fake([{ status: 200, body: { device_id: 'DEV1' } }], [])
    const err = await failure(resolveIdentity(TOKEN, 'alice', f.fx))
    expect(err.message).toBe('startHuman alice: whoami 200 no user_id/device_id in the body')
    expect(err.message).not.toContain(TOKEN)
  })

  it('(v) probe passes, then whoami 401: status, errcode and the introspection note, no token in clear', async () => {
    const f = fake([ok, unknownToken], [false])
    const err = await failure(resolveIdentity(TOKEN, 'bob', f.fx))
    expect(err.message).toMatch(/^startHuman bob: whoami 401 M_UNKNOWN_TOKEN — MAS introspection HTTP 200 active=false \(token mct_…/)
    expect(err.message).toContain(TOKEN.slice(-6))
    expect(err.message).not.toContain(TOKEN)
  })

  it('(vi) whoami 429 after the probe: status and errcode, no introspection', async () => {
    const f = fake([ok, { status: 429, body: { errcode: 'M_LIMIT_EXCEEDED' } }], [true])
    const err = await failure(resolveIdentity(TOKEN, 'person', f.fx))
    expect(err.message).toBe('startHuman person: whoami 429 M_LIMIT_EXCEEDED')
    expect(f.introspections()).toBe(0)
  })
})
