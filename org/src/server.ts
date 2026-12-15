// HTTP surface of the org service: node:http, people provisioning (/v1/people), the admin role and
// agents (/v1/agents), with the same paths, bodies and responses they had in the escrow. The org
// service holds no organization key and has no access to the escrow's volume.
// Contract invariants, each proven by a test:
//   - identity ONLY from the token (no caller userId in path, query or body; a body with an unknown
//     field is malformed → 400); the userId of DELETE /v1/people, of /v1/people/:userId/admin and of
//     /v1/agents/:userId is the TARGET, not the identity;
//   - 401 indistinguishable between causes;
//   - 503 when the IdP does not answer (the org service does not decide without MAS);
//   - no secret material (no token, no subject) in an error response or a log. The only response
//     with a token is the 201 of /v1/agents (and of the reissue): returned once, never stored.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IdpUnavailableError, rfc7662Introspector, type Introspector } from './auth.ts'
import { errorReason, jsonlAudit, type AuditLog } from './audit.ts'
import { masAdmin } from './mas-admin.ts'
import { adminLock, createAdmins, type Admins } from './admins.ts'
import { createAgents, DEFAULT_AGENT_COLOR, isAgentColor, keyedMutex, type AgentColor, type AgentPatch, type Agents } from './agents.ts'
import { exitWorker } from './exits.ts'
import { createGroups, isGroupId, MAX_GROUP_BODY_BYTES, type GroupDraft, type Groups } from './groups.ts'
import { isAgentPolicy, type AgentPolicy } from './policy.ts'
import { createProfile, isLogoHash, MAX_LOGO_BYTES, normalizeName, type Profile } from './profile.ts'
import { createPeople, randomLocalpart, systemWriter, type AgentChoice, type InviteRequest, type People } from './people.ts'
import { homeserver, synapseAdminReader } from './synapse.ts'
import { createNames, isValidName, isValidRoom, nameKeys, type Names } from './names.ts'

export const MAX_BODY_BYTES = 1024

export interface OrgDeps {
  introspector: Introspector
  audit: AuditLog
  people: People
  agents: Agents
  admins: Admins
  profile: Profile
  groups: Groups
  // The name registry; absent (some tests), its routes answer 503.
  names?: Names
}

function send(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function fail(res: ServerResponse, status: number, error: string): void {
  send(res, status, { error })
}

// Corpo bruto até o limite; 'too_large' assim que o limite estoura (sem bufferizar o resto).
async function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer | 'too_large'> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) return 'too_large'
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).length
    if (total > limit) return 'too_large'
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

// Shape exato { email, name, kind }, allowlist estrita no padrão do parseSecret. O email vai em
// minúsculas: é o `subject` do vínculo (ADR-083 dec. 1) e o match do MAS é exato.
function parseInvite(raw: Buffer): InviteRequest | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  if (Object.keys(parsed).sort().join(',') !== 'email,kind,name') return null
  const { email, name, kind } = parsed as { email: unknown; name: unknown; kind: unknown }
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) return null
  if (typeof name !== 'string' || name.trim().length === 0) return null
  // `agent` nunca entra por aqui (ADR-086 dec. 4): nasce só por POST /v1/agents.
  if (kind !== 'member' && kind !== 'guest') return null
  return { email: email.toLowerCase(), name: name.trim(), kind }
}

// Shape { name, color?, operator? }. O nome é o display name do agente e o `name` do evento em #all; a
// cor é uma das 10 (ausente → `areia`; desconhecida → 400); `operator` é o mxid de quem vai operar,
// como o `to` da transferência (ADR-120 dec. 1).
function parseAgent(raw: Buffer): { name: string; color: AgentColor; operator?: string } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const keys = Object.keys(parsed)
  if (!keys.includes('name') || keys.some((k) => k !== 'name' && k !== 'color' && k !== 'operator')) return null
  const { name, color, operator } = parsed as { name: unknown; color?: unknown; operator?: unknown }
  if (typeof name !== 'string' || name.trim().length === 0) return null
  if (color !== undefined && !isAgentColor(color)) return null
  if (operator !== undefined && (typeof operator !== 'string' || operator.length === 0)) return null
  return { name: name.trim(), color: color ?? DEFAULT_AGENT_COLOR, ...(operator !== undefined ? { operator } : {}) }
}

// PUT /v1/org/policy: exactly { agents: 'members' | 'admins' } (ADR-120 dec. 2).
function parsePolicy(raw: Buffer): AgentPolicy | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const { agents } = parsed as { agents?: unknown }
  return Object.keys(parsed).join(',') === 'agents' && isAgentPolicy(agents) ? agents : null
}

function parseGroupBody(raw: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function groupDraft(body: Record<string, unknown>): GroupDraft | null {
  if (Object.keys(body).sort().join(',') !== 'description,handle,members,name') return null
  const { name, handle, description, members } = body
  if (typeof name !== 'string' || typeof handle !== 'string' || (description !== null && typeof description !== 'string')) return null
  if (!Array.isArray(members)) return null
  const draftMembers: unknown[] = members
  if (!draftMembers.every((member) => typeof member === 'string')) return null
  return { name, handle, description, members: draftMembers }
}

type GroupRoute =
  | { verb: 'org.groups.create' }
  | { verb: 'org.groups.update' | 'org.groups.active'; id: string }

// PUT /v1/org/profile: exactly { name, logo }; the name trimmed, 1 to 40 code points; `logo` a sha256 hex
// hash or null.
function parseProfile(raw: Buffer): { name: string; logo: string | null } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  if (Object.keys(parsed).sort().join(',') !== 'logo,name') return null
  const { name, logo } = parsed as { name: unknown; logo: unknown }
  const normalized = normalizeName(name)
  if (normalized === null || (logo !== null && !isLogoHash(logo))) return null
  return { name: normalized, logo }
}

// PATCH: { name?, color? }, pelo menos um; nada além (kind e operator não são editáveis).
function parseAgentPatch(raw: Buffer): AgentPatch | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const keys = Object.keys(parsed)
  if (keys.length === 0 || keys.some((k) => k !== 'name' && k !== 'color')) return null
  const { name, color } = parsed as { name?: unknown; color?: unknown }
  if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) return null
  if (color !== undefined && !isAgentColor(color)) return null
  return { ...(name !== undefined ? { name: name.trim() } : {}), ...(color !== undefined ? { color } : {}) }
}

// DELETE /v1/people: { agents: 'remove' } or { agents: 'transfer', to }, nothing else (ADR-120 dec. 4).
function parseChoice(raw: Buffer): AgentChoice | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const keys = Object.keys(parsed).sort().join(',')
  const { agents, to } = parsed as { agents?: unknown; to?: unknown }
  if (keys === 'agents' && agents === 'remove') return { agents: 'remove' }
  if (keys === 'agents,to' && agents === 'transfer' && typeof to === 'string' && to.length > 0) return { agents: 'transfer', to }
  return null
}

// POST /v1/agents/:userId/transfer: { to }, the new operator's user id.
function parseTransfer(raw: Buffer): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const { to } = parsed as { to?: unknown }
  return Object.keys(parsed).join(',') === 'to' && typeof to === 'string' && to.length > 0 ? to : null
}

// POST /v1/org/names/reservations: { name, room? }. POST .../confirm: { room }. null = malformed.
function parseNamesBody(raw: Buffer, keys: 'reserve' | 'confirm' | 'nickname'): Record<string, unknown> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const allowed = { reserve: ['name', 'room'], confirm: ['room'], nickname: ['name'] }[keys]
  const present = Object.keys(parsed)
  if (present.some((k) => !allowed.includes(k)) || !present.includes(allowed[0]!)) return null
  return parsed as Record<string, unknown>
}

function bearerToken(req: IncomingMessage): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')
  return m ? m[1]! : null
}

export function createOrgServer(deps: OrgDeps): Server {
  const { introspector, audit, people, agents, admins, profile, groups, names } = deps

  // ── Pessoas (ADR-083): GET /v1/people/me, POST /v1/people, DELETE /v1/people/:userId ───
  // O chamador vem SÓ do token; ser admin da org quem decide é o people.ts. :userId é o mxid do alvo,
  // o id que o client tem (state_key de io.tayet.member). 502 cobre MAS ou Synapse fora.
  async function peopleActor(
    verb:
      | 'people.me'
      | 'people.invite'
      | 'people.remove'
      | 'people.promote'
      | 'people.demote'
      | 'org.access'
      | 'agents.create'
      | 'agents.remove'
      | 'agents.reissue'
      | 'agents.update'
      | 'agents.transfer'
      | 'org.agents'
      | 'agents.mine'
      | 'agents.conversations'
      | 'agents.leave'
      | 'org.policy'
      | 'org.profile'
      | 'org.logo'
      | 'org.groups.create'
      | 'org.groups.update'
      | 'org.groups.active'
      | 'names.reserve'
      | 'names.confirm'
      | 'names.release'
      | 'names.nickname',
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<{ sub: string; username: string } | null> {
    const token = bearerToken(req)
    let identity: { sub: string; username: string } | null = null
    if (token !== null) {
      try {
        identity = await introspector.identityOf(token)
      } catch (err) {
        if (err instanceof IdpUnavailableError) {
          fail(res, 503, 'idp_unavailable')
          return null
        }
        throw err
      }
    }
    if (identity === null) {
      await audit.record({ verb, outcome: 'unauthorized' })
      fail(res, 401, 'unauthorized')
    }
    return identity
  }

  // ── Name registry: reserve, confirm and release a channel name ───
  // Any account but the service ones; a refusal never says what holds the name.
  async function handleNames(
    route: { verb: 'names.reserve' } | { verb: 'names.nickname' } | { verb: 'names.confirm' | 'names.release'; ficha: string },
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const actor = await peopleActor(route.verb, req, res)
    if (actor === null) return
    if (names === undefined || (route.verb !== 'names.nickname' && !names.ready())) {
      send(res, 503, { reason: 'names_unavailable' })
      return
    }
    const reply = (result: { status: number; body: Record<string, unknown> }): void => {
      if (result.status === 204) {
        res.writeHead(204)
        res.end()
      } else send(res, result.status, result.body)
    }
    try {
      if (route.verb === 'names.release') {
        reply(await names.release(actor, route.ficha))
        return
      }
      const raw = await readBody(req)
      const body = raw === 'too_large' || req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json'
        ? null
        : parseNamesBody(raw, route.verb === 'names.nickname' ? 'nickname' : route.verb === 'names.reserve' ? 'reserve' : 'confirm')
      if (body === null) {
        send(res, 400, { reason: 'bad_request' })
        return
      }
      if (route.verb === 'names.nickname') {
        if (typeof body.name !== 'string') return send(res, 400, { reason: 'bad_request' })
        const name = body.name.trim()
        if (name !== '' && !isValidName(name)) return send(res, 400, { reason: 'invalid_name' })
        reply(await names.nickname(actor, name))
        return
      }
      if (route.verb === 'names.reserve') {
        if (!isValidName(body.name)) return send(res, 400, { reason: 'invalid_name' })
        if (body.room !== undefined && !isValidRoom(body.room)) return send(res, 400, { reason: 'invalid_room' })
        reply(await names.reserve(actor, body.name, body.room))
        return
      }
      if (!isValidRoom(body.room)) return send(res, 400, { reason: 'invalid_room' })
      // The caller's own token reads the room (never logged); introspection already accepted it.
      reply(await names.confirm(actor, route.ficha, body.room, bearerToken(req) ?? ''))
    } catch (err) {
      await audit.record({
        sub: actor.sub, verb: route.verb, outcome: 'error',
        ...(route.verb !== 'names.nickname' ? { reason: errorReason(err) } : {}),
      }).catch(() => undefined)
      send(res, 502, { reason: 'names_unavailable' })
    }
  }

  async function handlePeopleMe(service: People, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const verb = 'people.me'
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    try {
      const result = await service.me(actor)
      send(res, result.status, result.body)
    } catch (err) {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  async function handlePeople(
    service: People,
    target: string | null,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const verb = target === null ? 'people.invite' : 'people.remove'
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    const badRequest = async (): Promise<void> => {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error' })
      fail(res, 400, 'bad_request')
    }
    try {
      if (target !== null) {
        // Empty body (as before), or the choice about the person's agents as JSON.
        const raw = await readBody(req)
        const isJson = req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
        const choice = raw === 'too_large' || raw.length === 0 || !isJson ? null : parseChoice(raw)
        if (raw === 'too_large' || (raw.length > 0 && choice === null)) {
          await badRequest()
          return
        }
        const result = await service.removePerson(target, actor, choice ?? undefined)
        send(res, result.status, result.body)
        return
      }
      const raw = await readBody(req)
      if (raw === 'too_large' || req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
        await badRequest()
        return
      }
      const invite = parseInvite(raw)
      if (invite === null) {
        await badRequest()
        return
      }
      const result = await service.invitePerson(invite, actor)
      send(res, result.status, result.body)
    } catch (err) {
      // Falha antes de qualquer escrita (autorização, consulta): nada a reexecutar além da chamada.
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  // ── Admin role: PUT and DELETE /v1/people/:userId/admin, GET /v1/org/access ───
  // Same regime as the people verbs: the caller only from the token, :userId is the target's mxid, an
  // empty body, and 502 when MAS or Synapse is down.
  async function handleAdmins(
    route: { verb: 'org.access' } | { verb: 'people.promote' | 'people.demote'; target: string },
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const { verb } = route
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    try {
      const raw = await readBody(req)
      if (raw === 'too_large' || raw.length > 0) {
        await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error' })
        fail(res, 400, 'bad_request')
        return
      }
      const result =
        route.verb === 'org.access'
          ? await admins.access(actor)
          : route.verb === 'people.promote'
            ? await admins.promote(route.target, actor)
            : await admins.demote(route.target, actor)
      send(res, result.status, result.body)
    } catch (err) {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  // ── Agentes (ADR-086): POST /v1/agents, DELETE /v1/agents/:userId, POST /v1/agents/:userId/reissue ──
  // Mesmo regime de /v1/people: chamador SÓ do token, :userId é o mxid do alvo, 502 com MAS/Synapse fora.
  async function handleAgents(
    service: Agents,
    route:
      | { verb: 'agents.create' }
      | { verb: 'agents.remove' | 'agents.reissue' | 'agents.update'; target: string },
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const { verb } = route
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    const badRequest = async (): Promise<void> => {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error' })
      fail(res, 400, 'bad_request')
    }
    try {
      const raw = await readBody(req)
      if (raw === 'too_large') {
        await badRequest()
        return
      }
      const isJson = req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
      if (route.verb === 'agents.update') {
        const patch = isJson ? parseAgentPatch(raw) : null
        if (patch === null) {
          await badRequest()
          return
        }
        const result = await service.updateAgent(route.target, patch, actor)
        send(res, result.status, result.body)
        return
      }
      if (route.verb !== 'agents.create') {
        if (raw.length > 0) {
          await badRequest()
          return
        }
        const result =
          route.verb === 'agents.remove'
            ? await service.removeAgent(route.target, actor)
            : await service.reissueAgent(route.target, actor)
        send(res, result.status, result.body, result.headers)
        return
      }
      const agent = isJson ? parseAgent(raw) : null
      if (agent === null) {
        await badRequest()
        return
      }
      const result = await service.createAgent(agent.name, agent.color, actor, agent.operator)
      send(res, result.status, result.body)
    } catch (err) {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  // ── ADR-120: transfer (preview and verb), the two reads, and the operator's conversations of an agent
  // (dec. 10: the list and the single exit, both with an empty body). Same regime as the other agent verbs.
  async function handleAgentsAdmin(
    route:
      | { verb: 'org.agents' | 'agents.mine' }
      | { verb: 'agents.transfer'; target: string; preview: string | null }
      | { verb: 'agents.conversations'; target: string }
      | { verb: 'agents.leave'; target: string; conversation: string },
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const { verb } = route
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    const badRequest = async (): Promise<void> => {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error' })
      fail(res, 400, 'bad_request')
    }
    try {
      const raw = await readBody(req)
      if (raw === 'too_large') return await badRequest()
      let result
      if (route.verb === 'agents.conversations' || route.verb === 'agents.leave') {
        if (raw.length > 0) return await badRequest()
        result =
          route.verb === 'agents.conversations'
            ? await agents.conversationsOf(route.target, actor)
            : await agents.leaveConversation(route.target, route.conversation, actor)
      } else if (route.verb !== 'agents.transfer') {
        if (raw.length > 0) return await badRequest()
        result = route.verb === 'org.agents' ? await agents.orgAgents(actor) : await agents.mine(actor)
      } else if (req.method === 'GET') {
        if (raw.length > 0 || route.preview === null || route.preview.length === 0) return await badRequest()
        result = await agents.previewTransfer(route.target, route.preview, actor)
      } else {
        const isJson = req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
        const to = isJson ? parseTransfer(raw) : null
        if (to === null) return await badRequest()
        result = await agents.transferAgent(route.target, to, actor)
      }
      send(res, result.status, result.body)
    } catch (err) {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  // ── ADR-120 dec. 2: PUT /v1/org/policy, admin only. Same regime; 502 when MAS or Synapse is down.
  async function handlePolicy(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const verb = 'org.policy'
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    try {
      const raw = await readBody(req)
      const isJson = req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
      const policy = raw === 'too_large' || !isJson ? null : parsePolicy(raw)
      if (policy === null) {
        await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error' })
        fail(res, 400, 'bad_request')
        return
      }
      const result = await agents.updatePolicy(policy, actor)
      send(res, result.status, result.body)
    } catch (err) {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  async function handleGroup(route: GroupRoute, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { verb } = route
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    let group: string | undefined
    const auditError = (reason?: string): Promise<void> => audit.record({
      sub: actor.sub,
      actor: actor.username,
      verb,
      outcome: 'error',
      ...(group !== undefined && isGroupId(group) ? { group } : {}),
      ...(reason === undefined ? {} : { reason }),
    })
    if ('id' in route) {
      try {
        group = decodeURIComponent(route.id)
      } catch {
        await auditError()
        fail(res, 400, 'bad_request')
        return
      }
    }
    try {
      const raw = await readBody(req, MAX_GROUP_BODY_BYTES)
      const isJson = req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
      const body = raw === 'too_large' || !isJson ? null : parseGroupBody(raw)
      if (body !== null) {
        if (verb === 'org.groups.active') {
          if (Object.keys(body).join(',') === 'active' && typeof body.active === 'boolean') {
            const result = await groups.setActive(group!, body.active, actor)
            send(res, result.status, result.body)
            return
          }
        } else {
          const draft = groupDraft(body)
          if (draft !== null) {
            const result = group === undefined ? await groups.create(draft, actor) : await groups.update(group, draft, actor)
            send(res, result.status, result.body)
            return
          }
        }
      }
      await auditError()
      fail(res, 400, 'bad_request')
    } catch (err) {
      await auditError(errorReason(err))
      fail(res, 502, 'admin_unavailable')
    }
  }

  // ── The organization's name and logo. The two reads are public: no Authorization is read, nothing is
  // introspected or audited, and they answer from the in-memory copy (503 until the boot read lands).
  function handleProfileRead(res: ServerResponse): void {
    const current = profile.current()
    if (current === null) {
      fail(res, 503, 'profile_unavailable')
      return
    }
    send(res, 200, { ...current }, { 'cache-control': 'no-cache' })
  }

  async function handleLogoRead(hash: string, res: ServerResponse): Promise<void> {
    const file = await profile.logo(hash)
    if (file === null) {
      fail(res, 404, 'not_found')
      return
    }
    res.writeHead(200, {
      'content-type': file.contentType,
      'content-length': String(file.bytes.length),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    })
    res.end(file.bytes)
  }

  // POST /v1/org/logo: raw body up to 1 MB, admin only; the admin check runs before the body is read.
  // PUT /v1/org/profile: { name, logo }, admin only; writing the state is the commit. 502 when MAS or
  // Synapse is down, and then nothing changed.
  async function handleProfileWrite(verb: 'org.profile' | 'org.logo', req: IncomingMessage, res: ServerResponse): Promise<void> {
    const actor = await peopleActor(verb, req, res)
    if (actor === null) return
    try {
      if (verb === 'org.logo') {
        const result = await profile.uploadLogo(actor, req.headers['content-type'], () => readBody(req, MAX_LOGO_BYTES))
        send(res, result.status, result.body)
        return
      }
      const raw = await readBody(req)
      const isJson = req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
      const next = raw === 'too_large' || !isJson ? null : parseProfile(raw)
      if (next === null) {
        await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error' })
        fail(res, 400, 'bad_request')
        return
      }
      const result = await profile.save(next, actor)
      send(res, result.status, result.body)
    } catch (err) {
      await audit.record({ sub: actor.sub, actor: actor.username, verb, outcome: 'error', reason: errorReason(err) })
      fail(res, 502, 'admin_unavailable')
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://org.invalid')

    // Liveness: no authentication, no introspection, no audit.
    if (req.method === 'GET' && url.pathname === '/healthz') {
      send(res, 200, { ok: true })
      return
    }

    if (req.method === 'GET' && url.pathname === '/v1/people/me') {
      await handlePeopleMe(people, req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/people') {
      await handlePeople(people, null, req, res)
      return
    }
    const removal = /^\/v1\/people\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'DELETE' && removal) {
      await handlePeople(people, decodeURIComponent(removal[1]!), req, res)
      return
    }

    const role = /^\/v1\/people\/([^/]+)\/admin$/.exec(url.pathname)
    if (role && (req.method === 'PUT' || req.method === 'DELETE')) {
      const target = decodeURIComponent(role[1]!)
      await handleAdmins({ verb: req.method === 'PUT' ? 'people.promote' : 'people.demote', target }, req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/org/access') {
      await handleAdmins({ verb: 'org.access' }, req, res)
      return
    }

    if (url.pathname === '/v1/org/profile' && (req.method === 'GET' || req.method === 'PUT')) {
      if (req.method === 'GET') handleProfileRead(res)
      else await handleProfileWrite('org.profile', req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/org/logo') {
      await handleProfileWrite('org.logo', req, res)
      return
    }
    const logo = /^\/v1\/org\/logo\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && logo) {
      await handleLogoRead(logo[1]!, res)
      return
    }

    if (req.method === 'PUT' && url.pathname === '/v1/org/policy') {
      await handlePolicy(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/org/groups') {
      await handleGroup({ verb: 'org.groups.create' }, req, res)
      return
    }
    const group = /^\/v1\/org\/groups\/([^/]+)(\/active)?$/.exec(url.pathname)
    if (req.method === 'PUT' && group) {
      await handleGroup({ verb: group[2] ? 'org.groups.active' : 'org.groups.update', id: group[1]! }, req, res)
      return
    }
    if (req.method === 'PUT' && url.pathname === '/v1/org/names/nickname') {
      await handleNames({ verb: 'names.nickname' }, req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/org/names/reservations') {
      await handleNames({ verb: 'names.reserve' }, req, res)
      return
    }
    const ficha = /^\/v1\/org\/names\/reservations\/([0-9a-f]{32})(\/confirm)?$/.exec(url.pathname)
    if (ficha && ((req.method === 'POST' && ficha[2]) || (req.method === 'DELETE' && !ficha[2]))) {
      await handleNames({ verb: ficha[2] ? 'names.confirm' : 'names.release', ficha: ficha[1]! }, req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/org/agents') {
      await handleAgentsAdmin({ verb: 'org.agents' }, req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/agents/mine') {
      await handleAgentsAdmin({ verb: 'agents.mine' }, req, res)
      return
    }
    const transfer = /^\/v1\/agents\/([^/]+)\/transfer$/.exec(url.pathname)
    if (transfer && (req.method === 'GET' || req.method === 'POST')) {
      const target = decodeURIComponent(transfer[1]!)
      await handleAgentsAdmin({ verb: 'agents.transfer', target, preview: url.searchParams.get('to') }, req, res)
      return
    }
    // Matched before /v1/agents/:userId; :conversation is the URL-encoded room id.
    const conversations = /^\/v1\/agents\/([^/]+)\/conversations$/.exec(url.pathname)
    if (req.method === 'GET' && conversations) {
      await handleAgentsAdmin({ verb: 'agents.conversations', target: decodeURIComponent(conversations[1]!) }, req, res)
      return
    }
    const conversation = /^\/v1\/agents\/([^/]+)\/conversations\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'DELETE' && conversation) {
      const route = { verb: 'agents.leave' as const, target: decodeURIComponent(conversation[1]!), conversation: decodeURIComponent(conversation[2]!) }
      await handleAgentsAdmin(route, req, res)
      return
    }

    if (req.method === 'POST' && url.pathname === '/v1/agents') {
      await handleAgents(agents, { verb: 'agents.create' }, req, res)
      return
    }
    const one = /^\/v1\/agents\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'DELETE' && one) {
      await handleAgents(agents, { verb: 'agents.remove', target: decodeURIComponent(one[1]!) }, req, res)
      return
    }
    if (req.method === 'PATCH' && one) {
      await handleAgents(agents, { verb: 'agents.update', target: decodeURIComponent(one[1]!) }, req, res)
      return
    }
    const reissue = /^\/v1\/agents\/([^/]+)\/reissue$/.exec(url.pathname)
    if (req.method === 'POST' && reissue) {
      await handleAgents(agents, { verb: 'agents.reissue', target: decodeURIComponent(reissue[1]!) }, req, res)
      return
    }

    fail(res, 404, 'not_found')
  }

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      // Falha inesperada: resposta opaca, log genérico sem request/token/material.
      console.error('org: unhandled request error')
      if (!res.headersSent) fail(res, 500, 'internal')
      else res.end()
    })
  })
}

// ── Entry point: `node --experimental-strip-types src/server.ts` ──────────────────────
// Env: ORG_PORT (0 = ephemeral port), ORG_BIND (default 127.0.0.1), ORG_STORE_DIR (audit.jsonl, exits/ and logo/),
// ORG_INTROSPECTION_URL, ORG_CLIENT_ID, ORG_CLIENT_SECRET, ORG_MAS_ADMIN_URL,
// ORG_MAS_ADMIN_CLIENT_ID, ORG_MAS_ADMIN_CLIENT_SECRET (MAS internal listener and admin client),
// ORG_HS_URL, ORG_SERVER_NAME, ORG_PEOPLE_PROVIDER_ID (homeserver on the internal network, server_name
// and the id of the link's provider), ORG_NAMES_KEY (the name registry's HMAC key, 64 hex), ORG_CUSTODY_USERNAME (optional, default `cofre`). Without the
// admin API the service has no function: every other one is required. Ready = ONE JSON line
// {"listening": port} on stdout.

export function envOrThrow(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`missing env: ${name}`)
  return value
}

// The MAS admin client, the audit, the homeserver and the `system` writer from the ORG_* env: shared
// by the server and the command line (cli.ts).
export function orgBackendFromEnv() {
  const storeDir = envOrThrow('ORG_STORE_DIR')
  const introspectionUrl = envOrThrow('ORG_INTROSPECTION_URL')
  // The admin API lives on the internal listener, which serves no OAuth: the token comes from the
  // introspection host.
  const admin = masAdmin({
    url: envOrThrow('ORG_MAS_ADMIN_URL'),
    tokenUrl: new URL('/oauth2/token', introspectionUrl).href,
    clientId: envOrThrow('ORG_MAS_ADMIN_CLIENT_ID'),
    clientSecret: envOrThrow('ORG_MAS_ADMIN_CLIENT_SECRET'),
  })
  const audit = jsonlAudit(join(storeDir, 'audit.jsonl'))
  const custodyUsername = process.env.ORG_CUSTODY_USERNAME ?? 'cofre'
  // Pessoas e agentes dividem o Synapse e a escrita do `system` (o alias resolve uma vez por boot).
  const synapse = homeserver({ url: envOrThrow('ORG_HS_URL') })
  const serverName = envOrThrow('ORG_SERVER_NAME')
  const org = { synapse, serverName, asSystem: systemWriter({ masAdmin: admin, synapse, serverName }) }
  return { introspectionUrl, admin, audit, custodyUsername, org, storeDir }
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const { introspectionUrl, admin, audit, custodyUsername, org, storeDir } = orgBackendFromEnv()
  // One lock for the verbs that can leave the organization without an admin.
  const serialize = adminLock()
  // The exits job (ADR-120 dec. 5): one file per agent under <store>/exits, resumed below.
  const exits = exitWorker({ dir: join(storeDir, 'exits'), masAdmin: admin, synapse: org.synapse })
  const withPerson = keyedMutex()
  const names = createNames({
    withPerson,
    keys: nameKeys(envOrThrow('ORG_NAMES_KEY')),
    asSystem: org.asSystem,
    synapse: org.synapse,
    admin,
    reader: synapseAdminReader({ url: envOrThrow('ORG_HS_URL') }),
    audit,
    serverName: org.serverName,
    custodyUsername,
  })
  const agents = createAgents({ masAdmin: admin, ...org, audit, names, exits, randomId: randomLocalpart })
  const profile = createProfile({ masAdmin: admin, ...org, audit, storeDir })
  const groups = createGroups({ masAdmin: admin, ...org, audit, names, claimsReady: () => names.claimsReady() })
  const server = createOrgServer({
    introspector: rfc7662Introspector({
      url: introspectionUrl,
      clientId: envOrThrow('ORG_CLIENT_ID'),
      clientSecret: envOrThrow('ORG_CLIENT_SECRET'),
    }),
    audit,
    people: createPeople({
      masAdmin: admin,
      names,
      withPerson,
      ...org,
      audit,
      randomId: randomLocalpart,
      providerId: envOrThrow('ORG_PEOPLE_PROVIDER_ID'),
      custodyUsername,
      serialize,
      agents: agents.cascade,
    }),
    admins: createAdmins({ masAdmin: admin, ...org, audit, serialize, custodyUsername }),
    agents,
    profile,
    groups,
    names,
  })
  // Channel reservations wait for the index. The other name claims also wait for the seed.
  void names.start()
  // Outside the listen path: until it lands, GET /v1/org/profile answers 503 and the read retries.
  void profile.start()
  agents.resumeExits().catch(() => {
    console.error('org: exits not resumed')
  })
  // Best-effort e fora do caminho do listen: MAS ainda subindo não segura o boot, e a próxima
  // reinicialização recolhe o que sobrou.
  admin.reapExpiredSystemSessions().catch(() => {
    console.error('org: expired system sessions not reaped')
  })
  // ORG_BIND: default 127.0.0.1 (host process, units); the compose files set 0.0.0.0.
  server.listen(Number(process.env.ORG_PORT ?? '0'), process.env.ORG_BIND ?? '127.0.0.1', () => {
    console.log(JSON.stringify({ listening: (server.address() as AddressInfo).port }))
  })
  // Orderly shutdown (SIGTERM from compose; stop_grace_period covers the drain), as in the escrow.
  // As PID 1 of the container, without a handler node IGNORES SIGTERM and docker kills it with
  // SIGKILL at the end of the grace period (measured: exit 137). Here server.close() stops accepting
  // connections, closes the idle ones (Caddy's keep-alive) and waits for the requests in flight. Cap
  // SHUTDOWN_CAP_MS < stop_grace_period of the compose files (contract): past it,
  // closeAllConnections() drops what is left and close() resolves. Exit 0 either way: the audit is in
  // O_APPEND and an exits file is rewritten atomically, so a job cut short resumes on the next boot.
  const SHUTDOWN_CAP_MS = 5_000
  let shuttingDown = false
  function shutdown(signal: string): void {
    if (shuttingDown) return
    shuttingDown = true
    console.log(JSON.stringify({ evt: 'shutdown', signal }))
    const cap = setTimeout(() => {
      console.log(JSON.stringify({ evt: 'shutdown-cap', capMs: SHUTDOWN_CAP_MS }))
      server.closeAllConnections()
    }, SHUTDOWN_CAP_MS)
    server.close(() => {
      clearTimeout(cap)
      process.exit(0)
    })
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}
