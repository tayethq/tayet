import { describe, it, expect } from 'vitest'
import { provisioningSynced, uuidToUlid, waitProvisioningSync } from './support/provisioning-sync'
import { mintToken, type Introspection, type TokenFx } from './support/synapse'

// A fresh account waits for its provisioning sync (provision-user → sync-devices in MAS's queue) before
// the mint (PLANO-CI-INTEGRACAO §8.R25: SessionExpiredError at the connect after the mint's first whoami
// 200, issue #421). Fake effects — no stack, no docker, no real clock. Molded on the sidecar's
// sidecar/test/unit/fresh-person-sync.test.ts and on token-probe.test.ts.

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
}

// queue: the psql answer per queue read, the last one repeating. whoami: always 200.
function fake(queue: string[], userRow = UUID): Fake {
  let clock = 0
  let mintCount = 0
  let reads = 0
  const commands: string[] = []
  const warnings: string[] = []
  const fx: TokenFx = {
    fetch: () => Promise.resolve(new Response(JSON.stringify({ user_id: '@u:tayet.local' }), { status: 200 })),
    introspect: (): Promise<Introspection> => Promise.resolve({ status: 200, active: true }),
    exec: (command) => {
      commands.push(command)
      if (command.includes('issue-compatibility-token')) return `Compatibility token issued: ${tok(++mintCount)}`
      if (command.includes('from users')) return userRow
      if (command.includes('from queue_jobs')) return queue[Math.min(reads++, queue.length - 1)] ?? ''
      return ''
    },
    now: () => clock,
    sleep: (ms) => {
      clock += ms
      return Promise.resolve()
    },
    warn: (line) => warnings.push(line),
  }
  return { fx, mints: () => mintCount, queueReads: () => reads, commands, warnings }
}

// The order freshUsers / registerFresh + mintToken run in, minus the register exec.
async function syncThenMint(name: string, fx: TokenFx): Promise<string> {
  await waitProvisioningSync(name, fx)
  return mintToken(name, fx)
}

const DONE = 'provision-user|completed\nsync-devices|completed'
const failure = (p: Promise<unknown>): Promise<Error> =>
  p.then(
    () => {
      throw new Error('resolved')
    },
    (e: unknown) => e as Error,
  )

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
    expect(provisioningSynced('provision-user|completed\nsync-devices|scheduled')).toBe(false)
    // A failed attempt with its retry still queued is pending; once the retry completes it is done.
    expect(provisioningSynced('provision-user|completed\nsync-devices|failed\nsync-devices|available')).toBe(false)
    expect(provisioningSynced('provision-user|completed\nsync-devices|failed\nsync-devices|completed')).toBe(true)
  })
})

describe('waitProvisioningSync — the account synced before the mint (§8.R25)', () => {
  it('(iii) already synced: one queue read, then the mint; the wait line, no race line', async () => {
    const f = fake([DONE])
    await expect(syncThenMint('awtv123', f.fx)).resolves.toBe(tok(1))
    expect(f.queueReads()).toBe(1)
    expect(f.mints()).toBe(1)
    expect(f.warnings).toEqual(['[fresh-person-sync] awtv123: provisioning sync done after 0ms (1 polls)'])
    // The job is matched by THAT account's id, as MAS writes it in the payload, in MAS's database.
    const query = f.commands.find((c) => c.includes('from queue_jobs'))
    expect(query).toContain(`payload->>'user_id' = '${ULID}'`)
    expect(query).toMatch(/^docker exec \S+ psql -U synapse -d mas -tA /)
  })

  it('(iv) the mint waits: no mint before the sync job completes', async () => {
    const f = fake(['', 'provision-user|running', 'provision-user|completed', 'provision-user|completed\nsync-devices|running', DONE])
    let mintedAtRead: number | undefined
    const exec = f.fx.exec
    f.fx.exec = (command) => {
      if (command.includes('issue-compatibility-token')) mintedAtRead = f.queueReads()
      return exec(command)
    }
    await expect(syncThenMint('mca42', f.fx)).resolves.toBe(tok(1))
    expect(mintedAtRead).toBe(5)
    expect(f.mints()).toBe(1)
    expect(f.warnings[0]).toBe('[fresh-person-sync] mca42: provisioning sync done after 1000ms (5 polls)')
  })

  it('(v) the user row shows up late: the wait keeps polling for it', async () => {
    const f = fake([DONE], '')
    let rowCalls = 0
    const exec = f.fx.exec
    f.fx.exec = (command) => (command.includes('from users') ? (++rowCalls < 3 ? '' : UUID) : exec(command))
    await expect(syncThenMint('rha7', f.fx)).resolves.toBe(tok(1))
    expect(rowCalls).toBe(3)
  })

  it('(vi) budget overflow: error with the person, the time and the jobs state; zero mints', async () => {
    const f = fake(['provision-user|completed\nsync-devices|running'])
    const err = await failure(syncThenMint('awtp9', f.fx))
    expect(err.message).toBe(
      'fresh person awtp9: provisioning sync not done after 30250ms (122 polls; jobs: provision-user|completed, sync-devices|running)',
    )
    expect(f.mints()).toBe(0)
  })

  it('(vii) no jobs at all to the end: the state says so', async () => {
    const f = fake([''])
    const err = await failure(waitProvisioningSync('awtf1', f.fx))
    expect(err.message).toMatch(/provisioning sync not done after \d+ms \(\d+ polls; jobs: no jobs\)$/)
  })

  it('(viii) no user row to the end: the state says so', async () => {
    const f = fake([DONE], '')
    const err = await failure(waitProvisioningSync('awtg1', f.fx))
    expect(err.message).toMatch(/jobs: no MAS user row \(empty\)\)$/)
  })

  it('(ix) a query that throws keeps polling and lands in the state', async () => {
    const f = fake([DONE])
    f.fx.exec = () => {
      throw new Error('docker exec failed')
    }
    const err = await failure(waitProvisioningSync('awth1', f.fx))
    expect(err.message).toMatch(/jobs: query failed: Error: docker exec failed\)$/)
  })

  it("(x) the agent localparts' `-` passes the guard; a quote or a capital does not, before any query", async () => {
    const f = fake([DONE])
    await expect(waitProvisioningSync('a-waitabc234xy', f.fx)).resolves.toBeUndefined()
    for (const bad of ["x'; drop table users; --", 'Alice', 'a b', '']) {
      const g = fake([DONE])
      expect((await failure(waitProvisioningSync(bad, g.fx))).message).toBe(`fresh person ${bad}: unexpected username`)
      expect(g.commands).toEqual([])
    }
  })
})
