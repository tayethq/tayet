// Compatibility-token mint with the activation probe and the M2 device-race re-mint, for the
// sidecar's integration tests. Own copy of client/test/support/synapse.ts (introspectToken,
// probeTokenActive, issueCompatToken, mintToken, TokenFx): the sidecar imports nothing from client/
// (cross-import gate). The decision is the client's, verbatim — budgets, polls, the strictly-401
// trigger, the single re-mint and the `[m2-device-race]` counter line (PLANO-GATES §8.10). Copied
// because sidecar-card-answerers.test.ts timed out three times on a bare whoami wait for a fresh
// mct_ (issue #7; registered in docs/PLANO-CI-INTEGRACAO.md). Sidecar-only, not in the client copy:
// freshPerson waits for the account's provisioning sync before the mint (§8.R21).
//
// Introspection client: a DECLARED copy of the dev-stack's throwaway introspection client
// (infra/dev-stack/mas/config.yaml, `clients:`, the …ESCR0W one; the client harness holds the same
// pair in client/test/support/escrow-harness.ts), overridable by env like infra/dev-stack/dev-stack.sh.
// The secret is throwaway and valid on the dev-stack only.
//
// NEVER logs token material: only redactToken (`mct_…` + last 6) and the secret scrubbed to <secret>.
import { execSync } from 'node:child_process'
import { HS_URL, MAS_URL } from './stack'

const MAS_CONTAINER = process.env.TAYET_MAS_CONTAINER ?? 'spike-mas-1'
const MAS_CONFIG = process.env.TAYET_MAS_CONFIG ?? '/config/config.yaml'
// The stack's Postgres, which holds MAS's database (infra/dev-stack/mas/config.yaml, `database.uri`:
// user synapse, database mas). Same compose project as the MAS container (spike-mas-1 → spike-postgres-1,
// spike-ci-mas-1 → spike-ci-postgres-1), overridable by env.
const PG_CONTAINER = process.env.TAYET_PG_CONTAINER ?? MAS_CONTAINER.replace(/-mas-1$/, '-postgres-1')
const INTROSPECT_CLIENT_ID = process.env.TAYET_MAS_INTROSPECT_CLIENT_ID ?? '00000000000000000000ESCR0W'
const INTROSPECT_CLIENT_SECRET =
  process.env.TAYET_MAS_INTROSPECT_CLIENT_SECRET ?? 'tayet-dev-stack-throwaway-escrow-introspection'

// Direct MAS introspection — the M2 discriminator (§8.10). The device race in `mas-cli manage
// issue-compatibility-token` (upsert_device BEFORE the compat session commits, outside the
// SyncDevicesJob lock) leaves a token MAS still reports active while Synapse's MAS-delegated auth
// rejects it (device gone → "Token is not active"). Never throws: a failure of the diagnostic itself
// is reported as `diag failed: <reason>`.
export type Introspection = { status: number; active: boolean } | { failed: string }

export async function introspectToken(token: string): Promise<Introspection> {
  try {
    const res = await fetch(`${MAS_URL}/oauth2/introspect`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${INTROSPECT_CLIENT_ID}:${INTROSPECT_CLIENT_SECRET}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token, token_type_hint: 'access_token' }).toString(),
      signal: AbortSignal.timeout(5_000),
    })
    const body = (await res.json().catch(() => ({}))) as { active?: unknown }
    return { status: res.status, active: body.active === true }
  } catch (err) {
    return { failed: scrub(String(err), token) }
  }
}

// Only `mct_` + the last 6 chars of a token ever reach a message or log line.
export function redactToken(token: string): string {
  return `mct_…${token.slice(-6)}`
}

function scrub(text: string, token: string): string {
  return text.split(token).join(redactToken(token)).split(INTROSPECT_CLIENT_SECRET).join('<secret>')
}

export function introspectionNote(token: string, d: Introspection): string {
  const verdict = 'failed' in d ? `diag failed: ${d.failed}` : `MAS introspection HTTP ${d.status} active=${d.active}`
  return scrub(`${verdict} (token ${redactToken(token)})`, token)
}

// The probe's signature: whoami 401 while MAS says active. By MAS/Synapse source the deleted device
// only comes back with another SyncDevicesJob for the account, which nothing in the mint path
// schedules, so waiting cannot help — mintToken re-mints once instead.
export class TokenDeviceRaceError extends Error {
  override name = 'TokenDeviceRaceError'
}

// Effects of the probe/mint decision, injectable so the decision is unit-testable with fakes.
export interface TokenFx {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  introspect: (token: string) => Promise<Introspection>
  exec: (command: string) => string
  now: () => number
  sleep: (ms: number) => Promise<void>
  warn: (line: string) => void
}

const liveFx: TokenFx = {
  fetch: (url, init) => fetch(url, init),
  introspect: introspectToken,
  exec: (command) => execSync(command, { encoding: 'utf8' }),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  warn: (line) => console.warn(line),
}

// When mintToken saw each of its tokens' first whoami 200 (fx clock), for resolveIdentity's window note.
// In memory only, keyed by the token; never logged.
const firstOkAt = new Map<string, number>()

// Activation probe (issue #7 M2): poll whoami until the homeserver accepts the token. On the FIRST
// whoami 401 the token is introspected directly at MAS: active → TokenDeviceRaceError at once
// (§8.10); anything else keeps polling, and the budget overflow carries a second introspection.
// Strictly 401: a 429/5xx while MAS says active is not the device race and must not feed its counter.
export async function probeTokenActive(token: string, fx: TokenFx = liveFx): Promise<void> {
  const budgetMs = 30_000
  const start = fx.now()
  let attempts = 0
  let last: string | undefined
  let first: Introspection | undefined
  for (;;) {
    attempts++
    let unauthorized = false
    try {
      const res = await fx.fetch(`${HS_URL}/_matrix/client/v3/account/whoami`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5_000),
      })
      if (res.status === 200) return
      const body = (await res.json().catch(() => ({}))) as { errcode?: string }
      last = `${res.status}${body.errcode ? ` ${body.errcode}` : ''}`
      unauthorized = res.status === 401
    } catch (err) {
      last = `fetch failed: ${String(err)}`
    }
    if (unauthorized && first === undefined) {
      first = await fx.introspect(token)
      if (!('failed' in first) && first.active) {
        throw new TokenDeviceRaceError(
          `token-activation probe: MAS device race — whoami ${last} on attempt ${attempts} ` +
            `(${fx.now() - start}ms) while ${introspectionNote(token, first)}`,
        )
      }
    }
    const elapsed = fx.now() - start
    if (elapsed > budgetMs) {
      const atBudget = await fx.introspect(token)
      throw new Error(
        `token-activation probe: token not active after ${elapsed}ms ` +
          `(${attempts} attempts, last=${last ?? 'no response'}) ` +
          `[first 401: ${first ? introspectionNote(token, first) : 'not introspected'}; ` +
          `at budget: ${introspectionNote(token, atBudget)}]`,
      )
    }
    await fx.sleep(250)
  }
}

// The identity of a person's token for startHuman (issue #7: three `unknown userId` setups of
// sidecar-approvers, where an unchecked whoami fed createClient an undefined user). The activation probe
// first — its device-race and budget errors keep their own text — then whoami with the status checked.
// Every error names the person's label and never carries the token (redactToken only). Works for any
// token Synapse's MAS-delegated auth knows: compat (`mct_`, freshPerson) and OIDC session (`mat_`,
// mintOidcSession) alike — the introspection client reads both (§8.R20).
export async function resolveIdentity(
  token: string,
  label: string,
  fx: TokenFx = liveFx,
): Promise<{ userId: string; deviceId: string }> {
  const clean = (text: string): string => text.split(token).join(redactToken(token))
  // The window's size, when this process minted the token: how long after the mint's first whoami 200
  // the failure came (§8.R21 — the device race also lands AFTER that 200).
  const okAt = firstOkAt.get(token)
  const windowNote = (): string => (okAt === undefined ? '' : ` [${fx.now() - okAt}ms after the mint's first whoami 200]`)
  try {
    await probeTokenActive(token, fx)
  } catch (err) {
    const message = clean(err instanceof Error ? err.message : String(err)) + windowNote()
    if (err instanceof TokenDeviceRaceError) throw new TokenDeviceRaceError(`startHuman ${label}: ${message}`, { cause: err })
    throw new Error(`startHuman ${label}: ${message}`, { cause: err })
  }
  let res: Response
  try {
    res = await fx.fetch(`${HS_URL}/_matrix/client/v3/account/whoami`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    })
  } catch (err) {
    throw new Error(`startHuman ${label}: whoami fetch failed: ${clean(String(err))}${windowNote()}`, { cause: err })
  }
  const body = (await res.json().catch(() => ({}))) as { user_id?: unknown; device_id?: unknown; errcode?: unknown }
  if (res.status === 200 && typeof body.user_id === 'string' && typeof body.device_id === 'string') {
    return { userId: body.user_id, deviceId: body.device_id }
  }
  const errcode =
    typeof body.errcode === 'string' ? body.errcode : res.status === 200 ? 'no user_id/device_id in the body' : 'no errcode'
  const note = res.status === 401 ? ` — ${introspectionNote(token, await fx.introspect(token))}` : ''
  throw new Error(`startHuman ${label}: whoami ${res.status} ${errcode}${note}${windowNote()}`)
}

// One mas-cli mint. The docker-exec mint itself fails transiently at times (issue #7 M4-token), so
// the exec gets a bounded retry — exec failure ONLY; a clean exec whose output has no mct_ is a real
// error, not a retry.
async function issueCompatToken(username: string, fx: TokenFx): Promise<string> {
  const out = await (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return fx.exec(
          `docker exec ${MAS_CONTAINER} mas-cli manage issue-compatibility-token -c ${MAS_CONFIG} ${username} 2>&1`,
        )
      } catch (err) {
        if (attempt >= 2) {
          const e = err as { stdout?: string | Buffer; stderr?: string | Buffer }
          throw new Error(
            `mint exec failed after ${attempt + 1} attempts for ${username}: ` +
              `stdout=${String(e.stdout ?? '')} stderr=${String(e.stderr ?? '')}`,
            { cause: err },
          )
        }
        await fx.sleep(attempt === 0 ? 500 : 1000)
      }
    }
  })()
  const m = /mct_[A-Za-z0-9_]+/.exec(out)
  if (!m) throw new Error(`could not mint token for ${username}: ${out}`)
  return m[0]
}

// Mint a fresh MAS compatibility token (mct_…) that Synapse already accepts. On the M2 device-race
// signature the token is re-minted ONCE (a mint after the racing SyncDevicesJob keeps its device); the
// `[m2-device-race]` line is the class counter — one per re-mint, never silenced. A repeated signature
// propagates with both occurrences; there is never a third mint.
export async function mintToken(username: string, fx: TokenFx = liveFx): Promise<string> {
  const token = await issueCompatToken(username, fx)
  try {
    await probeTokenActive(token, fx)
    firstOkAt.set(token, fx.now())
    return token
  } catch (err) {
    if (!(err instanceof TokenDeviceRaceError)) throw err
    fx.warn(`[m2-device-race] re-mint for ${username} (token ${redactToken(token)})`)
    const again = await issueCompatToken(username, fx)
    try {
      await probeTokenActive(again, fx)
      firstOkAt.set(again, fx.now())
      return again
    } catch (err2) {
      if (!(err2 instanceof TokenDeviceRaceError)) throw err2
      throw new TokenDeviceRaceError(
        `device-race signature repeated after re-mint for ${username}: (1) ${err.message} (2) ${err2.message}`,
        { cause: err2 },
      )
    }
  }
}

// MAS's provisioning sync of a fresh account (§8.R21). register-user enqueues a `provision-user` job;
// that job, when it runs, enqueues the account's `sync-devices` job, which sends Synapse the exact list of
// the account's active sessions. A mint whose upsert_device lands before that sync (outside its lock,
// PLANO-GATES §8.10) loses its device — even after a first whoami 200 (issue #7, fourth occurrence). So
// freshPerson waits for both jobs of THAT account before minting: the jobs' payload carries the account's
// MAS id as a ULID, the same 128 bits as users.user_id (a uuid), so the match is exact.
const SYNC_BUDGET_MS = 30_000
const SYNC_POLL_MS = 250

function psql(sql: string, fx: TokenFx): string {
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

async function waitProvisioningSync(name: string, fx: TokenFx): Promise<void> {
  if (!/^[a-z0-9]+$/.test(name)) throw new Error(`fresh person ${name}: unexpected username`)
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

// A person of this run only (MAS-local, the dev stack's documented provisioning path: register-user,
// then mintToken), with a compatibility token Synapse already accepts. The mint waits for the account's
// provisioning sync (waitProvisioningSync, §8.R21). A failure names the person and the stage (register /
// provisioning sync / token); nothing of the token reaches a message.
export async function freshPerson(prefix: string, fx: TokenFx = liveFx): Promise<string> {
  const name = `${prefix}${process.pid}${Math.floor(Math.random() * 1e6)}`
  try {
    fx.exec(
      `docker exec ${MAS_CONTAINER} mas-cli manage register-user -c ${MAS_CONFIG} --yes --ignore-password-complexity --password gatepass123 ${name} 2>&1`,
    )
  } catch (err) {
    throw new Error(`fresh person ${name}: register failed`, { cause: err })
  }
  await waitProvisioningSync(name, fx)
  try {
    return await mintToken(name, fx)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`fresh person ${name}: token not ready — ${message}`, { cause: err })
  }
}
