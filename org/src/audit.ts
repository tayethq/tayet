// Auditoria append-only (ADR-017 / PLANO §3.6): uma linha JSONL por acesso — sujeito,
// verbo, desfecho, timestamp. Formato deliberadamente burro: é o insumo do SIEM
// prometido no ADR-014. NUNCA material de segredo, NUNCA token.

import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface AuditEntry {
  sub?: string // ausente no 401 (não há sujeito autenticado)
  // 'people.*': ADR-083, sobre terceiros, com `actor` e `target`
  verb:
    | 'people.me'
    | 'people.invite'
    | 'people.invite.partial'
    | 'people.invite.compensated'
    | 'people.remove'
    | 'agents.create' // ADR-086: mesmo regime de people.*, nunca o token nem o id da sessão
    | 'agents.create.compensated'
    | 'agents.remove'
    | 'agents.reissue'
    | 'agents.update' // nome e cor (fatia 3); nunca o nome nem o token
    | 'org.access' // the admins and without-access read; never the lists
    | 'people.promote' // admin role, with `actor` and `target`
    | 'people.demote'
    | 'agents.transfer' // ADR-120 dec. 3, with `to`; the exits in the background have no line per room
    | 'org.agents' // ADR-120 dec. 11: the admin's read; never the counts
    | 'agents.mine' // ADR-120 dec. 11: the operator's read
    | 'org.policy' // ADR-120 dec. 14: the admin writes the agent-creation policy, with `policy`
    | 'agents.conversations' // ADR-120 dec. 10: the operator's read; never a conversation, name or member
    | 'agents.leave' // ADR-120 dec. 10: the operator takes the agent out of one conversation; never which
    | 'org.profile' // the admin saves the organization's name and logo, with `fields`; never the name or hash
    | 'org.logo' // the admin uploads logo bytes; never the hash
    | 'org.groups.create'
    | 'org.groups.update'
    | 'org.groups.active'
    | 'names.reserve' // the name registry; never the name, the ficha or the room
    | 'names.confirm'
    | 'names.release'
    | 'names.nickname'
    | 'names.load' // boot: the index read from the organization room, with `count`
    | 'names.seed' // boot: the seed, with `seed` (numbers only)
  outcome:
    | 'created'
    | 'conflict'
    | 'ok'
    | 'not_found'
    | 'unauthorized'
    | 'error'
    | 'exists'
    | 'forbidden'
    | 'removed' // desfechos de people (ADR-083) — aditivos
    | 'bad_target'
    | 'completed'
    | 'reissued' // ADR-086 dec. 8 — aditivo
    | 'updated' // agents.update — aditivo
    | 'rate_limited' // agents.reissue self ≤ 1/60 s (ADR-087 dec. 9) — aditivo
    | 'promoted' // people.promote / people.demote; `unchanged` when the flag already held
    | 'demoted'
    | 'unchanged'
    | 'transferred' // agents.transfer
    | 'left' // agents.leave
  // Só em people.*: username de quem chamou, mxid do alvo. Nunca o email.
  actor?: string
  target?: string
  group?: string // Well-formed group id only.
  kind?: 'member' | 'guest' | 'agent'
  step?: string // passo em que a operação parou
  completed?: string[] // passos que um reconvite completou
  by?: 'admin' | 'self' | 'operator' // agents.reissue, update and remove: who asked (operator: ADR-120 dec. 7, 6 and 15)
  operator?: string // agents.create: the operator's mxid, only when it is not the caller (ADR-120 dec. 1)
  policy?: 'members' | 'admins' // org.policy: the value written
  to?: string // agents.transfer and people.remove with `transfer`: the new operator's mxid
  agents?: 'remove' | 'transfer' // people.remove: the choice about the person's agents (ADR-120 dec. 4)
  count?: number // people.remove: how many agents the choice reached
  concurrent?: true // agents.reissue/transfer: a chamada esperou a trava do agente (ADR-087 dec. 9, K4)
  fields?: string[] // agents.update and org.profile: which fields changed (never the values)
  failed?: number // Name registry entries that could not be released.
  seed?: { rooms: number; written: number; failed: number; duplicates: Record<string, number>; sessions: number }
  reason?: string // por que falhou (errorReason); nunca email, token ou corpo de resposta
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>
}

export function jsonlAudit(file: string): AuditLog {
  // Simetria com o fileStore (store.ts): o diretório de destino é garantido na
  // construção (mkdir recursivo) e await-ado no primeiro record. Sem isto, o caminho
  // audit-only — o 401, que audita ANTES de qualquer toque no store (server.ts) —
  // estoura ENOENT contra um storeDir frio e vira 500 opaco. Achado do dogfood D3
  // (§8.ter). NÃO é mudança de contrato (ADR-017 intocado).
  const ready = mkdir(dirname(file), { recursive: true })
  return {
    async record(entry) {
      await ready
      // appendFile abre com O_APPEND; escritas pequenas são atômicas — offsets só crescem.
      await appendFile(file, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`)
    },
  }
}

// O motivo de uma falha para a auditoria. O fetch do Node diz só "fetch failed": o que distingue o
// serviço fora do ar está em `cause`.
export function errorReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const code = err instanceof Error ? (err.cause as { code?: unknown } | undefined)?.code : undefined
  return (typeof code === 'string' ? `${message}: ${code}` : message).slice(0, 200)
}
