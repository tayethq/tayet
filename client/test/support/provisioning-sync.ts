// MAS's provisioning sync of a fresh account, for the client's test support (PLANO-CI-INTEGRACAO
// §8.R21 → §8.R25). Own copy of sidecar/test/support/mint.ts (uuidToUlid, provisioningSynced,
// waitProvisioningSync, SYNC_BUDGET_MS, SYNC_POLL_MS): the packages import nothing from each other.
// Same numbers, same queries, same `[fresh-person-sync]` line. One divergence, on purpose: the
// username guard also accepts `-`, because the client's agent localparts are `a-<kind><base32>`
// (still nothing a single-quoted SQL literal could break out of).
//
// register-user enqueues a `provision-user` job; that job, when it runs, enqueues the account's
// `sync-devices` job, which sends Synapse the exact list of the account's active sessions. A mint whose
// upsert_device lands before that sync (outside its lock, PLANO-GATES §8.10) loses its device — even
// after the mint's first whoami 200, so the token dies before the connect (SessionExpiredError; issue
// #421, four dispatches). So a fresh account waits for both jobs of THAT account before its mint: the
// jobs' payload carries the account's MAS id as a ULID, the same 128 bits as users.user_id (a uuid),
// so the match is exact.
import { execSync } from 'node:child_process'
import { registerUser } from './escrow-harness'
import { MAS_CONTAINER } from './stack-env'
import type { TokenFx } from './synapse'

// The stack's Postgres, which holds MAS's database (infra/dev-stack/mas/config.yaml, `database.uri`:
// user synapse, database mas). Same compose project as the MAS container (spike-mas-1 → spike-postgres-1,
// spike-ci-mas-1 → spike-ci-postgres-1), overridable by env — as in the sidecar copy.
const PG_CONTAINER = process.env.TAYET_PG_CONTAINER ?? MAS_CONTAINER.replace(/-mas-1$/, '-postgres-1')

const SYNC_BUDGET_MS = 30_000
const SYNC_POLL_MS = 250

// The effects the wait uses: the slice of synapse.ts's TokenFx (so a mint's fake serves both).
export type SyncFx = Pick<TokenFx, 'exec' | 'now' | 'sleep' | 'warn'>

const liveFx: SyncFx = {
  exec: (command) => execSync(command, { encoding: 'utf8' }),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  warn: (line) => console.warn(line),
}

function psql(sql: string, fx: SyncFx): string {
  return fx.exec(`docker exec ${PG_CONTAINER} psql -U synapse -d mas -tA -F '|' -c "${sql}" 2>&1`).trim()
}

// uuid (users.user_id) → ULID (Crockford base32, 26 chars), as MAS writes it in job payloads.
export function uuidToUlid(uuid: string): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let n = BigInt(`0x${uuid.replace(/-/g, '')}`)
  let out = ''
  for (let i = 0; i < 26; i++) {
    out = alphabet[Number(n & 31n)]! + out
    n >>= 5n
  }
  return out
}

const PENDING = new Set(['available', 'running', 'scheduled'])

// Done: a completed provision-user, at least one completed sync-devices, and no job of either still
// pending. `rows` is `queue|status` per line, as psql -tA prints them.
export function provisioningSynced(rows: string): boolean {
  const jobs = rows.split('\n').filter((l) => l.includes('|')).map((l) => l.split('|') as [string, string])
  const done = (queue: string): boolean => jobs.some(([q, st]) => q === queue && st === 'completed')
  return done('provision-user') && done('sync-devices') && !jobs.some(([, st]) => PENDING.has(st))
}

export async function waitProvisioningSync(name: string, fx: SyncFx = liveFx): Promise<void> {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`fresh person ${name}: unexpected username`)
  const start = fx.now()
  let state = 'not queried'
  let ulid: string | undefined
  let polls = 0
  for (;;) {
    polls++
    try {
      if (ulid === undefined) {
        const uuid = psql(`select user_id from users where username = '${name}'`, fx)
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) ulid = uuidToUlid(uuid)
        else state = `no MAS user row (${uuid || 'empty'})`
      }
      if (ulid !== undefined) {
        const rows = psql(
          `select queue_name, status from queue_jobs where queue_name in ('provision-user', 'sync-devices') ` +
            `and payload->>'user_id' = '${ulid}' order by created_at`,
          fx,
        )
        if (provisioningSynced(rows)) {
          fx.warn(`[fresh-person-sync] ${name}: provisioning sync done after ${fx.now() - start}ms (${polls} polls)`)
          return
        }
        state = rows === '' ? 'no jobs' : rows.split('\n').join(', ')
      }
    } catch (err) {
      state = `query failed: ${String(err)}`
    }
    const elapsed = fx.now() - start
    if (elapsed > SYNC_BUDGET_MS) {
      throw new Error(`fresh person ${name}: provisioning sync not done after ${elapsed}ms (${polls} polls; jobs: ${state})`)
    }
    await fx.sleep(SYNC_POLL_MS)
  }
}

// The one path for an account this run creates and then mints a compatibility token for (Q2 of
// §8.R25): register-user, then the account's provisioning sync, so the caller's mintToken lands after
// sync-devices. Accounts that log in by OIDC (mintOidcSession) keep registerUser as they were.
export async function registerFresh(name: string, fx: SyncFx = liveFx): Promise<void> {
  registerUser(name)
  await waitProvisioningSync(name, fx)
}
