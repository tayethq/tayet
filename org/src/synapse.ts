// Cliente mínimo do Synapse para o provisionamento de pessoas (ADR-083): lê o alias e escreve o state
// de #all com o token de `system`. Client-API, rede interna; nada de admin API (ADR-054).
// The one exception is the read-only admin reader at the end of this file (the names seed): GET only.

import { randomUUID } from 'node:crypto'

export interface OrgHomeserver {
  roomIdOfAlias(alias: string): Promise<string>
  // null quando o evento não existe.
  getState(token: string, roomId: string, type: string, stateKey: string): Promise<Record<string, unknown> | null>
  putState(token: string, roomId: string, type: string, stateKey: string, content: object): Promise<void>
  // A state read that keeps the HTTP status (the names confirm reads with the caller's own token).
  // Throws only when no response arrives (network, timeout).
  readStateAs(token: string, roomId: string, type: string, stateKey: string): Promise<{ status: number; content?: Record<string, unknown> }>
  // Todo state event do tipo na sala (a colisão de nome de agente varre io.tayet.member, ADR-086 dec. 6).
  stateOfType(token: string, roomId: string, type: string): Promise<Array<{ stateKey: string; content: Record<string, unknown> }>>
  invite(token: string, roomId: string, mxid: string): Promise<void>
  // O displayname da conta do token (o rename de agente, ADR-086 dec. 7 escopada). O Synapse propaga
  // o nome para o evento de membro das salas em que a conta está.
  setDisplayName(token: string, mxid: string, name: string): Promise<void>
  // Lidos com a sessão curta do próprio agente (ADR-120 dec. 3 e 5): as salas em que ele está em
  // `join`, quem está em `join` numa delas e os convites pendentes dele.
  joinedRooms(token: string): Promise<string[]>
  joinedMembers(token: string, roomId: string): Promise<string[]>
  pendingInvites(token: string): Promise<string[]>
  // A saída com motivo (ADR-120 dec. 8): PUT do próprio m.room.member com `leave`, sem `reason` e com
  // `io.tayet.exit`. Também recusa convite pendente. Sem retry aqui: o trabalho de saídas decide (K2).
  leaveWithExit(token: string, roomId: string, mxid: string, exit: { code: string; person?: string }): Promise<LeaveOutcome>
}

export type LeaveOutcome = { ok: true } | { ok: false; status: number; retryAfterMs?: number }

export const EXIT_FIELD = 'io.tayet.exit'

// `rc_message` de `system` é um balde só, compartilhado por todos os admins, e o ADR-054 veta o
// override_ratelimit no `up` (ADR-083, addendum): espera o retry_after, como o org_room_call dos
// provisionadores, porque tentativa rejeitada também conta. O teto vale por escrita e, com as duas
// escritas de um convite, cabe no TTL de 60 s da sessão.
const MAX_RATELIMIT_WAIT_MS = 20_000
const DEFAULT_RETRY_AFTER_MS = 5_000

export function homeserver(opts: {
  url: string
  timeoutMs?: number
  fetchFn?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}): OrgHomeserver {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  const timeoutMs = opts.timeoutMs ?? 5000
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const base = `${opts.url.replace(/\/+$/, '')}/_matrix/client/v3`

  const stateUrl = (roomId: string, type: string, stateKey: string): string =>
    `${base}/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(type)}/${encodeURIComponent(stateKey)}`

  async function write(method: 'PUT' | 'POST', url: string, token: string, body: object): Promise<void> {
    let waited = 0
    for (;;) {
      const res = await fetchFn(url, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.ok) return
      if (res.status !== 429) throw new Error(`synapse ${method}: ${res.status}`)
      const { retry_after_ms: retryAfter } = (await res.json()) as { retry_after_ms?: unknown }
      const ms = typeof retryAfter === 'number' ? retryAfter : DEFAULT_RETRY_AFTER_MS
      waited += ms
      if (waited > MAX_RATELIMIT_WAIT_MS) throw new Error('synapse: rate limited')
      await sleep(ms)
    }
  }

  async function read<T>(token: string, url: string, what: string): Promise<T> {
    const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`${what}: ${res.status}`)
    return (await res.json()) as T
  }

  return {
    async roomIdOfAlias(alias) {
      const res = await fetchFn(`${base}/directory/room/${encodeURIComponent(alias)}`, {
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) throw new Error(`alias: ${res.status}`)
      return ((await res.json()) as { room_id: string }).room_id
    },

    async getState(token, roomId, type, stateKey) {
      const res = await fetchFn(stateUrl(roomId, type, stateKey), {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`state: ${res.status}`)
      return (await res.json()) as Record<string, unknown>
    },

    async readStateAs(token, roomId, type, stateKey) {
      const res = await fetchFn(stateUrl(roomId, type, stateKey), {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status !== 200) return { status: res.status }
      return { status: 200, content: (await res.json()) as Record<string, unknown> }
    },

    async stateOfType(token, roomId, type) {
      const res = await fetchFn(`${base}/rooms/${encodeURIComponent(roomId)}/state`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) throw new Error(`state: ${res.status}`)
      const events = (await res.json()) as Array<{ type?: unknown; state_key?: unknown; content?: unknown }>
      return events.flatMap((e) =>
        e.type === type && typeof e.state_key === 'string' && typeof e.content === 'object' && e.content !== null
          ? [{ stateKey: e.state_key, content: e.content as Record<string, unknown> }]
          : [],
      )
    },

    putState: (token, roomId, type, stateKey, content) =>
      write('PUT', stateUrl(roomId, type, stateKey), token, content),

    invite: (token, roomId, mxid) =>
      write('POST', `${base}/rooms/${encodeURIComponent(roomId)}/invite`, token, { user_id: mxid }),

    setDisplayName: (token, mxid, name) =>
      write('PUT', `${base}/profile/${encodeURIComponent(mxid)}/displayname`, token, { displayname: name }),

    async joinedRooms(token) {
      const body = await read<{ joined_rooms?: unknown }>(token, `${base}/joined_rooms`, 'joined rooms')
      return Array.isArray(body.joined_rooms) ? body.joined_rooms.filter((r): r is string => typeof r === 'string') : []
    },

    async joinedMembers(token, roomId) {
      const body = await read<{ joined?: unknown }>(token, `${base}/rooms/${encodeURIComponent(roomId)}/joined_members`, 'joined members')
      return typeof body.joined === 'object' && body.joined !== null ? Object.keys(body.joined) : []
    },

    // /sync com filtro mínimo. O Synapse guarda por 2 min a resposta de um /sync idêntico sem `since`:
    // um tipo descartável e único no filtro torna cada leitura distinta.
    async pendingInvites(token) {
      const none = { types: [] as string[] }
      const filter = {
        presence: none,
        account_data: none,
        room: { timeline: { limit: 0, not_types: [`io.tayet.nonce.${randomUUID()}`] }, state: none, ephemeral: none, account_data: none },
      }
      const url = `${base}/sync?timeout=0&filter=${encodeURIComponent(JSON.stringify(filter))}`
      const body = await read<{ rooms?: { invite?: unknown } }>(token, url, 'sync')
      const invite = body.rooms?.invite
      return typeof invite === 'object' && invite !== null ? Object.keys(invite) : []
    },

    async leaveWithExit(token, roomId, mxid, exit) {
      const res = await fetchFn(stateUrl(roomId, 'm.room.member', mxid), {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ membership: 'leave', [EXIT_FIELD]: exit }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.ok) return { ok: true }
      if (res.status !== 429) return { ok: false, status: res.status }
      const { retry_after_ms: retryAfter } = (await res.json().catch(() => ({}))) as { retry_after_ms?: unknown }
      return { ok: false, status: 429, retryAfterMs: typeof retryAfter === 'number' ? retryAfter : DEFAULT_RETRY_AFTER_MS }
    },
  }
}

// The Synapse admin API, read-only, for the names seed: the room list and one room's state, with the
// seed's own short session. There is no write verb here.
export interface StateEvent {
  type: string
  stateKey: string
  content: Record<string, unknown>
}

export interface SynapseAdminReader {
  // One page of the room list; `next` is the offset of the following page, absent on the last one.
  rooms(token: string, from?: number): Promise<{ rooms: Array<{ roomId: string; roomType: string | null }>; next?: number }>
  roomState(token: string, roomId: string): Promise<StateEvent[]>
}

// A refused or failed read, with the HTTP status (401: the session expired or was revoked).
export class AdminReadError extends Error {
  readonly status: number
  constructor(what: string, status: number) {
    super(`${what}: ${status}`)
    this.name = 'AdminReadError'
    this.status = status
  }
}

const ROOMS_PAGE = 500

export function synapseAdminReader(opts: { url: string; timeoutMs?: number; fetchFn?: typeof fetch }): SynapseAdminReader {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  const timeoutMs = opts.timeoutMs ?? 10_000
  const base = `${opts.url.replace(/\/+$/, '')}/_synapse/admin/v1`

  async function get<T>(token: string, url: string, what: string): Promise<T> {
    const res = await fetchFn(url, { method: 'GET', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new AdminReadError(what, res.status)
    return (await res.json()) as T
  }

  return {
    async rooms(token, from) {
      const query = `limit=${ROOMS_PAGE}${from === undefined ? '' : `&from=${from}`}`
      const body = await get<{ rooms?: unknown; next_batch?: unknown }>(token, `${base}/rooms?${query}`, 'admin rooms')
      if (!Array.isArray(body.rooms)) throw new Error('admin rooms: malformed')
      const rooms = (body.rooms as Array<{ room_id?: unknown; room_type?: unknown }>).map((r) => {
        if (typeof r.room_id !== 'string') throw new Error('admin rooms: malformed')
        return { roomId: r.room_id, roomType: typeof r.room_type === 'string' ? r.room_type : null }
      })
      return typeof body.next_batch === 'number' ? { rooms, next: body.next_batch } : { rooms }
    },

    async roomState(token, roomId) {
      const body = await get<{ state?: unknown }>(token, `${base}/rooms/${encodeURIComponent(roomId)}/state`, 'admin room state')
      if (!Array.isArray(body.state)) throw new Error('admin room state: malformed')
      return (body.state as Array<{ type?: unknown; state_key?: unknown; content?: unknown }>).flatMap((e) =>
        typeof e.type === 'string' && typeof e.state_key === 'string' && typeof e.content === 'object' && e.content !== null
          ? [{ type: e.type, stateKey: e.state_key, content: e.content as Record<string, unknown> }]
          : [],
      )
    },
  }
}
