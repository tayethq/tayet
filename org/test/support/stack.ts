// Stack harness of the org package's integration tests. Own copy: this package imports nothing from
// the others (cross-import gate). Skips without a homeserver or the router; TAYET_REQUIRE_STACK=1 makes a
// missing stack fatal. NEVER logs token material.
import { execFileSync, execSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'

export const HS_URL = process.env.TAYET_HS_URL ?? 'http://localhost:8008'
export const MAS_URL = process.env.TAYET_MAS_URL ?? 'http://localhost:8080'
// The dev-stack router on the escrow's port: the org service answers its paths there.
export const ESCROW_URL = process.env.TAYET_ESCROW_URL ?? 'http://localhost:8090'
const MAS_CONTAINER = process.env.TAYET_MAS_CONTAINER ?? 'spike-mas-1'
const MAS_CONFIG = process.env.TAYET_MAS_CONFIG ?? '/config/config.yaml'
const APP_URL = `http://localhost:${process.env.TAYET_SPA_PORT ?? '5173'}`
const CLIENT_ID = process.env.TAYET_SPA_CLIENT_ID ?? '000000000000000000000TAYET'
const REDIRECT_URI = process.env.TAYET_SPA_REDIRECT ?? `${APP_URL}/`
const REQUIRE_STACK = process.env.TAYET_REQUIRE_STACK === '1'

export function stackUp(): boolean {
  try {
    execSync(`curl -sf -m 3 ${HS_URL}/_matrix/client/versions`, { stdio: 'ignore' })
    execSync(`curl -sf -m 3 ${ESCROW_URL}/healthz`, { stdio: 'ignore' })
    return true
  } catch {
    if (REQUIRE_STACK) {
      throw new Error(`TAYET_REQUIRE_STACK=1 but the homeserver (${HS_URL}) or the router (${ESCROW_URL}) is unreachable`)
    }
    return false
  }
}

export function registerUser(username: string, password: string): void {
  execSync(
    `docker exec ${MAS_CONTAINER} mas-cli manage register-user -c ${MAS_CONFIG} --yes --ignore-password-complexity --password ${password} ${username} 2>&1`,
    { stdio: 'ignore' },
  )
}

// ── Headless OIDC mint (same flow as the other packages' stack harnesses) ─────────────────
const MAX_HOPS = 10

export interface OidcSession {
  accessToken: string
  refreshToken: string
  deviceId: string
}

const b64url = (b: Buffer): string =>
  b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

class CookieJar {
  private jar = new Map<string, string>()
  absorb(res: Response): void {
    const list = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? []
    for (const c of list) {
      const nv = c.split(';')[0] ?? ''
      const i = nv.indexOf('=')
      if (i > 0) this.jar.set(nv.slice(0, i).trim(), nv.slice(i + 1).trim())
    }
  }
  header(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }
  get size(): number {
    return this.jar.size
  }
}

async function hop(jar: CookieJar, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    redirect: 'manual',
    ...init,
    headers: { ...(init.headers ?? {}), ...(jar.size ? { cookie: jar.header() } : {}) },
  })
  jar.absorb(res)
  return res
}

// Any MAS-hosted form: hidden inputs + named buttons pass through; a login form (username+password
// present) gets the credentials injected. Proven sufficient for login [csrf, username, password]
// and consent [csrf, id, kind]. Index guards satisfy noUncheckedIndexedAccess.
function fillForm(html: string, username: string, password: string): URLSearchParams {
  const body = new URLSearchParams()
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0]
    if (tag === undefined) continue
    const name = /\bname="([^"]*)"/.exec(tag)?.[1]
    if (name) body.set(name, /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '')
  }
  for (const m of html.matchAll(/<button\b[^>]*>/gi)) {
    const tag = m[0]
    if (tag === undefined) continue
    const name = /\bname="([^"]*)"/.exec(tag)?.[1]
    if (name && !body.has(name)) body.set(name, /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '')
  }
  if (/name="username"/.test(html) && /name="password"/.test(html)) {
    body.set('username', username)
    body.set('password', password)
  }
  return body
}

// Drives auth-code + PKCE against MAS's local login, headless. Failures throw token-free messages.
export async function mintOidcSession(username: string, password: string): Promise<OidcSession> {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const deviceId = b64url(randomBytes(8)).slice(0, 10)
  const jar = new CookieJar()

  const scope = `openid urn:matrix:org.matrix.msc2967.client:api:* urn:matrix:org.matrix.msc2967.client:device:${deviceId}`
  const authUrl =
    `${MAS_URL}/authorize?` +
    new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope,
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state: b64url(randomBytes(8)),
      nonce: b64url(randomBytes(8)),
    }).toString()

  let lastUrl = authUrl
  let res = await hop(jar, authUrl, { headers: { accept: 'text/html' } })
  let code: string | null = null

  for (let i = 0; i < MAX_HOPS && !code; i++) {
    if (res.status >= 300 && res.status < 400) {
      const target = new URL(res.headers.get('location') ?? '', lastUrl).toString()
      if (target.startsWith(REDIRECT_URI)) {
        code = new URL(target).searchParams.get('code')
        break
      }
      lastUrl = target
      res = await hop(jar, target, { headers: { accept: 'text/html' } })
      continue
    }
    if (res.status === 200) {
      const html = await res.text()
      if (!/<form\b/i.test(html)) throw new Error(`mint: 200 without a form (${lastUrl})`)
      res = await hop(jar, lastUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' },
        body: fillForm(html, username, password),
      })
      continue
    }
    throw new Error(`mint: unexpected hop ${res.status} (${lastUrl})`)
  }

  if (!code) throw new Error(`mint: no code returned for ${username}`)

  const tokRes = await fetch(`${MAS_URL}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    }),
  })
  const tok = (await tokRes.json()) as { access_token?: string; refresh_token?: string; error?: string }
  if (!tok.access_token || !tok.refresh_token) {
    throw new Error(`mint: token exchange failed (${tok.error ?? tokRes.status})`)
  }
  return { accessToken: tok.access_token, refreshToken: tok.refresh_token, deviceId }
}

// ── Agents in the admin (ADR-120, slice 2a-1) ─────────────────────────────────────────────

// A MAS compatibility token for the client API (rooms, sync). The org API introspects OIDC tokens:
// use mintOidcSession for it.
export function compatToken(username: string): string {
  const out = execSync(`docker exec ${MAS_CONTAINER} mas-cli manage issue-compatibility-token -c ${MAS_CONFIG} ${username} 2>&1`, {
    encoding: 'utf8',
  })
  const m = /mct_[A-Za-z0-9_]+/.exec(out)
  if (m === null) throw new Error(`compat token: none for ${username}`)
  return m[0]
}

// Client API call, waiting out 429. Returns status and body.
export async function hs<T = Record<string, unknown>>(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  for (;;) {
    const res = await fetch(`${HS_URL}/_matrix/client/v3${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const parsed = (await res.json().catch(() => ({}))) as T & { retry_after_ms?: number }
    if (res.status !== 429) return { status: res.status, body: parsed }
    await new Promise((r) => setTimeout(r, (parsed.retry_after_ms ?? 1000) + 250))
  }
}

let systemToken: string | undefined
export async function orgRoom(): Promise<string> {
  const res = await fetch(`${HS_URL}/_matrix/client/v3/directory/room/${encodeURIComponent('#all:tayet.local')}`)
  return ((await res.json()) as { room_id: string }).room_id
}

// What the provisioner does for a member, from the test side: `system` writes the record and invites;
// the person joins #all with their own token. `join: false` leaves the person pending (invited only).
export async function admitMember(
  username: string,
  token: string,
  opts: { kind?: 'member' | 'guest'; join?: boolean } = {},
): Promise<void> {
  systemToken ??= compatToken('system')
  const room = await orgRoom()
  const mxid = `@${username}:tayet.local`
  const put = await hs(systemToken, 'PUT', `/rooms/${encodeURIComponent(room)}/state/io.tayet.member/${encodeURIComponent(mxid.slice(1))}`, {
    kind: opts.kind ?? 'member',
    name: username,
  })
  if (put.status !== 200) throw new Error(`admit: record ${put.status}`)
  const invited = await hs(systemToken, 'POST', `/rooms/${encodeURIComponent(room)}/invite`, { user_id: mxid })
  if (invited.status !== 200) throw new Error(`admit: invite ${invited.status}`)
  if (opts.join === false) return
  await joinOrgRoom(token)
}

// Joins #all with the account's own token. Idempotent: an account already in `join` there gets no write
// and no new event. The dev-stack invites the directory's people at `up` and they join only when a
// client of theirs connects; whoever creates an agent for themself has to have joined #all (ADR-120
// dec. 1), so every suite that creates one calls this first.
export async function joinOrgRoom(token: string): Promise<void> {
  const room = encodeURIComponent(await orgRoom())
  const me = (await hs<{ user_id: string }>(token, 'GET', '/account/whoami')).body.user_id
  const own = await hs<{ membership?: unknown }>(token, 'GET', `/rooms/${room}/state/m.room.member/${encodeURIComponent(me)}`)
  if (own.status === 200 && own.body.membership === 'join') return
  const joined = await hs(token, 'POST', `/rooms/${room}/join`, {})
  if (joined.status !== 200) throw new Error(`join #all: ${joined.status}`)
}

// The state of an account in the MAS admin API, read through the org container and its own client.
export function masUser(username: string): { deactivated_at: string | null } {
  const script = `
    const { ORG_MAS_ADMIN_CLIENT_ID: id, ORG_MAS_ADMIN_CLIENT_SECRET: secret } = process.env
    const auth = Buffer.from(id + ':' + secret).toString('base64')
    const { access_token } = await (await fetch('http://mas:8080/oauth2/token', {
      method: 'POST',
      headers: { authorization: 'Basic ' + auth, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'urn:mas:admin' }),
    })).json()
    const res = await fetch('http://mas:8081/api/admin/v1/users/by-username/${username}', {
      headers: { authorization: 'Bearer ' + access_token },
    })
    console.log(JSON.stringify((await res.json()).data.attributes))`
  const container = MAS_CONTAINER.replace('-mas-', '-org-')
  const out = execFileSync('docker', ['exec', container, 'node', '--input-type=module', '-e', script], { encoding: 'utf8' })
  return JSON.parse(out) as { deactivated_at: string | null }
}

// Polls until `probe` returns a value, with a ceiling.
export async function until<T>(probe: () => Promise<T | undefined>, capMs: number, what: string): Promise<T> {
  const started = Date.now()
  for (;;) {
    const v = await probe()
    if (v !== undefined) return v
    if (Date.now() - started > capMs) throw new Error(`until: ${what} not within ${capMs} ms`)
    await new Promise((r) => setTimeout(r, 250))
  }
}
