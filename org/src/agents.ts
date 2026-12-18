// Provisionamento de agentes (ADR-086): o admin da org cria, remove e reemite a credencial de um
// agente. Lógica sem HTTP de entrada, no molde do people.ts: MAS, Synapse e auditoria são injetados.
// - Identidade (dec. 1): localpart `a-<12 base32>`, reservado a este caminho; sem email, sem vínculo,
//   sem senha. O display name nasce com a conta.
// - #all (dec. 3): o `system` grava `{ kind: 'agent', name, operator, color }` e NÃO convida o agente.
// - Cor (dec. 1): uma das 10 do manifesto (`account-access.md` §11.1), escolhida na criação (default
//   `areia`) e trocada pelo admin ou pelo operador atual (PATCH; ADR-120 dec. 15). Renomear segue a colisão da criação, excluindo o próprio
//   agente, e acompanha o displayname da conta por uma sessão curta do próprio agente (dec. 7
//   escopada): mint com TTL, PUT do displayname, revoke SÓ dessa sessão — a credencial em uso fica.
// - Credencial (dec. 7): personal session com device e sem expiração, devolvida UMA vez no 201;
//   nem o token nem o id da sessão são persistidos (a revogação lista por ator) nem auditados.
// - Remoção e reissue (dec. 8): revoke → deactivate → lápide; reissue = revoke → mint, nessa ordem
//   (kill→mint do F8, ADR-069 dec. 7).
// - Serialização (ADR-087 dec. 9): reissue, PATCH e remove do MESMO agente rodam um de cada vez (mutex
//   em memória por mxid); depois do mint o reissue revoga toda sessão ativa do agente menos a recém-
//   cunhada, e o self-reissue vale no máximo 1 a cada 60 s (429 `reissue_too_soon`). Mutex e contador
//   são do processo: o escrow roda como UM processo; vários processos exigiriam lock compartilhado
//   (ex.: no store ou no MAS), e o varrido pós-mint é o que ainda segura "uma sessão" nesse cenário.
// - ADR-120 (Proposto; PLANO-ADMIN §8.12): transferência (dec. 3), remoção com saídas antes do
//   `deactivate` (dec. 6), reissue também pelo operador atual (dec. 7) e as leituras de conversas e
//   órfãos (dec. 11). O que muda o acesso acontece na requisição; as saídas com motivo rodam depois,
//   pelo trabalho de exits.ts, ainda dentro da trava do agente (K4): uma requisição nova sobre o mesmo
//   agente espera o trabalho em curso.
// - ADR-120 dec. 1 e 2 (Proposto; PLANO-ADMIN §8.15): o membro cria os próprios agentes quando a
//   política em #all é `members`; só o admin passa outra pessoa como `operator`, e então nenhuma
//   sessão é cunhada (o agente nasce precisando de credencial). Quem vai operar passa pelo canOperate
//   antes da política: convidado e pendente recebem sempre 409 `not_member`.
// - ADR-120 dec. 6, 10 and 15 (Proposto; PLANO-ADMIN 2c-1): the current operator edits and removes
//   their own agent, as the admin does (`by` in the audit), reads the agent's conversations and takes
//   it out of one, a single exit with `operator` that answers in the request. Only the operator reads
//   or leaves; the policy plays no part in any of these verbs.

import { randomInt } from 'node:crypto'
import { errorReason, type AuditLog } from './audit.ts'
import { normalizeName, type NameClaims } from './names.ts'
import { StepError, type ExitJob, type ExitWorker } from './exits.ts'
import { readPolicy, writePolicy, type AgentPolicy } from './policy.ts'
import { AGENT_LOCALPART, type AgentAdmin, type MasUser, type PeopleAdmin, type RoleAdmin, type SystemSession } from './mas-admin.ts'
import {
  isTombstone,
  memberKey,
  ORG_MEMBER_EVENT,
  recordedKindOf,
  systemWriter,
  type Actor,
  type AsSystem,
  type PeopleResult,
} from './people.ts'
import type { OrgHomeserver } from './synapse.ts'

// As 10 cores do avatar de agente (ADR-086 dec. 1; account-access.md §11.1). O nome é o token
// `color-agent-<cor>-*` do client.
export const AGENT_COLORS = ['areia', 'petroleo', 'turquesa', 'salvia', 'ocre', 'argila', 'barro', 'malva', 'ardosia', 'grafite'] as const
export type AgentColor = (typeof AGENT_COLORS)[number]
export const DEFAULT_AGENT_COLOR: AgentColor = 'areia'
export const isAgentColor = (v: unknown): v is AgentColor => typeof v === 'string' && (AGENT_COLORS as readonly string[]).includes(v)

export interface AgentPatch {
  name?: string
  color?: AgentColor
}

export interface Agents {
  // `operator` é o mxid de quem vai operar; ausente ou igual ao de quem chama, é quem chama.
  createAgent(name: string, color: AgentColor, actor: Actor, operator?: string): Promise<PeopleResult>
  // ADR-120 dec. 2: só admin; grava a política em #all pelo `system`. Lança com MAS ou Synapse fora.
  updatePolicy(agents: AgentPolicy, actor: Actor): Promise<PeopleResult>
  // Admin ou operador atual; `kind` e `operator` intocáveis.
  updateAgent(target: string, patch: AgentPatch, actor: Actor): Promise<PeopleResult>
  // `target` é o mxid do agente, como em DELETE /v1/people.
  removeAgent(target: string, actor: Actor): Promise<PeopleResult>
  reissueAgent(target: string, actor: Actor): Promise<PeopleResult>
  // ADR-120 dec. 3: só admin. `to` é o mxid do novo operador.
  previewTransfer(target: string, to: string, actor: Actor): Promise<PeopleResult>
  transferAgent(target: string, to: string, actor: Actor): Promise<PeopleResult>
  // ADR-120 dec. 11 (K5).
  orgAgents(actor: Actor): Promise<PeopleResult>
  mine(actor: Actor): Promise<PeopleResult>
  // ADR-120 dec. 10: only the current operator. `conversation` is the room id.
  conversationsOf(target: string, actor: Actor): Promise<PeopleResult>
  leaveConversation(target: string, conversation: string, actor: Actor): Promise<PeopleResult>
  // Retoma, no boot, cada trabalho de saídas deixado no volume.
  resumeExits(): Promise<void>
  // O que a remoção de pessoa faz com os agentes dela (dec. 4). Sem checagem de chamador nem audit
  // próprio: quem chama é o removePerson, já como admin e dentro da trava de admins.
  cascade: AgentCascade
}

export interface AgentCascade {
  // Os agentes vivos em #all operados pela conta.
  operatedBy(username: string): Promise<string[]>
  // Se o mxid pode operar agente: membro vivo da organização, que entrou em #all.
  canOperate(mxid: string): Promise<boolean>
  // Mudam o acesso e devolvem; as saídas seguem no trabalho. Lançam com o passo em `step`.
  transfer(agent: string, to: string): Promise<void>
  remove(agent: string): Promise<void>
}

const DEVICE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const DEVICE_LENGTH = 10

// 10 caracteres [A-Z0-9], sem viés (randomInt rejeita a sobra).
export function randomDeviceId(): string {
  return Array.from({ length: DEVICE_LENGTH }, () => DEVICE_ALPHABET[randomInt(DEVICE_ALPHABET.length)]).join('')
}

// Name collision (dec. 6): the registry's rule (names.ts); case, accent, hyphen and white space do not tell apart.
export { normalizeName }

const FORBIDDEN: PeopleResult = { status: 403, body: { error: 'forbidden' } }
const NOT_AGENT: PeopleResult = { status: 400, body: { error: 'not_agent' } }
const NOT_FOUND: PeopleResult = { status: 404, body: { error: 'not_found' } }
const PROFILE_SESSION_TTL_S = 60
export const SELF_REISSUE_INTERVAL_MS = 60_000
// S6: a contagem de conversas fica em memória por agente durante 10 minutos.
export const CONVERSATIONS_TTL_MS = 10 * 60_000
const MEMBERSHIP_EVENT = 'm.room.member'
const RESUME_BACKOFF_CAP_MS = 60_000
// The conversation marker (ADR-116; `shared` has the same constant, which this package does not import)
// and the authored room name, both with an empty state key.
const CONVERSATION_EVENT = 'io.tayet.conversation'
const ROOM_NAME_EVENT = 'm.room.name'
// ADR-120 dec. 10: at most 4 rooms read at once; at most 10 member names per unnamed conversation; one
// more try after a 429 asking for up to 5 s.
const ROOM_READS_IN_FLIGHT = 4
const MEMBERS_SHOWN = 10
const LEAVE_RETRY_MAX_MS = 5_000
const LEAVE_RETRY_MARGIN_MS = 250

type ConversationKind = 'direct' | 'group' | 'channel'
// Only the exact marker values classify; absent, malformed or any other value is a channel.
const conversationKindOf = (marker: Record<string, unknown> | null): ConversationKind =>
  marker?.kind === 'direct' ? 'direct' : marker?.kind === 'group' ? 'group' : 'channel'

// `fn` over `items`, at most `limit` at a time. After the first failure no item starts, and the call
// rejects with it once the ones in flight settle.
async function inBatches<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  let failed = false
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++
      try {
        out[i] = await fn(items[i]!)
      } catch (err) {
        failed = true
        throw err
      }
    }
  })
  const settled = await Promise.allSettled(lanes)
  const rejected = settled.find((r) => r.status === 'rejected')
  if (rejected !== undefined) throw rejected.reason
  return out
}

// Mutex por chave: cada chamada espera a anterior da mesma chave. `waited` diz se houve espera (o
// audit marca `concurrent`). A cauda nunca rejeita (é a cadeia dos `release`), e a chave sai do mapa
// quando a última chamada termina.
export function keyedMutex(): <T>(key: string, fn: (waited: boolean) => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<void>>()
  return async (key, fn) => {
    const prev = tails.get(key)
    let release!: () => void
    const mine = new Promise<void>((r) => (release = r))
    const tail = (prev ?? Promise.resolve()).then(() => mine)
    tails.set(key, tail)
    try {
      if (prev !== undefined) await prev
      return await fn(prev !== undefined)
    } finally {
      release()
      if (tails.get(key) === tail) tails.delete(key)
    }
  }
}

export function createAgents(deps: {
  masAdmin: PeopleAdmin & AgentAdmin & Pick<RoleAdmin, 'listActiveUsers'>
  synapse: OrgHomeserver
  audit: AuditLog
  names: NameClaims
  exits: ExitWorker
  randomId: () => string
  randomDevice?: () => string
  serverName: string
  asSystem?: AsSystem
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}): Agents {
  const { masAdmin, synapse, audit, names, randomId, serverName, exits } = deps
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const exclusive = keyedMutex()
  // Último self-reissue concluído por agente (mxid → epoch ms). Só o self conta; admin não é limitado.
  const lastSelfReissue = new Map<string, number>()
  const randomDevice = deps.randomDevice ?? randomDeviceId
  const asSystem = deps.asSystem ?? systemWriter(deps)
  const mxidOf = (username: string): string => `@${username}:${serverName}`

  // O localpart do alvo, se for um mxid de agente deste servidor.
  function agentLocalpart(target: string): string | null {
    const m = /^@([^:]+):(.+)$/.exec(target)
    return m !== null && m[2] === serverName && AGENT_LOCALPART.test(m[1]!) ? m[1]! : null
  }

  // A trava do agente (K4) com resposta antecipada: `body` muda o acesso e devolve o valor; a
  // promessa resolve com ele e o trabalho de saídas, se houver, roda em seguida ainda dentro da trava.
  function locked<T>(target: string, body: (waited: boolean) => Promise<{ value: T; job?: ExitJob }>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      exclusive(target, async (waited) => {
        let out: { value: T; job?: ExitJob }
        try {
          out = await body(waited)
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)))
          return
        }
        resolve(out.value)
        if (out.job === undefined) return
        await exits.run(out.job)
        // Uma leitura no meio das saídas guardaria uma contagem que já não vale.
        invalidate(target)
      }).catch(() => undefined)
    })
  }

  // O evento de #all de cada chave, numa leitura só.
  async function orgMembers(): Promise<Map<string, Record<string, unknown>>> {
    const events = await asSystem((token, roomId) => synapse.stateOfType(token, roomId, ORG_MEMBER_EVENT))
    return new Map(events.map((e) => [e.stateKey, e.content]))
  }

  const liveAgent = (content: Record<string, unknown> | undefined): content is Record<string, unknown> =>
    content !== undefined && !isTombstone(content) && recordedKindOf(content) === 'agent'

  const operatorOfRecord = (content: Record<string, unknown>): string | null =>
    typeof content.operator === 'string' && /^[^:@\s]+$/.test(content.operator) ? content.operator : null

  // Quem pode operar agente (dec. 1 e 3): `kind: member` vivo em #all, em `join` em #all e com a conta
  // ativa no MAS. Convidado, pendente, agente, desativado, travado e lápide não podem.
  async function canOperate(mxid: string): Promise<boolean> {
    const m = /^@([^:]+):(.+)$/.exec(mxid)
    if (m === null || m[2] !== serverName || AGENT_LOCALPART.test(m[1]!)) return false
    const user = await masAdmin.findUserByUsername(m[1]!)
    if (user === null || user.deactivated || user.locked) return false
    return asSystem(async (token, roomId) => {
      const record = await synapse.getState(token, roomId, ORG_MEMBER_EVENT, memberKey(mxid))
      if (recordedKindOf(record) !== 'member' || isTombstone(record)) return false
      return (await synapse.getState(token, roomId, MEMBERSHIP_EVENT, mxid))?.membership === 'join'
    })
  }

  // As salas do agente lidas com uma sessão curta dele, revogada ao fim (G9, S5). Com `to`, separa as
  // salas em que `to` está em `join` (ficam) das outras (saem); convite pendente de `to` não conta.
  async function survey(user: MasUser, to?: string): Promise<{ stays: string[]; leaves: string[]; invites: string[] }> {
    const session = await masAdmin.mintAgentProfileSession(user.id, PROFILE_SESSION_TTL_S)
    try {
      const rooms = await synapse.joinedRooms(session.token)
      const invites = await synapse.pendingInvites(session.token)
      const stays: string[] = []
      const leaves: string[] = []
      for (const room of rooms) {
        const stay = to !== undefined && (await synapse.joinedMembers(session.token, room)).includes(to)
        ;(stay ? stays : leaves).push(room)
      }
      counts.set(mxidOf(user.username), { n: rooms.length, at: now() })
      return { stays, leaves, invites }
    } finally {
      await masAdmin.revokeSession(session.id).catch(() => undefined)
    }
  }

  // S6: a contagem guardada por 10 minutos; transferência, remoção e saída a apagam.
  const counts = new Map<string, { n: number; at: number }>()
  // The count's generation per agent (PLANO-ADMIN §8.22, completing §8.19 X9): every change that drops the count
  // also bumps it. A read keeps its number only if the generation it saw before asking Synapse still holds, so no
  // read in flight stores a count that a change already invalidated (it runs outside the agent's lock, K4).
  const generations = new Map<string, number>()
  function invalidate(key: string): void {
    counts.delete(key)
    generations.set(key, (generations.get(key) ?? 0) + 1)
  }
  async function conversations(user: MasUser): Promise<number> {
    const key = mxidOf(user.username)
    const hit = counts.get(key)
    if (hit !== undefined && now() - hit.at < CONVERSATIONS_TTL_MS) return hit.n
    const generation = generations.get(key) ?? 0
    const session = await masAdmin.mintAgentProfileSession(user.id, PROFILE_SESSION_TTL_S)
    try {
      const n = (await synapse.joinedRooms(session.token)).length
      if ((generations.get(key) ?? 0) === generation) counts.set(key, { n, at: now() })
      return n
    } finally {
      await masAdmin.revokeSession(session.id).catch(() => undefined)
    }
  }

  // K3: as listas e o arquivo antes de qualquer mudança; depois a credencial morre e o operador troca.
  // Falhou depois do arquivo: o arquivo sai e a chamada se repete inteira.
  async function commitTransfer(user: MasUser, target: string, to: string): Promise<{ stays: number; leaves: number; job?: ExitJob }> {
    let step = 'survey'
    let job: ExitJob | undefined
    try {
      const { stays, leaves, invites } = user.deactivated ? { stays: [], leaves: [], invites: [] } : await survey(user, to)
      if (!user.deactivated) {
        job = { agent: target, userId: user.id, code: 'transfer', person: to, rooms: leaves, invites, final: 'none' }
        step = 'exits'
        await exits.write(job)
      }
      step = 'session'
      await masAdmin.revokeAgentSessions(user.id)
      step = 'org'
      const key = memberKey(target)
      await asSystem(async (token, roomId) => {
        const current = (await synapse.getState(token, roomId, ORG_MEMBER_EVENT, key)) ?? {}
        await synapse.putState(token, roomId, ORG_MEMBER_EVENT, key, { ...current, kind: 'agent', operator: to.slice(1, to.indexOf(':')) })
      })
      invalidate(target)
      return { stays: stays.length, leaves: leaves.length, ...(job !== undefined ? { job } : {}) }
    } catch (err) {
      if (job !== undefined) await exits.discard(target).catch(() => undefined)
      throw new StepError(step, err)
    }
  }

  // Dec. 6: revoke, lápide, saídas com `removal` e só então o `deactivate` (no trabalho). Conta já
  // desativada não está em sala nenhuma: revoke e lápide bastam.
  async function commitRemoval(user: MasUser, target: string): Promise<ExitJob | undefined> {
    let step = 'survey'
    let job: ExitJob | undefined
    try {
      if (!user.deactivated) {
        const { leaves, invites } = await survey(user)
        job = { agent: target, userId: user.id, code: 'removal', rooms: leaves, invites, final: 'deactivate' }
        step = 'exits'
        await exits.write(job)
      }
      step = 'session'
      await masAdmin.revokeAgentSessions(user.id)
      step = 'org'
      await asSystem((token, roomId) =>
        synapse.putState(token, roomId, ORG_MEMBER_EVENT, memberKey(target), { removed: true, kind: 'agent' }),
      )
      invalidate(target)
      return job
    } catch (err) {
      if (job !== undefined) await exits.discard(target).catch(() => undefined)
      throw new StepError(step, err)
    }
  }

  // Retomada no boot: o trabalho só segue se a escrita que o confirmou está em #all (o operador novo,
  // na transferência; a lápide, na remoção). Sem ela, a requisição não concluiu: o arquivo sai.
  async function resume(job: ExitJob): Promise<void> {
    let backoff = 1_000
    for (;;) {
      try {
        const record = await asSystem((token, roomId) => synapse.getState(token, roomId, ORG_MEMBER_EVENT, memberKey(job.agent)))
        const committed =
          job.code === 'removal'
            ? isTombstone(record)
            : job.code === 'transfer'
              ? liveAgent(record ?? undefined) && job.person !== undefined && operatorOfRecord(record!) === job.person.slice(1, job.person.indexOf(':'))
              : liveAgent(record ?? undefined)
        if (!committed) return await exits.discard(job.agent)
        await exits.run(job)
        invalidate(job.agent)
        return
      } catch {
        await sleep(backoff)
        backoff = Math.min(backoff * 2, RESUME_BACKOFF_CAP_MS)
      }
    }
  }

  // Alvo e destino de uma transferência, comuns à prévia e ao verbo: a recusa pronta, ou a conta.
  async function transferGuard(
    target: string,
    to: string,
    entry: { sub: string; actor: string; verb: 'agents.transfer'; target: string },
    actor: Actor,
  ): Promise<{ refused: PeopleResult } | { user: MasUser }> {
    if (!(await masAdmin.isAdmin(actor.username))) {
      await audit.record({ ...entry, outcome: 'forbidden' })
      return { refused: FORBIDDEN }
    }
    const localpart = agentLocalpart(target)
    if (localpart === null) {
      await audit.record({ ...entry, outcome: 'bad_target', reason: 'not_agent' })
      return { refused: NOT_AGENT }
    }
    const user = await masAdmin.findUserByUsername(localpart)
    const record = user === null || user.deactivated ? undefined : (await orgMembers()).get(memberKey(target))
    if (user === null || !liveAgent(record)) {
      await audit.record({ ...entry, outcome: 'not_found' })
      return { refused: NOT_FOUND }
    }
    if (!(await canOperate(to))) {
      await audit.record({ ...entry, outcome: 'conflict', reason: 'not_member' })
      return { refused: { status: 409, body: { reason: 'not_member', userId: to } } }
    }
    if (operatorOfRecord(record) === to.slice(1, to.indexOf(':'))) {
      await audit.record({ ...entry, outcome: 'conflict', reason: 'same_operator' })
      return { refused: { status: 409, body: { reason: 'same_operator' } } }
    }
    return { user }
  }

  // PATCH and DELETE of an agent (ADR-120 dec. 6 and 15): the admin, else the current operator in #all,
  // in the reissue's order (an admin who also operates counts as `admin`); anyone else, null.
  async function authorize(target: string, actor: Actor): Promise<'admin' | 'operator' | null> {
    if (await masAdmin.isAdmin(actor.username)) return 'admin'
    return agentLocalpart(target) !== null && (await operatorOfAgent(target)) === actor.username ? 'operator' : null
  }

  // The current operator's agent account (ADR-120 dec. 10), or null: not an agent, absent, a tombstone,
  // deactivated, or operated by someone else. The caller answers the same 403 for all of them.
  async function operatedAgent(target: string, actor: Actor): Promise<MasUser | null> {
    const localpart = agentLocalpart(target)
    if (localpart === null || (await operatorOfAgent(target)) !== actor.username) return null
    const user = await masAdmin.findUserByUsername(localpart)
    return user === null || user.deactivated ? null : user
  }

  // #all in one read: its room id (never listed as a conversation, dec. 10) and every record.
  const orgSnapshot = (): Promise<{ orgRoom: string; members: Map<string, Record<string, unknown>> }> =>
    asSystem(async (token, roomId) => ({
      orgRoom: roomId,
      members: new Map((await synapse.stateOfType(token, roomId, ORG_MEMBER_EVENT)).map((e) => [e.stateKey, e.content])),
    }))

  return {
    async createAgent(name, color, actor, operator) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'agents.create' as const }
      const isAdmin = await masAdmin.isAdmin(actor.username)
      const self = mxidOf(actor.username)
      const op = operator === undefined || operator === self ? self : operator
      const forOther = op !== self ? { operator: op } : {}
      // Só o admin escolhe outra pessoa como operador.
      if (!isAdmin && op !== self) {
        await audit.record({ ...entry, ...forOther, outcome: 'forbidden' })
        return FORBIDDEN
      }
      // A regra da transferência, antes da política: convidado e pendente recebem sempre o 409.
      if (!(await canOperate(op))) {
        await audit.record({ ...entry, ...forOther, outcome: 'conflict', reason: 'not_member' })
        return { status: 409, body: { reason: 'not_member', userId: op } }
      }
      // Leitura que falha lança: 502 no servidor, nada criado.
      if (!isAdmin && (await readPolicy({ synapse, asSystem })) === 'admins') {
        await audit.record({ ...entry, outcome: 'forbidden', reason: 'policy' })
        return { status: 403, body: { error: 'forbidden', reason: 'policy' } }
      }

      const username = `a-${randomId()}`
      const target = mxidOf(username)
      let claimed = false
      let userId: string | undefined
      let step = 'names'
      try {
        const claim = await names.claimUnique('agent', name, target)
        if (claim === 'in_use') {
          await audit.record({ ...entry, ...forOther, outcome: 'conflict', reason: 'name_taken' })
          return { status: 409, body: { reason: 'name_taken' } }
        }
        if (claim === 'unavailable') return { status: 503, body: { reason: 'names_unavailable' } }
        claimed = claim === 'claimed'
        step = 'user'
        const user = await masAdmin.createUser(username, name)
        userId = user.id
        step = 'org'
        const key = memberKey(target)
        await asSystem((token, roomId) =>
          synapse.putState(token, roomId, ORG_MEMBER_EVENT, key, { kind: 'agent', name, operator: op.slice(1, op.indexOf(':')), color }),
        )
        // Outra pessoa opera: nenhuma sessão; ela pede a credencial pelo reissue (dec. 7).
        if (op !== self) {
          await audit.record({ ...entry, ...forOther, outcome: 'created', target, kind: 'agent' })
          return { status: 201, body: { userId: target, name, color } }
        }
        step = 'session'
        const deviceId = randomDevice()
        const session = await masAdmin.mintAgentSession(user.id, deviceId)
        await audit.record({ ...entry, outcome: 'created', target, kind: 'agent' })
        return { status: 201, body: { userId: target, name, color, token: session.token, deviceId } }
      } catch (err) {
        // Conta sem credencial não serve a ninguém e um retry criaria outra: desfaz (como o P2 no
        // email). Best-effort, uma tentativa; a lápide guarda o `kind` mesmo que o evento não exista.
        if (userId === undefined) {
          if (claimed) await names.releaseName(name, target)
        } else {
          await masAdmin
            .deactivate(userId, { skipErase: true })
            .then(() =>
              asSystem((token, roomId) =>
                synapse.putState(token, roomId, ORG_MEMBER_EVENT, memberKey(target), { removed: true, kind: 'agent' }),
              ),
            )
            .then(
              async () => {
                if (claimed) await names.releaseName(name, target)
                await audit.record({ ...entry, ...forOther, verb: 'agents.create.compensated', outcome: 'removed', target })
              },
              () => undefined, // Se a conta ou o registro sobreviver, o nome continua reservado.
            )
        }
        await audit.record({
          ...entry,
          ...forOther,
          outcome: 'error',
          step,
          reason: errorReason(err),
          ...(userId !== undefined ? { target } : {}),
        })
        return { status: 502, body: { error: 'partial', step } }
      }
    },

    async updatePolicy(agents, actor) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'org.policy' as const }
      if (!(await masAdmin.isAdmin(actor.username))) {
        await audit.record({ ...entry, outcome: 'forbidden' })
        return FORBIDDEN
      }
      await writePolicy({ synapse, asSystem }, agents)
      await audit.record({ ...entry, outcome: 'updated', policy: agents })
      return { status: 200, body: { agents } }
    },

    updateAgent(target, patch, actor) {
      return exclusive(target, () => update(target, patch, actor))
    },

    removeAgent(target, actor) {
      return remove(target, actor)
    },

    reissueAgent(target, actor) {
      return exclusive(target, (waited) => reissue(target, actor, waited))
    },

    async previewTransfer(target, to, actor) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'agents.transfer' as const, target }
      const guard = await transferGuard(target, to, entry, actor)
      if ('refused' in guard) return guard.refused
      try {
        const { stays, leaves } = await survey(guard.user, to)
        return { status: 200, body: { stays: stays.length, leaves: leaves.length } }
      } catch (err) {
        await audit.record({ ...entry, outcome: 'error', step: 'survey', reason: errorReason(err) })
        return { status: 502, body: { error: 'partial', step: 'survey' } }
      }
    },

    transferAgent(target, to, actor) {
      return locked(target, async (waited) => {
        const entry = {
          sub: actor.sub,
          actor: actor.username,
          verb: 'agents.transfer' as const,
          target,
          ...(waited ? { concurrent: true as const } : {}),
        }
        const guard = await transferGuard(target, to, entry, actor)
        if ('refused' in guard) return { value: guard.refused }
        try {
          const { stays, leaves, job } = await commitTransfer(guard.user, target, to)
          await audit.record({ ...entry, outcome: 'transferred', kind: 'agent', to })
          return { value: { status: 200, body: { stays, leaves } }, ...(job !== undefined ? { job } : {}) }
        } catch (err) {
          const step = err instanceof StepError ? err.step : 'unknown'
          await audit.record({ ...entry, outcome: 'error', step, reason: errorReason(err) })
          return { value: { status: 502, body: { error: 'partial', step } } }
        }
      })
    },

    async orgAgents(actor) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'org.agents' as const }
      if (!(await masAdmin.isAdmin(actor.username))) {
        await audit.record({ ...entry, outcome: 'forbidden' })
        return FORBIDDEN
      }
      const members = await orgMembers()
      const active = new Map((await masAdmin.listActiveUsers()).map((u) => [u.username, u]))
      const agents: Array<{ userId: string; conversations: number; orphan: boolean }> = []
      for (const [key, record] of members) {
        const user = active.get(key.slice(0, key.indexOf(':')))
        if (!liveAgent(record) || user === undefined || !AGENT_LOCALPART.test(user.username)) continue
        // Órfão (dec. 11): o operador desativado, travado ou ausente no MAS, ou em lápide em #all.
        const operator = operatorOfRecord(record)
        const orphan =
          operator === null || !active.has(operator) || isTombstone(members.get(memberKey(mxidOf(operator))))
        agents.push({ userId: mxidOf(user.username), conversations: await conversations(user), orphan })
      }
      await audit.record({ ...entry, outcome: 'ok' })
      return { status: 200, body: { agents: agents.sort((a, b) => a.userId.localeCompare(b.userId)) } }
    },

    async mine(actor) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'agents.mine' as const }
      const agents: Array<{ userId: string; conversations: number; needsCredential: boolean }> = []
      for (const [key, record] of await orgMembers()) {
        if (!liveAgent(record) || operatorOfRecord(record) !== actor.username) continue
        const user = await masAdmin.findUserByUsername(key.slice(0, key.indexOf(':')))
        if (user === null || user.deactivated || !AGENT_LOCALPART.test(user.username)) continue
        agents.push({
          userId: mxidOf(user.username),
          conversations: await conversations(user),
          needsCredential: !(await masAdmin.hasAgentCredential(user.id)),
        })
      }
      await audit.record({ ...entry, outcome: 'ok' })
      return { status: 200, body: { agents: agents.sort((a, b) => a.userId.localeCompare(b.userId)) } }
    },

    async conversationsOf(target, actor) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'agents.conversations' as const, target }
      const user = await operatedAgent(target, actor)
      if (user === null) {
        await audit.record({ ...entry, outcome: 'forbidden' })
        return FORBIDDEN
      }
      const { orgRoom, members } = await orgSnapshot()
      // A member is named only through a live record in #all (person or agent), never the agent itself.
      const nameOf = (mxid: string): string | null => {
        const record = members.get(memberKey(mxid))
        return mxid === target || record === undefined || isTombstone(record) || typeof record.name !== 'string' ? null : record.name
      }
      const session = await masAdmin.mintAgentProfileSession(user.id, PROFILE_SESSION_TTL_S)
      try {
        const rooms = (await synapse.joinedRooms(session.token)).filter((r) => r !== orgRoom).sort()
        const conversations = await inBatches(rooms, ROOM_READS_IN_FLIGHT, async (id) => {
          const kind = conversationKindOf(await synapse.getState(session.token, id, CONVERSATION_EVENT, ''))
          const name = (await synapse.getState(session.token, id, ROOM_NAME_EVENT, ''))?.name
          if (typeof name === 'string' && name !== '') return { id, kind, name }
          const named = (await synapse.joinedMembers(session.token, id))
            .flatMap((userId) => {
              const n = nameOf(userId)
              return n === null ? [] : [{ userId, name: n }]
            })
            .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId))
          const others = named.length - MEMBERS_SHOWN
          return { id, kind, members: named.slice(0, MEMBERS_SHOWN), ...(others > 0 ? { others } : {}) }
        })
        await audit.record({ ...entry, outcome: 'ok' })
        return { status: 200, body: { conversations } }
      } finally {
        await masAdmin.revokeSession(session.id).catch(() => undefined)
      }
    },

    async leaveConversation(target, conversation, actor) {
      const entry = { sub: actor.sub, actor: actor.username, verb: 'agents.leave' as const, target }
      const forbidden = async (): Promise<PeopleResult> => {
        await audit.record({ ...entry, outcome: 'forbidden' })
        return FORBIDDEN
      }
      if ((await operatedAgent(target, actor)) === null) return forbidden()
      // Exits in progress answer at once, without waiting for the agent's lock.
      if (await exits.busy(target)) {
        await audit.record({ ...entry, outcome: 'conflict', reason: 'busy' })
        return { status: 409, body: { reason: 'busy' } }
      }
      return exclusive(target, async () => {
        // Re-read under the lock: a transfer or removal that ran first changed the operator.
        const user = await operatedAgent(target, actor)
        if (user === null) return forbidden()
        const { orgRoom } = await orgSnapshot()
        const partial = async (step: string, err: unknown): Promise<PeopleResult> => {
          await audit.record({ ...entry, outcome: 'error', step, reason: errorReason(err) })
          return { status: 502, body: { error: 'partial', step } }
        }
        let session: SystemSession
        try {
          session = await masAdmin.mintAgentProfileSession(user.id, PROFILE_SESSION_TTL_S)
        } catch (err) {
          return partial('session', err)
        }
        try {
          // A pending invite is not being in the conversation; #all is never one.
          if (conversation === orgRoom || !(await synapse.joinedRooms(session.token)).includes(conversation)) {
            await audit.record({ ...entry, outcome: 'not_found' })
            return NOT_FOUND
          }
          // Invalidated before the exit and again after it, whatever the outcome (PLANO-ADMIN §8.19 X9, §8.22): a
          // read that began before the exit, or began and ended inside it, stores no stale count, even when the exit
          // holds on Synapse with its answer lost.
          invalidate(target)
          try {
            const exit = { code: 'operator', person: mxidOf(actor.username) }
            let outcome = await synapse.leaveWithExit(session.token, conversation, target, exit)
            if (!outcome.ok && outcome.status === 429 && (outcome.retryAfterMs ?? Infinity) <= LEAVE_RETRY_MAX_MS) {
              await sleep(outcome.retryAfterMs! + LEAVE_RETRY_MARGIN_MS)
              outcome = await synapse.leaveWithExit(session.token, conversation, target, exit)
            }
            if (!outcome.ok) return await partial('leave', new Error(`leave: ${outcome.status}`))
            await audit.record({ ...entry, outcome: 'left' })
            return { status: 200, body: { left: true } }
          } finally {
            invalidate(target)
          }
        } catch (err) {
          return partial('leave', err)
        } finally {
          await masAdmin.revokeSession(session.id).catch(() => undefined)
        }
      })
    },

    async resumeExits() {
      for (const job of await exits.pending()) void exclusive(job.agent, () => resume(job)).catch(() => undefined)
    },

    cascade: {
      async operatedBy(username) {
        const out: string[] = []
        for (const [key, record] of await orgMembers()) {
          if (liveAgent(record) && operatorOfRecord(record) === username) out.push(`@${key}`)
        }
        return out.sort()
      },
      canOperate,
      transfer: (agent, to) =>
        locked(agent, async () => {
          const user = await masAdmin.findUserByUsername(agent.slice(1, agent.indexOf(':')))
          if (user === null) throw new StepError('agents', new Error('agent account missing'))
          const { job } = await commitTransfer(user, agent, to)
          return { value: undefined, ...(job !== undefined ? { job } : {}) }
        }),
      remove: (agent) =>
        locked(agent, async () => {
          const user = await masAdmin.findUserByUsername(agent.slice(1, agent.indexOf(':')))
          if (user === null) throw new StepError('agents', new Error('agent account missing'))
          const job = await commitRemoval(user, agent)
          return { value: undefined, ...(job !== undefined ? { job } : {}) }
        }),
    },
  }

  async function update(target: string, patch: AgentPatch, actor: Actor): Promise<PeopleResult> {
    const fields = Object.keys(patch).sort()
    const base = { sub: actor.sub, actor: actor.username, verb: 'agents.update' as const, target }
    const by = await authorize(target, actor)
    if (by === null) {
      await audit.record({ ...base, outcome: 'forbidden' })
      return FORBIDDEN
    }
    const entry = { ...base, by }
    const localpart = agentLocalpart(target)
    if (localpart === null) {
      await audit.record({ ...entry, outcome: 'bad_target', reason: 'not_agent' })
      return NOT_AGENT
    }
    const user = await masAdmin.findUserByUsername(localpart)
    if (user === null || user.deactivated) {
      await audit.record({ ...entry, outcome: 'not_found' })
      return NOT_FOUND
    }

    const key = memberKey(target)
    let step = 'org'
    let claimed = false
    try {
      const verdict = await asSystem(async (token, roomId) => {
        const own = await synapse.getState(token, roomId, ORG_MEMBER_EVENT, key)
        if (own === null || isTombstone(own) || recordedKindOf(own) !== 'agent') return 'not_found'
        if (patch.name !== undefined && (typeof own.name !== 'string' || normalizeName(patch.name) !== normalizeName(own.name))) {
          step = 'names'
          const claim = await names.claimUnique('agent', patch.name, target)
          if (claim === 'in_use' || claim === 'unavailable') return claim
          claimed = claim === 'claimed'
          step = 'org'
        }
        // `kind` e `operator` vêm do gravado: o PATCH só alcança nome e cor.
        const next = {
          ...own,
          kind: 'agent',
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          color: patch.color ?? (isAgentColor(own.color) ? own.color : DEFAULT_AGENT_COLOR),
        }
        await synapse.putState(token, roomId, ORG_MEMBER_EVENT, key, next)
        return 'ok' as const
      })
      if (verdict === 'not_found') {
        await audit.record({ ...entry, outcome: 'not_found' })
        return NOT_FOUND
      }
      if (verdict === 'in_use') {
        await audit.record({ ...entry, outcome: 'conflict', reason: 'name_taken' })
        return { status: 409, body: { reason: 'name_taken' } }
      }
      if (verdict === 'unavailable') return { status: 503, body: { reason: 'names_unavailable' } }
      if (patch.name !== undefined) {
        // O displayname é da conta do agente: só uma sessão dele o escreve. Sessão curta, revogada
        // pelo id; nunca revokeAgentSessions, que derrubaria a credencial em uso. Sempre escreve (mesmo
        // nome igual ao gravado): um PATCH que parou aqui (502 displayname) conclui ao repetir.
        step = 'displayname'
        await names.releaseOthers(target, patch.name)
        const session = await masAdmin.mintAgentProfileSession(user.id, PROFILE_SESSION_TTL_S)
        try {
          await synapse.setDisplayName(session.token, target, patch.name)
        } finally {
          await masAdmin.revokeSession(session.id).catch(() => undefined)
        }
      }
    } catch (err) {
      if (claimed && step === 'org' && patch.name !== undefined) await names.releaseName(patch.name, target)
      await audit.record({ ...entry, outcome: 'error', step, reason: errorReason(err) })
      return { status: 502, body: { error: 'partial', step } }
    }
    await audit.record({ ...entry, outcome: 'updated', kind: 'agent', fields })
    return { status: 200, body: { userId: target, ...patch } }
  }

  function remove(target: string, actor: Actor): Promise<PeopleResult> {
    return locked(target, async () => {
      const base = { sub: actor.sub, actor: actor.username, verb: 'agents.remove' as const, target }
      const by = await authorize(target, actor)
      if (by === null) {
        await audit.record({ ...base, outcome: 'forbidden' })
        return { value: FORBIDDEN }
      }
      const entry = { ...base, by }
      const localpart = agentLocalpart(target)
      if (localpart === null) {
        await audit.record({ ...entry, outcome: 'bad_target', reason: 'not_agent' })
        return { value: NOT_AGENT }
      }
      const user = await masAdmin.findUserByUsername(localpart)
      if (user === null) {
        await audit.record({ ...entry, outcome: 'not_found' })
        return { value: NOT_FOUND }
      }
      try {
        const job = await commitRemoval(user, target)
        await audit.record({ ...entry, outcome: 'removed', kind: 'agent' })
        return { value: { status: 200, body: { removed: true } }, ...(job !== undefined ? { job } : {}) }
      } catch (err) {
        const step = err instanceof StepError ? err.step : 'unknown'
        await audit.record({ ...entry, outcome: 'error', step, reason: errorReason(err) })
        return { value: { status: 502, body: { error: 'partial', step } } }
      }
    })
  }

  async function operatorOfAgent(target: string): Promise<string | null> {
    const record = await asSystem((token, roomId) => synapse.getState(token, roomId, ORG_MEMBER_EVENT, memberKey(target)))
    return liveAgent(record ?? undefined) ? operatorOfRecord(record!) : null
  }

  async function reissue(target: string, actor: Actor, waited: boolean): Promise<PeopleResult> {
    const entry = {
      sub: actor.sub,
      actor: actor.username,
      verb: 'agents.reissue' as const,
      target,
      ...(waited ? { concurrent: true as const } : {}),
    }
    const localpart = agentLocalpart(target)
    // Self = o token do próprio agente (introspecção: username === localpart do alvo). Fora isso, o
    // admin ou o operador atual em #all (ADR-120 dec. 7).
    let by: 'self' | 'admin' | 'operator'
    if (localpart !== null && actor.username === localpart) by = 'self'
    else if (await masAdmin.isAdmin(actor.username)) by = 'admin'
    else if (localpart !== null && (await operatorOfAgent(target)) === actor.username) by = 'operator'
    else {
      await audit.record({ ...entry, outcome: 'forbidden' })
      return FORBIDDEN
    }
    if (localpart === null) {
      await audit.record({ ...entry, outcome: 'bad_target', by, reason: 'not_agent' })
      return NOT_AGENT
    }
    // ≤ 1 self-reissue por agente a cada 60 s. Dentro do mutex: a chamada concorrente com o mesmo
    // token vê o reissue que acabou de concluir e para aqui, sem cunhar uma segunda sessão.
    if (by === 'self') {
      const last = lastSelfReissue.get(target)
      const wait = last === undefined ? 0 : last + SELF_REISSUE_INTERVAL_MS - now()
      if (wait > 0) {
        await audit.record({ ...entry, outcome: 'rate_limited', by, reason: 'reissue_too_soon' })
        return {
          status: 429,
          body: { error: 'reissue_too_soon' },
          headers: { 'Retry-After': String(Math.ceil(wait / 1000)) },
        }
      }
    }
    const user = await masAdmin.findUserByUsername(localpart)
    if (user === null || user.deactivated) {
      await audit.record({ ...entry, outcome: 'not_found', by })
      return NOT_FOUND
    }

    // kill→mint: o device antigo morre antes de o novo existir. Falhar no mint deixa o agente sem
    // credencial (nunca com duas); reexecutar o reissue conclui. Depois do mint, o varrido revoga
    // toda sessão ativa do agente menos a nova: o que outro caminho cunhou entre o kill e o mint não
    // sobrevive. Se o varrido falhar, a nova também cai (best-effort): ninguém a recebeu.
    let step = 'session'
    try {
      await masAdmin.revokeAgentSessions(user.id)
      step = 'mint'
      const deviceId = randomDevice()
      const session = await masAdmin.mintAgentSession(user.id, deviceId)
      step = 'sweep'
      try {
        await masAdmin.revokeAgentSessions(user.id, { except: session.id })
      } catch (err) {
        await masAdmin.revokeSession(session.id).catch(() => undefined)
        throw err
      }
      if (by === 'self') lastSelfReissue.set(target, now())
      await audit.record({ ...entry, outcome: 'reissued', by })
      return { status: 201, body: { token: session.token, deviceId } }
    } catch (err) {
      await audit.record({ ...entry, outcome: 'error', by, step, reason: errorReason(err) })
      return { status: 502, body: { error: 'partial', step } }
    }
  }
}
