// Minimal fetch wrapper over the escrow contract (ADR-017; PLANO-FASE-2-ESCROW-C2 §3.1).
// Confined to acl/internal — custody vocabulary never crosses the barrel (§3.5).
//
// Outcome mapping is TOTAL and exception-free by construction (§0.2 item 1): every transport
// or protocol failure folds into 'unavailable', which feeds the never-block-login policy in
// ensureKeyRecovery. 409 is NOT an error — it is the write-once race protocol (§0.2 item 2):
// the loser GETs and adopts the winning secret.
//
// The secret exists here only as in-flight bytes (raw in memory, base64 on the wire — ADR-017).
// Nothing in this module logs, throws, or persists; no token and no secret material ever leave
// through any channel but the authenticated request itself.

import type { AgentColor, UserKind } from '@tayet/shared'
import { orgProfileOf } from '@tayet/shared/internal'
import type { MentionGroupDraft } from '../types'

// ADR-086 (Proposto) dec. 4: an agent never enters through /v1/people — the escrow refuses it at
// runtime (slice 2) and the client cannot even ask for it. Mirrors the escrow's own PersonKind.
export type PersonKind = Exclude<UserKind, 'agent'>

export type DepositOutcome =
  | { kind: 'deposited' } // 201 — this device won the first-login race
  | { kind: 'exists' } // 409 — lost the race (or already deposited): GET and adopt
  | { kind: 'unavailable' } // 401/4xx/5xx/network — custody unreachable; retry later

export type RetrieveOutcome =
  // 200 — the org-custodied secret. `etag` is the CURRENT version tag (ADDITIVE, D1 §2.2): the
  // If-Match input a later rotate needs. Optional for totality — a 200 that omits the header
  // (custody misbehaving) still yields the secret, only the rotate-driven reset cannot CAS.
  | { kind: 'secret'; secret: Uint8Array<ArrayBuffer>; etag?: string }
  | { kind: 'none' } // 404 — first login: nothing deposited yet
  | { kind: 'unavailable' } // 401/4xx/5xx/network — custody unreachable; retry later

// Rotate (D3 / ADR-019 §2 — the reset's rotate-first step). CAS the custodied secret behind an
// If-Match on the current etag: the escrow LINEARIZES two concurrent resets exactly as the
// write-once PUT linearized two first logins (C2 §8 obs. 5). Outcomes mirror the service (D1):
export type RotateOutcome =
  | { kind: 'rotated'; etag: string } // 200 — won the CAS; the NEW version tag
  | { kind: 'stale' } // 412 — another reset linearized first; re-read and re-decide
  | { kind: 'absent' } // 404 — nothing deposited (rotate never creates; that is deposit)
  | { kind: 'unavailable' } // 428/401/5xx/network — custody unreachable; retry later

// Custódia de sessão (ADR-057 dec. 5/6 — PR-5). GET /v1/sessions devolve as entries de export
// Megolm endereçadas ao usuário do token (filtro F5 no serviço; zero parâmetros de identidade).
// As entries são OPACAS aqui: o client não as parseia além do shape de transporte — elas seguem
// direto para importRoomKeysAsJson (ensureKeyRecovery). Zero matches é 200 com array vazio, um
// desfecho NORMAL ('sessions' com []), não 'unavailable' — a distinção alimenta o veredito
// definitivo da dec. 7 (consulta feita ≠ consulta falhou).
export type SessionsOutcome =
  | { kind: 'sessions'; sessions: unknown[] } // 200 — consulta feita; payload p/ import
  | { kind: 'unavailable' } // 401/4xx/5xx/network — custódia inalcançável; sem veredito

// Revogação dos outros acessos (ADR-082 dec. 3). Idempotente no serviço; o corpo é vazio e o alvo é
// o usuário do token. Qualquer outra resposta (503 sem client admin, 409 sem origem, MAS fora) é
// não-conclusão do reset, sem burn.
export type RevokeOthersOutcome = { kind: 'revoked' } | { kind: 'unavailable' }

// Pessoas (ADR-083). `completed` e `created` são o mesmo desfecho para o client: a pessoa está
// provisionada. 502 parcial e 504 são 'unavailable' porque reexecutar completa; 400 é 'rejected'.
// 403 é 'forbidden' em todo verbo de organização: quem chama não é (ou deixou de ser) admin, e a
// superfície fecha (ADR-118 dec. 6).
export type PersonInviteOutcome =
  | { kind: 'invited'; userId: string; personKind: PersonKind }
  | { kind: 'exists' }
  | { kind: 'name_in_use' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

export type PersonRemoveOutcome = { kind: 'removed' } | { kind: 'rejected' } | { kind: 'forbidden' } | { kind: 'unavailable' }

// ADR-120 (Proposto) dec. 4: the removal of a person says what happens to the agents the person operates, as
// the body of the DELETE. 409 `operates_agents` (no choice, live agents) and `not_member` (a destination that
// cannot operate agents) are read from the body's `reason`; any other 409 is a refusal, not a retry.
export type AgentsChoice = { agents: 'remove' } | { agents: 'transfer'; to: string }
export type PersonRemovalOutcome =
  | PersonRemoveOutcome
  | { kind: 'operates_agents' }
  | { kind: 'not_member' }

// ADR-120 (Proposto) dec. 3 and 11: the agents' reads and the transfer, in raw ids (the ACL brands them).
export type OrgAgentsOutcome =
  | { kind: 'agents'; agents: Array<{ userId: string; conversations: number; orphan: boolean }> }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
export type OwnAgentsOutcome =
  | { kind: 'agents'; agents: Array<{ userId: string; conversations: number; needsCredential: boolean }> }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
export type TransferOutcome =
  | { kind: 'counts'; stays: number; leaves: number }
  | { kind: 'not_member' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

// Agentes (ADR-086). O token sai daqui só no 201 de create/reissue, exibido uma vez pela UI; nunca
// logado nem guardado. 502/504 'unavailable' (repetir conclui). ADR-120 (Proposto) dec. 1: com outra pessoa
// como `operator`, o 201 vem sem token; o 409 se lê pelo `reason` (`name_taken`, `not_member`; outro motivo é
// recusa) e o 403 com `reason: 'policy'` é a política, que não fecha a superfície.
export type AgentCreateOutcome =
  | { kind: 'created'; userId: string; token?: string }
  | { kind: 'name_taken' }
  | { kind: 'not_member' }
  | { kind: 'policy' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
// ADR-120 (Proposto) dec. 2: a escrita da política, só admin.
export type PolicyWriteOutcome = { kind: 'written' } | { kind: 'rejected' } | { kind: 'forbidden' } | { kind: 'unavailable' }
export type GroupWriteOutcome =
  | { kind: 'written' }
  | { kind: 'handle_taken' }
  | { kind: 'invalid'; field: keyof MentionGroupDraft }
  | { kind: 'not_found' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

export type AgentUpdateOutcome =
  | { kind: 'updated' }
  | { kind: 'name_taken' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
export type AgentReissueOutcome =
  | { kind: 'reissued'; token: string }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

// ADR-120 (Proposto) dec. 10 (PLANO-ADMIN §8.19 X1): the operator's read of the agent's conversations and the single
// exit, in raw ids (the ACL brands them). 403 is 'forbidden' (not the operator; the ACL does not read it as the
// organization role). On the exit, 200 and 404 both mean the agent is not there any more; 409 `busy` is the exits job in
// progress, any other 409 a refusal; 502 (the step) and 504 are 'unavailable'.
export type AgentConversationRow = {
  id: string
  kind: 'direct' | 'group' | 'channel'
  name?: string
  members?: Array<{ userId: string; name: string }>
  others?: number
}
export type AgentConversationsOutcome =
  | { kind: 'conversations'; conversations: AgentConversationRow[] }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
export type AgentLeaveOutcome =
  | { kind: 'left' }
  | { kind: 'busy' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

// ADR-118 (Proposto) dec. 7 (I1): the two writes of the organization profile, admin only. On the upload, 413 is the
// size and 400 the format (the service checks the bytes against the Content-Type); on the profile, any 400 is a
// refusal (the name is checked by the ACL first; a file swept by another save also reads 400).
export type LogoUploadOutcome =
  | { kind: 'uploaded'; logo: string }
  | { kind: 'too_large' }
  | { kind: 'format' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
export type ProfileSaveOutcome = { kind: 'saved' } | { kind: 'rejected' } | { kind: 'forbidden' } | { kind: 'unavailable' }

// Papel de admin (ADR-118 dec. 4 e 5). A leitura traz os dois conjuntos em ids crus (a ACL os marca);
// o 409 se lê pelo `reason` do corpo e o 403/400 pelo `error`.
export type OrgAccessOutcome =
  | { kind: 'access'; admins: string[]; withoutAccess: string[] }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
export type SetAdminOutcome =
  | { kind: 'done' }
  | { kind: 'last_admin' }
  | { kind: 'not_member' }
  | { kind: 'rejected' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

export interface EscrowClient {
  deposit(secret: Uint8Array): Promise<DepositOutcome>
  retrieve(): Promise<RetrieveOutcome>
  // ifMatchEtag is echoed verbatim into If-Match — the client never parses the opaque tag.
  rotate(secret: Uint8Array, ifMatchEtag: string): Promise<RotateOutcome>
  retrieveSessions(): Promise<SessionsOutcome>
  revokeOthers(): Promise<RevokeOthersOutcome>
}

export interface EscrowClientOpts {
  baseUrl: string
  // The MAS token the client already holds (identity is derived from it server-side; ADR-017 —
  // there is no user field anywhere in the contract). A getter follows the refresh: the access
  // token lives minutes in production, and the reset comes long after the connect (ADR-082).
  token: string | (() => string)
  // Injectable for the in-memory fake of the unit tests (§0.2 item 4); defaults to global fetch.
  fetchFn?: typeof fetch
}

type NameWriteFailure = { kind: 'rejected' } | { kind: 'unavailable' }
type NameCollision = { kind: 'in_use' }
type NameReservation = { kind: 'reserved'; ticket: string } | NameCollision | NameWriteFailure
type NameConfirmation = { kind: 'confirmed' } | NameWriteFailure
type NicknameWrite = { kind: 'set' } | NameCollision | { kind: 'too_soon'; retryAfterSeconds: number } | NameWriteFailure

export interface PeopleClient {
  reserveName(name: string, room?: string): Promise<NameReservation>
  confirmName(ticket: string, room: string): Promise<NameConfirmation>
  releaseName(ticket: string): Promise<void>
  setNickname(name: string): Promise<NicknameWrite>
  isAdmin(): Promise<boolean>
  invite(person: { email: string; name: string; kind: PersonKind }): Promise<PersonInviteOutcome>
  remove(userId: string, choice?: AgentsChoice): Promise<PersonRemovalOutcome>
  createAgent(agent: { name: string; color: AgentColor; operator?: string }): Promise<AgentCreateOutcome>
  updateAgent(userId: string, patch: { name?: string; color?: AgentColor }): Promise<AgentUpdateOutcome>
  reissueAgent(userId: string): Promise<AgentReissueOutcome>
  removeAgent(userId: string): Promise<PersonRemoveOutcome>
  access(): Promise<OrgAccessOutcome>
  setAdmin(userId: string, admin: boolean): Promise<SetAdminOutcome>
  orgAgents(): Promise<OrgAgentsOutcome>
  ownAgents(): Promise<OwnAgentsOutcome>
  previewTransfer(userId: string, to: string): Promise<TransferOutcome>
  transfer(userId: string, to: string): Promise<TransferOutcome>
  setPolicy(agents: 'members' | 'admins'): Promise<PolicyWriteOutcome>
  createGroup(draft: MentionGroupDraft): Promise<GroupWriteOutcome>
  updateGroup(id: string, draft: MentionGroupDraft): Promise<GroupWriteOutcome>
  setGroupActive(id: string, active: boolean): Promise<GroupWriteOutcome>
  agentConversations(userId: string): Promise<AgentConversationsOutcome>
  leaveConversation(userId: string, conversation: string): Promise<AgentLeaveOutcome>
  // ADR-118 (Proposto) dec. 7 (E4): the public read of the organization's name and logo hash, with no
  // Authorization. Undefined when the read fails (network, deadline, any status but 200); a 200 whose body is
  // not a profile reads as no profile (orgProfileOf).
  orgProfile(): Promise<{ name: string | null; logo: string | null } | undefined>
  // The logo's bytes by hash (public, no Authorization, immutable cache). Undefined when the read fails.
  logo(hash: string): Promise<Blob | undefined>
  // POST /v1/org/logo with the file's bytes and its type, and PUT /v1/org/profile (I1), with Authorization.
  uploadLogo(file: Blob): Promise<LogoUploadOutcome>
  saveProfile(profile: { name: string; logo: string | null }): Promise<ProfileSaveOutcome>
}

// O escrow espera até 20 s por escrita sob 429 (ADR-083, addendum), e um convite faz mais de uma.
const PEOPLE_TIMEOUT_MS = 45_000
const NAMES_TIMEOUT_MS = 10_000
const NAMES_CONFIRM_TIMEOUT_MS = 5_000

function retryAfterSeconds(value: string | null): number {
  if (value === null || !/^\d+$/.test(value)) return 60
  const seconds = Number(value)
  return seconds >= 1 && seconds <= 3600 ? seconds : 60
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return undefined
  }
}

export function createEscrowClient(opts: EscrowClientOpts): EscrowClient {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  const base = opts.baseUrl.replace(/\/+$/, '')
  const url = `${base}/v1/secret`
  const sessionsUrl = `${base}/v1/sessions`
  const revokeOthersUrl = `${base}/v1/account/revoke-others`
  const token = opts.token
  const authHeader = (): { Authorization: string } => ({
    Authorization: `Bearer ${typeof token === 'function' ? token() : token}`,
  })

  return {
    async deposit(secret: Uint8Array): Promise<DepositOutcome> {
      try {
        const res = await fetchFn(url, {
          method: 'PUT',
          headers: { ...authHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: toBase64(secret) }),
        })
        if (res.status === 201) return { kind: 'deposited' }
        if (res.status === 409) return { kind: 'exists' }
        return { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async retrieve(): Promise<RetrieveOutcome> {
      try {
        const res = await fetchFn(url, { method: 'GET', headers: authHeader() })
        if (res.status === 404) return { kind: 'none' }
        if (res.status !== 200) return { kind: 'unavailable' }
        const body = (await res.json()) as { secret?: unknown }
        const secret = typeof body.secret === 'string' ? fromBase64(body.secret) : undefined
        // A 200 whose body does not decode is custody misbehaving — fold into 'unavailable'
        // (defensive totality; never throw past this boundary).
        if (!secret) return { kind: 'unavailable' }
        return { kind: 'secret', secret, etag: etagOf(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async rotate(secret: Uint8Array, ifMatchEtag: string): Promise<RotateOutcome> {
      try {
        const res = await fetchFn(`${url}/rotate`, {
          method: 'POST',
          headers: { ...authHeader(), 'Content-Type': 'application/json', 'If-Match': ifMatchEtag },
          body: JSON.stringify({ secret: toBase64(secret) }),
        })
        if (res.status === 200) {
          const etag = etagOf(res)
          // 200 without an etag is custody misbehaving — fold into 'unavailable' (the CAS chain
          // cannot continue without the next version tag), never a half-believed 'rotated'.
          return etag !== undefined ? { kind: 'rotated', etag } : { kind: 'unavailable' }
        }
        if (res.status === 412) return { kind: 'stale' }
        if (res.status === 404) return { kind: 'absent' }
        return { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async retrieveSessions(): Promise<SessionsOutcome> {
      try {
        const res = await fetchFn(sessionsUrl, { method: 'GET', headers: authHeader() })
        if (res.status !== 200) return { kind: 'unavailable' }
        const body = (await res.json()) as { sessions?: unknown }
        // 200 cujo corpo não tem o array é custódia se comportando mal — 'unavailable'
        // (totalidade defensiva, mesmo trade do retrieve): um veredito de perda não pode
        // nascer de uma resposta malformada.
        if (!Array.isArray(body.sessions)) return { kind: 'unavailable' }
        return { kind: 'sessions', sessions: body.sessions }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async revokeOthers(): Promise<RevokeOthersOutcome> {
      try {
        const res = await fetchFn(revokeOthersUrl, { method: 'POST', headers: authHeader() })
        return res.status === 200 ? { kind: 'revoked' } : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },
  }
}

// Sem cripto: quem convida não depende da recuperação de chaves, por isso o client é separado do de
// custódia. Mesma totalidade: nada aqui lança.
export function createPeopleClient(opts: EscrowClientOpts & { timeoutMs?: number }): PeopleClient {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/v1/people`
  const agentsUrl = `${opts.baseUrl.replace(/\/+$/, '')}/v1/agents`
  const token = opts.token
  const timeoutMs = opts.timeoutMs ?? PEOPLE_TIMEOUT_MS
  const request = (target: string, init: { method: string; body?: string }, deadline = timeoutMs): Promise<Response> =>
    fetchFn(target, {
      ...init,
      signal: AbortSignal.timeout(deadline),
      headers: {
        Authorization: `Bearer ${typeof token === 'function' ? token() : token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
    })
  const orgUrl = `${opts.baseUrl.replace(/\/+$/, '')}/v1/org`
  const namesUrl = `${orgUrl}/names`
  const reservationsUrl = `${namesUrl}/reservations`
  const nameFailure = (res: Response): NameWriteFailure =>
    res.status >= 400 && res.status < 500 ? { kind: 'rejected' } : { kind: 'unavailable' }
  const failure = (res: Response): 'rejected' | 'forbidden' | 'unavailable' =>
    res.status >= 500 ? 'unavailable' : res.status === 403 ? 'forbidden' : 'rejected'
  async function writeGroup(
    method: 'POST' | 'PUT',
    body: MentionGroupDraft | { active: boolean },
    id?: string,
    suffix = '',
  ): Promise<GroupWriteOutcome> {
    try {
      const path = id === undefined ? '' : `/${encodeURIComponent(id)}${suffix}`
      const res = await request(`${orgUrl}/groups${path}`, { method, body: JSON.stringify(body) })
      if (res.status === 200) return { kind: 'written' }
      if (res.status === 404) return { kind: 'not_found' }
      if (res.status === 409) {
        const reason = await groupReasonOf(res)
        if (reason === 'handle_taken') return { kind: 'handle_taken' }
        if (reason === 'not_member') return { kind: 'invalid', field: 'members' }
      }
      if (res.status === 400) {
        const reason = await groupReasonOf(res)
        if (reason === 'name' || reason === 'handle' || reason === 'description' || reason === 'members') {
          return { kind: 'invalid', field: reason }
        }
      }
      return { kind: failure(res) }
    } catch {
      return { kind: 'unavailable' }
    }
  }

  const ids = (value: unknown): string[] | undefined =>
    Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : undefined

  return {
    async reserveName(name, room): Promise<NameReservation> {
      try {
        const res = await request(reservationsUrl, { method: 'POST', body: JSON.stringify({ name, room }) }, NAMES_TIMEOUT_MS)
        if (res.status === 409) return { kind: 'in_use' }
        if (res.status !== 201) return nameFailure(res)
        const ticket = ((await res.json()) as { ficha?: unknown } | null)?.ficha
        return typeof ticket === 'string' && ticket.length === 32 && /^[0-9a-f]{32}$/.test(ticket)
          ? { kind: 'reserved', ticket }
          : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async confirmName(ticket, room): Promise<NameConfirmation> {
      try {
        const res = await request(
          `${reservationsUrl}/${ticket}/confirm`,
          { method: 'POST', body: JSON.stringify({ room }) },
          NAMES_CONFIRM_TIMEOUT_MS,
        )
        return res.status === 204 ? { kind: 'confirmed' } : nameFailure(res)
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async releaseName(ticket): Promise<void> {
      try {
        await request(`${reservationsUrl}/${ticket}`, { method: 'DELETE' }, NAMES_TIMEOUT_MS)
      } catch {
        // Best effort. An unreleased reservation expires.
      }
    },

    async setNickname(name): Promise<NicknameWrite> {
      try {
        const res = await request(`${namesUrl}/nickname`, { method: 'PUT', body: JSON.stringify({ name }) }, NAMES_TIMEOUT_MS)
        if (res.status === 204) return { kind: 'set' }
        if (res.status === 409) return { kind: 'in_use' }
        if (res.status === 429) return { kind: 'too_soon', retryAfterSeconds: retryAfterSeconds(res.headers.get('Retry-After')) }
        return nameFailure(res)
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async isAdmin(): Promise<boolean> {
      try {
        const res = await request(`${url}/me`, { method: 'GET' })
        return res.status === 200 && ((await res.json()) as { admin?: unknown }).admin === true
      } catch {
        return false
      }
    },

    async invite(person): Promise<PersonInviteOutcome> {
      try {
        const res = await request(url, { method: 'POST', body: JSON.stringify(person) })
        if (res.status === 409) return { kind: (await reasonOf(res)) === 'name_in_use' ? 'name_in_use' : 'exists' }
        if (res.status !== 201) return { kind: failure(res) }
        const body = (await res.json()) as { userId?: unknown; kind?: unknown }
        if (typeof body.userId !== 'string' || (body.kind !== 'member' && body.kind !== 'guest')) {
          return { kind: 'unavailable' }
        }
        return { kind: 'invited', userId: body.userId, personKind: body.kind }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async remove(userId, choice): Promise<PersonRemovalOutcome> {
      try {
        const res = await request(`${url}/${encodeURIComponent(userId)}`, {
          method: 'DELETE',
          ...(choice !== undefined && { body: JSON.stringify(choice) }),
        })
        if (res.status === 200) return { kind: 'removed' }
        if (res.status === 409) {
          const reason = await reasonOf(res)
          if (reason === 'operates_agents' || reason === 'not_member') return { kind: reason }
          return { kind: 'rejected' }
        }
        return { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async createAgent(agent): Promise<AgentCreateOutcome> {
      try {
        const res = await request(agentsUrl, { method: 'POST', body: JSON.stringify(agent) })
        if (res.status === 409) {
          const reason = await reasonOf(res)
          return reason === 'name_taken' || reason === 'not_member' ? { kind: reason } : { kind: 'rejected' }
        }
        if (res.status === 403) return (await reasonOf(res)) === 'policy' ? { kind: 'policy' } : { kind: 'forbidden' }
        if (res.status !== 201) return { kind: failure(res) }
        const body = (await res.json()) as { userId?: unknown; token?: unknown }
        if (typeof body.userId !== 'string') return { kind: 'unavailable' }
        // Created for someone else: the 201 carries no credential (ADR-120 dec. 1). For this session it must.
        if (agent.operator !== undefined) return { kind: 'created', userId: body.userId }
        if (typeof body.token !== 'string') return { kind: 'unavailable' }
        return { kind: 'created', userId: body.userId, token: body.token }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async updateAgent(userId, patch): Promise<AgentUpdateOutcome> {
      try {
        const res = await request(`${agentsUrl}/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify(patch) })
        if (res.status === 409) return { kind: 'name_taken' }
        return res.status === 200 ? { kind: 'updated' } : { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async reissueAgent(userId): Promise<AgentReissueOutcome> {
      try {
        const res = await request(`${agentsUrl}/${encodeURIComponent(userId)}/reissue`, { method: 'POST' })
        if (res.status !== 201) return { kind: failure(res) }
        const body = (await res.json()) as { token?: unknown }
        return typeof body.token === 'string' ? { kind: 'reissued', token: body.token } : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async removeAgent(userId): Promise<PersonRemoveOutcome> {
      try {
        const res = await request(`${agentsUrl}/${encodeURIComponent(userId)}`, { method: 'DELETE' })
        return res.status === 200 ? { kind: 'removed' } : { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async access(): Promise<OrgAccessOutcome> {
      try {
        const res = await request(`${orgUrl}/access`, { method: 'GET' })
        if (res.status !== 200) return { kind: failure(res) }
        const body = (await res.json()) as { admins?: unknown; withoutAccess?: unknown }
        const admins = ids(body.admins)
        const withoutAccess = ids(body.withoutAccess)
        // A 200 whose body does not carry both lists is the service misbehaving: never a half-read role.
        if (admins === undefined || withoutAccess === undefined) return { kind: 'unavailable' }
        return { kind: 'access', admins, withoutAccess }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async setAdmin(userId, admin): Promise<SetAdminOutcome> {
      try {
        const res = await request(`${url}/${encodeURIComponent(userId)}/admin`, { method: admin ? 'PUT' : 'DELETE' })
        if (res.status === 200) return { kind: 'done' }
        if (res.status === 409) {
          const reason = ((await res.json().catch(() => ({}))) as { reason?: unknown }).reason
          if (reason === 'last_admin') return { kind: 'last_admin' }
          if (reason === 'not_member') return { kind: 'not_member' }
          // `is_agent` and any reason this client does not know: a refusal, not a retry.
          return { kind: 'rejected' }
        }
        return { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async orgAgents(): Promise<OrgAgentsOutcome> {
      try {
        const res = await request(`${orgUrl}/agents`, { method: 'GET' })
        if (res.status !== 200) return { kind: failure(res) }
        const list = ((await res.json()) as { agents?: unknown }).agents
        const ok = Array.isArray(list) && list.every((a) => isAgentRow(a) && typeof (a as { orphan?: unknown }).orphan === 'boolean')
        return ok ? { kind: 'agents', agents: list as Array<{ userId: string; conversations: number; orphan: boolean }> } : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async ownAgents(): Promise<OwnAgentsOutcome> {
      try {
        const res = await request(`${agentsUrl}/mine`, { method: 'GET' })
        if (res.status !== 200) return { kind: failure(res) }
        const list = ((await res.json()) as { agents?: unknown }).agents
        const ok =
          Array.isArray(list) && list.every((a) => isAgentRow(a) && typeof (a as { needsCredential?: unknown }).needsCredential === 'boolean')
        return ok
          ? { kind: 'agents', agents: list as Array<{ userId: string; conversations: number; needsCredential: boolean }> }
          : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async previewTransfer(userId, to): Promise<TransferOutcome> {
      try {
        const res = await request(`${agentsUrl}/${encodeURIComponent(userId)}/transfer?to=${encodeURIComponent(to)}`, { method: 'GET' })
        return await transferOutcome(res)
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async transfer(userId, to): Promise<TransferOutcome> {
      try {
        const res = await request(`${agentsUrl}/${encodeURIComponent(userId)}/transfer`, { method: 'POST', body: JSON.stringify({ to }) })
        return await transferOutcome(res)
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async orgProfile() {
      try {
        const res = await fetchFn(`${orgUrl}/profile`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) })
        if (res.status !== 200) return undefined
        return orgProfileOf(await res.json())
      } catch {
        return undefined
      }
    },

    async logo(hash) {
      try {
        const res = await fetchFn(`${orgUrl}/logo/${encodeURIComponent(hash)}`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) })
        return res.status === 200 ? await res.blob() : undefined
      } catch {
        return undefined
      }
    },

    async uploadLogo(file): Promise<LogoUploadOutcome> {
      try {
        const res = await fetchFn(`${orgUrl}/logo`, {
          method: 'POST',
          body: file,
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: `Bearer ${typeof token === 'function' ? token() : token}`, 'Content-Type': file.type },
        })
        if (res.status === 413) return { kind: 'too_large' }
        if (res.status === 400) return { kind: 'format' }
        if (res.status !== 200) return { kind: failure(res) }
        const logo = ((await res.json()) as { logo?: unknown }).logo
        return typeof logo === 'string' && /^[0-9a-f]{64}$/.test(logo) ? { kind: 'uploaded', logo } : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async saveProfile(profile): Promise<ProfileSaveOutcome> {
      try {
        const res = await request(`${orgUrl}/profile`, { method: 'PUT', body: JSON.stringify(profile) })
        return res.status === 200 ? { kind: 'saved' } : { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async setPolicy(agents): Promise<PolicyWriteOutcome> {
      try {
        const res = await request(`${orgUrl}/policy`, { method: 'PUT', body: JSON.stringify({ agents }) })
        return res.status === 200 ? { kind: 'written' } : { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    createGroup: (draft) => writeGroup('POST', draft),
    updateGroup: (id, draft) => writeGroup('PUT', draft, id),
    setGroupActive: (id, active) => writeGroup('PUT', { active }, id, '/active'),

    async agentConversations(userId): Promise<AgentConversationsOutcome> {
      try {
        const res = await request(`${agentsUrl}/${encodeURIComponent(userId)}/conversations`, { method: 'GET' })
        if (res.status !== 200) return { kind: failure(res) }
        const list = ((await res.json()) as { conversations?: unknown }).conversations
        // A 200 whose rows do not all have the shape is the service misbehaving: never a half-read list.
        return Array.isArray(list) && list.every(isConversationRow)
          ? { kind: 'conversations', conversations: list }
          : { kind: 'unavailable' }
      } catch {
        return { kind: 'unavailable' }
      }
    },

    async leaveConversation(userId, conversation): Promise<AgentLeaveOutcome> {
      try {
        const res = await request(
          `${agentsUrl}/${encodeURIComponent(userId)}/conversations/${encodeURIComponent(conversation)}`,
          { method: 'DELETE' },
        )
        if (res.status === 200 || res.status === 404) return { kind: 'left' }
        if (res.status === 409) return (await reasonOf(res)) === 'busy' ? { kind: 'busy' } : { kind: 'rejected' }
        return { kind: failure(res) }
      } catch {
        return { kind: 'unavailable' }
      }
    },
  }

  // 200 { stays, leaves }; 409 `not_member` (a destination that cannot operate agents); `same_operator` and any
  // other reason are a refusal, not a retry.
  async function transferOutcome(res: Response): Promise<TransferOutcome> {
    if (res.status === 409) return (await reasonOf(res)) === 'not_member' ? { kind: 'not_member' } : { kind: 'rejected' }
    if (res.status !== 200) return { kind: failure(res) }
    const { stays, leaves } = (await res.json()) as { stays?: unknown; leaves?: unknown }
    return isCount(stays) && isCount(leaves) ? { kind: 'counts', stays, leaves } : { kind: 'unavailable' }
  }
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

const isAgentRow = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { userId?: unknown }).userId === 'string' &&
  isCount((value as { conversations?: unknown }).conversations)

const CONVERSATION_KINDS: ReadonlySet<unknown> = new Set(['direct', 'group', 'channel'])
const isConversationRow = (value: unknown): value is AgentConversationRow => {
  if (typeof value !== 'object' || value === null) return false
  const { id, kind, name, members, others } = value as Record<string, unknown>
  return (
    typeof id === 'string' &&
    CONVERSATION_KINDS.has(kind) &&
    (name === undefined || typeof name === 'string') &&
    (members === undefined ||
      (Array.isArray(members) &&
        members.every(
          (m) =>
            typeof m === 'object' &&
            m !== null &&
            typeof (m as { userId?: unknown }).userId === 'string' &&
            typeof (m as { name?: unknown }).name === 'string',
        ))) &&
    (others === undefined || isCount(others))
  )
}

async function reasonOf(res: Response): Promise<unknown> {
  const body = (await res.json().catch(() => undefined)) as { reason?: unknown } | null | undefined
  return body?.reason
}

async function groupReasonOf(res: Response): Promise<unknown> {
  const body: unknown = await res.json().catch(() => undefined)
  if (body === null || typeof body !== 'object') return undefined
  const proto: unknown = Object.getPrototypeOf(body)
  if (proto !== Object.prototype && proto !== null) return undefined
  return (body as { reason?: unknown }).reason
}

// The opaque version tag (D1 §2.2). The service emits an unquoted hex; we never parse it, only
// echo it back in If-Match. Header name is case-insensitive per the spec.
function etagOf(res: Response): string | undefined {
  return res.headers.get('ETag') ?? res.headers.get('etag') ?? undefined
}
