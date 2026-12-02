import { describe, it, expect } from 'vitest'
import {
  freshPerson,
  provisioningSynced,
  resolveIdentity,
  TokenDeviceRaceError,
  uuidToUlid,
  type Introspection,
  type TokenFx,
} from '../support/mint'

// freshPerson waits for the account's provisioning sync (provision-user → sync-devices in MAS's queue)
// before minting (§8.R21: issue #7's fourth device race, a whoami 401 AFTER the mint's first 200). Fake
// effects — no stack, no docker, no real clock. Molded on token-probe.test.ts / human-identity.test.ts.

const tok = (n: number) => `mct_${String(n).repeat(30).slice(0, 30)}_crc${String(n).padStart(3, '0')}`
// The ULID spec's example and its uuid (the same 128 bits).
const UUID = '01563e3a-b5d3-d676-4c61-efb99302bd5b'
const ULID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

interface Fake {
  fx: TokenFx
  mints: () => number
  queueReads: () => number
  commands: string[]
  warnings: string[]
  clock: () => number
}

// queue: the psql answer per queue read, the last one repeating. whoami: always 200 unless overridden.
function fake(queue: string[], userRow = UUID): Fake {
  let clock = 0
  let mintCount = 0
  let reads = 0
  const commands: string[] = []
  const warnings: string[] = []
  const fx: TokenFx = {
    fetch: () => Promise.resolve(new Response(JSON.stringify({ user_id: '@u:tayet.local', device_id: 'DEV1' }), { status: 200 })),
    introspect: (): Promise<Introspection> => Promise.resolve({ status: 200, active: true }),
    exec: (command) => {
      commands.push(command)
      if (command.includes('issue-compatibility-token')) return `Compatibility token issued: ${tok(++mintCount)}`
      if (command.includes('from users')) return userRow
      if (command.includes('from queue_jobs')) return queue[Math.min(reads++, queue.length - 1)] ?? ''
      return 'User registered'
    },
    now: () => clock,
    sleep: (ms) => {
      clock += ms
      return Promise.resolve()
    },
    warn: (line) => warnings.push(line),
  }
  return { fx, mints: () => mintCount, queueReads: () => reads, commands, warnings, clock: () => clock }
}

const DONE = 'provision-user|completed\nsync-devices|completed'
const failure = (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('resolved') }, (e: unknown) => e as Error)

describe('uuidToUlid / provisioningSynced', () => {
  it('(i) uuid → ULID is the same 128 bits in Crockford base32', () => {
    expect(uuidToUlid(UUID)).toBe(ULID)
    expect(uuidToUlid('00000000-0000-0000-0000-000000000000')).toBe('0'.repeat(26))
    expect(uuidToUlid('ffffffff-ffff-ffff-ffff-ffffffffffff')).toBe(`7${'Z'.repeat(25)}`)
  })

  it('(ii) done only with both jobs completed and nothing pending', () => {
    expect(provisioningSynced(DONE)).toBe(true)
    expect(provisioningSynced('')).toBe(false)
    expect(provisioningSynced('provision-user|completed')).toBe(false)
    expect(provisioningSynced('provision-user|running')).toBe(false)
    expect(provisioningSynced('provision-user|completed\nsync-devices|available')).toBe(false)
    expect(provisioningSynced('provision-user|completed\nsync-devices|running')).toBe(false)
    // A failed attempt with its retry still queued is pending; once the retry completes it is done.
    expect(provisioningSynced('provision-user|completed\nsync-devices|failed\nsync-devices|available')).toBe(false)
    expect(provisioningSynced('provision-user|completed\nsync-devices|failed\nsync-devices|completed')).toBe(true)
  })
})

describe('freshPerson — provisioning sync before the mint (§8.R21)', () => {
  it('(iii) already synced: one queue read, then the mint; the wait line, no race line', async () => {
    const f = fake([DONE])
    await expect(freshPerson('apv', f.fx)).resolves.toBe(tok(1))
    expect(f.queueReads()).toBe(1)
    expect(f.mints()).toBe(1)
    expect(f.warnings).toHaveLength(1)
    expect(f.warnings[0]).toMatch(/^\[fresh-person-sync\] apv\d+: provisioning sync done after 0ms \(1 polls\)$/)
    // The job is matched by THAT account's id, as MAS writes it in the payload.
    expect(f.commands.find((c) => c.includes('from queue_jobs'))).toContain(`payload->>'user_id' = '${ULID}'`)
  })

  it('(iv) the mint waits: no mint before the sync job completes', async () => {
    const f = fake(['', 'provision-user|running', 'provision-user|completed', 'provision-user|completed\nsync-devices|running', DONE])
    let mintedAtRead: number | undefined
    const exec = f.fx.exec
    f.fx.exec = (command) => {
      if (command.includes('issue-compatibility-token')) mintedAtRead = f.queueReads()
      return exec(command)
    }
    await expect(freshPerson('ans', f.fx)).resolves.toBe(tok(1))
    expect(mintedAtRead).toBe(5)
    expect(f.mints()).toBe(1)
    expect(f.warnings[0]).toMatch(/provisioning sync done after 1000ms \(5 polls\)$/)
  })

  it('(v) the user row shows up late: the wait keeps polling for it', async () => {
    const f = fake([DONE], '')
    let rowCalls = 0
    const exec = f.fx.exec
    f.fx.exec = (command) => (command.includes('from users') ? (++rowCalls < 3 ? '' : UUID) : exec(command))
    await expect(freshPerson('apv', f.fx)).resolves.toBe(tok(1))
    expect(rowCalls).toBe(3)
  })

  it('(vi) budget overflow: error with the person, the time and the jobs state; zero mints', async () => {
    const f = fake(['provision-user|completed\nsync-devices|running'])
    const err = await failure(freshPerson('apv', f.fx))
    expect(err.message).toMatch(
      /^fresh person apv\d+: provisioning sync not done after 30250ms \(122 polls; jobs: provision-user\|completed, sync-devices\|running\)$/,
    )
    expect(f.mints()).toBe(0)
  })

  it('(vii) no jobs at all to the end: the state says so', async () => {
    const f = fake([''])
    const err = await failure(freshPerson('apv', f.fx))
    expect(err.message).toMatch(/provisioning sync not done after \d+ms \(\d+ polls; jobs: no jobs\)$/)
  })

  it('(viii) a query that throws keeps polling and lands in the state', async () => {
    const f = fake([DONE])
    f.fx.exec = (command) => {
      if (command.includes('psql')) throw new Error('docker exec failed')
      return 'User registered'
    }
    const err = await failure(freshPerson('apv', f.fx))
    expect(err.message).toMatch(/jobs: query failed: Error: docker exec failed\)$/)
  })
})

describe("resolveIdentity — the window after the mint's first whoami 200 (§8.R21)", () => {
  it("(ix) a race after the mint's 200 carries the window; no token in clear", async () => {
    const f = fake([DONE])
    const token = await freshPerson('apv', f.fx)
    await f.fx.sleep(1_500)
    f.fx.fetch = () => Promise.resolve(new Response(JSON.stringify({ errcode: 'M_UNKNOWN_TOKEN' }), { status: 401 }))
    const err = await failure(resolveIdentity(token, 'third', f.fx))
    expect(err).toBeInstanceOf(TokenDeviceRaceError)
    expect(err.message).toMatch(/^startHuman third: token-activation probe: MAS device race — whoami 401 M_UNKNOWN_TOKEN on attempt 1/)
    expect(err.message).toMatch(/\[1500ms after the mint's first whoami 200\]$/)
    expect(err.message).not.toContain(token)
  })

  it('(x) a token this process did not mint: no window note', async () => {
    const f = fake([DONE])
    f.fx.fetch = () => Promise.resolve(new Response(JSON.stringify({ errcode: 'M_UNKNOWN_TOKEN' }), { status: 401 }))
    const err = await failure(resolveIdentity('mat_not_minted_here_0123456789', 'alice', f.fx))
    expect(err).toBeInstanceOf(TokenDeviceRaceError)
    expect(err.message).not.toContain('after the mint')
  })
})
