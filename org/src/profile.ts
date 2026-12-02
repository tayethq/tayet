// The organization's name and logo: state `io.tayet.organization` in #all, empty state key, content
// `{ name, logo }` (`logo` = sha256 hex of the file, or null), written only by `system` (PL 100). Writing
// that state is the only point at which a change takes effect. The logo bytes live in the service's
// volume, under <store>/logo/<hash>, and are read without a session, as is the profile itself. The type
// name lives here; `shared` receives it when the client starts reading it.
//
// The public reads never mint a MAS session: they come from an in-memory copy, filled by one read of the
// state at boot and replaced by every successful save. The save runs under its own lock and bumps a
// generation; the boot read runs outside that lock and only writes the copy when the generation did not
// change while it was in flight, so a stale read never overwrites a save.

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuditLog } from './audit.ts'
import { keyedMutex } from './agents.ts'
import type { PeopleAdmin } from './mas-admin.ts'
import { systemWriter, type Actor, type AsSystem, type PeopleResult } from './people.ts'
import type { OrgHomeserver } from './synapse.ts'

export const PROFILE_EVENT = 'io.tayet.organization'
export const PROFILE_STATE_KEY = ''

export const MAX_NAME_CODEPOINTS = 40
export const MAX_LOGO_BYTES = 1024 * 1024
export const BOOT_RETRY_MS = 30_000
// Uploaded logos the state does not reference, kept at most; the oldest goes first.
export const MAX_PENDING_LOGOS = 10

export type LogoFormat = 'png' | 'jpeg' | 'webp'

export const LOGO_CONTENT_TYPES: Record<LogoFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export interface OrgProfile {
  name: string | null
  logo: string | null
}

const HASH = /^[0-9a-f]{64}$/

export const isLogoHash = (v: unknown): v is string => typeof v === 'string' && HASH.test(v)

// The format from the signature bytes; null for anything else.
export function sniffFormat(bytes: Buffer): LogoFormat | null {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length >= 8 && png.every((b, i) => bytes[i] === b)) return 'png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return 'webp'
  }
  return null
}

// Trimmed at both ends, 1 to 40 code points; null otherwise.
export function normalizeName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const name = v.trim()
  const length = [...name].length
  return length >= 1 && length <= MAX_NAME_CODEPOINTS ? name : null
}

// `null` is the absent event. Malformed content reads as no profile (nothing shown), never half of it.
export function profileOf(content: Record<string, unknown> | null): OrgProfile {
  const empty = { name: null, logo: null }
  if (content === null || Object.keys(content).sort().join(',') !== 'logo,name') return empty
  const name = normalizeName(content.name)
  if (name === null || name !== content.name) return empty
  if (content.logo !== null && !isLogoHash(content.logo)) return empty
  return { name, logo: content.logo }
}

export interface LogoFile {
  bytes: Buffer
  contentType: string
}

export interface Profile {
  // The in-memory copy; null until the boot read (or a save) succeeded.
  current(): OrgProfile | null
  logo(hash: string): Promise<LogoFile | null>
  // Admin only. `body` is read after the admin check, so a non-admin never sends the bytes in.
  uploadLogo(actor: Actor, contentType: string | undefined, body: () => Promise<Buffer | 'too_large'>): Promise<PeopleResult>
  // Admin only. `name` already normalized; `logo` a hash or null.
  save(next: { name: string; logo: string | null }, actor: Actor): Promise<PeopleResult>
  // The boot read, retried every BOOT_RETRY_MS until it succeeds. Resolves on success or after stop().
  start(): Promise<void>
  stop(): void
}

const FORBIDDEN: PeopleResult = { status: 403, body: { error: 'forbidden' } }
const BAD_REQUEST: PeopleResult = { status: 400, body: { error: 'bad_request' } }
const TOO_LARGE: PeopleResult = { status: 413, body: { error: 'too_large' } }

export function createProfile(deps: {
  masAdmin: PeopleAdmin
  synapse: OrgHomeserver
  serverName: string
  audit: AuditLog
  storeDir: string
  asSystem?: AsSystem
  retryMs?: number
  wait?: (ms: number) => Promise<void>
}): Profile {
  const { masAdmin, synapse, audit } = deps
  const asSystem = deps.asSystem ?? systemWriter(deps)
  const retryMs = deps.retryMs ?? BOOT_RETRY_MS
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const dir = join(deps.storeDir, 'logo')
  const exclusive = keyedMutex()

  let copy: OrgProfile | null = null
  let generation = 0
  let stopped = false

  const readState = (): Promise<OrgProfile> =>
    asSystem(async (token, roomId) => profileOf(await synapse.getState(token, roomId, PROFILE_EVENT, PROFILE_STATE_KEY)))

  async function exists(hash: string): Promise<boolean> {
    try {
      return (await stat(join(dir, hash))).isFile()
    } catch {
      return false
    }
  }

  // Atomic: a temporary name (never a hash, so the orphan sweep skips it), then rename.
  async function store(hash: string, bytes: Buffer): Promise<void> {
    if (await exists(hash)) return
    await mkdir(dir, { recursive: true })
    const tmp = join(dir, `.${hash}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await writeFile(tmp, bytes, { flag: 'wx' })
      await rename(tmp, join(dir, hash))
    } catch (err) {
      await rm(tmp, { force: true })
      throw err
    }
  }

  // At most MAX_PENDING_LOGOS files the state does not reference: before a new one is written, the oldest
  // of them (by modification time) go. The referenced file never goes. Runs under the save lock, so a save
  // that already checked its file cannot lose it here.
  async function capPending(referenced: string | null): Promise<void> {
    const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => isLogoHash(n) && n !== referenced)
    if (names.length < MAX_PENDING_LOGOS) return
    const aged = await Promise.all(
      names.map(async (n) => ({ n, mtime: await stat(join(dir, n)).then((st) => st.mtimeMs, () => 0) })),
    )
    aged.sort((a, b) => a.mtime - b.mtime || a.n.localeCompare(b.n))
    for (const { n } of aged.slice(0, names.length - MAX_PENDING_LOGOS + 1)) await rm(join(dir, n), { force: true })
  }

  // Best-effort: a file left behind goes on the next successful save.
  async function removeOrphans(keep: string | null): Promise<void> {
    const names = await readdir(dir).catch(() => [] as string[])
    await Promise.all(names.filter((n) => isLogoHash(n) && n !== keep).map((n) => rm(join(dir, n), { force: true }).catch(() => undefined)))
  }

  return {
    current: () => copy,

    async logo(hash) {
      if (!isLogoHash(hash)) return null
      let bytes: Buffer
      try {
        bytes = await readFile(join(dir, hash))
      } catch {
        return null
      }
      const format = sniffFormat(bytes)
      return format === null ? null : { bytes, contentType: LOGO_CONTENT_TYPES[format] }
    },

    async uploadLogo(actor, contentType, body) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'org.logo' as const }
      if (!(await masAdmin.isAdmin(actor.username))) {
        await audit.record({ ...entry, outcome: 'forbidden' })
        return FORBIDDEN
      }
      const raw = await body()
      if (raw === 'too_large') {
        await audit.record({ ...entry, outcome: 'error', reason: 'too_large' })
        return TOO_LARGE
      }
      const declared = contentType?.split(';')[0]?.trim().toLowerCase()
      const format = sniffFormat(raw)
      if (format === null || LOGO_CONTENT_TYPES[format] !== declared) {
        await audit.record({ ...entry, outcome: 'error', reason: 'format' })
        return BAD_REQUEST
      }
      const hash = createHash('sha256').update(raw).digest('hex')
      await exclusive('org-profile', async () => {
        if (await exists(hash)) return
        // Without the copy yet (boot read pending), the referenced hash comes from the state itself.
        await capPending((copy ?? (await readState())).logo)
        await store(hash, raw)
      })
      await audit.record({ ...entry, outcome: 'created' })
      return { status: 200, body: { logo: hash } }
    },

    save(next, actor) {
      return exclusive('org-profile', async () => {
        const entry = { sub: actor.sub, actor: actor.username, verb: 'org.profile' as const }
        if (!(await masAdmin.isAdmin(actor.username))) {
          await audit.record({ ...entry, outcome: 'forbidden' })
          return FORBIDDEN
        }
        // Inside the lock: a concurrent save cannot sweep this file between the check and the write.
        if (next.logo !== null && !(await exists(next.logo))) {
          await audit.record({ ...entry, outcome: 'error', reason: 'logo_missing' })
          return BAD_REQUEST
        }
        const profile: OrgProfile = { name: next.name, logo: next.logo }
        // A failure here throws before the copy or the files change: nothing changes for anyone.
        const fields = await asSystem(async (token, roomId) => {
          const before = profileOf(await synapse.getState(token, roomId, PROFILE_EVENT, PROFILE_STATE_KEY))
          await synapse.putState(token, roomId, PROFILE_EVENT, PROFILE_STATE_KEY, profile)
          return (['name', 'logo'] as const).filter((f) => before[f] !== profile[f])
        })
        generation += 1
        copy = profile
        await removeOrphans(profile.logo)
        await audit.record({ ...entry, outcome: 'updated', fields: [...fields] })
        return { status: 200, body: { ...profile } }
      })
    },

    async start() {
      while (!stopped) {
        const started = generation
        try {
          const read = await readState()
          if (generation === started) copy = read
          return
        } catch {
          console.error('org: organization profile not read, retrying')
        }
        await wait(retryMs)
      }
    },

    stop() {
      stopped = true
    },
  }
}
