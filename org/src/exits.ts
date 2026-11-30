// O trabalho de saídas com motivo (ADR-120 dec. 5, 6 e 8; PLANO-ADMIN §8.12, K1, K2 e K4). Depois que a
// transferência ou a remoção já mudou o acesso (credencial morta, operador trocado ou lápide), o agente
// sai de cada sala restante pelo PUT do próprio m.room.member com `io.tayet.exit`, e só então, na
// remoção, a conta é desativada.
// - K1: um arquivo por agente em `<store>/exits/<localpart>.json`, escrito por tmp + rename e
//   regravado a cada saída. O `org` o retoma quando sobe e o apaga no fim.
// - K2: 429 espera o `retry_after_ms` + 250 ms; 5xx, rede ou MAS repetem com backoff exponencial até
//   60 s, sem limite de tentativas enquanto o arquivo existir; 403 ou 404 numa sala contam como saída
//   feita. Vencida a sessão curta (401), cunha outra; cada sessão cunhada é revogada.
// - Nenhuma linha de audit por sala, e nada de token, id de sessão ou sala em log.

import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorReason } from './audit.ts'
import type { AgentAdmin, PeopleAdmin, SystemSession } from './mas-admin.ts'
import type { OrgHomeserver } from './synapse.ts'

// `operator` is the code of the operator's single exit (dec. 10, PLANO-ADMIN 2c-1): written straight by
// agents.ts, never through a job file here.
export type ExitCode = 'transfer' | 'removal' | 'operator'

export interface ExitJob {
  agent: string // mxid do agente
  userId: string // id da conta no MAS
  code: ExitCode
  person?: string // mxid: o novo operador (`transfer`) ou quem tirou (`operator`)
  rooms: string[] // salas em `join` de que ainda falta sair
  invites: string[] // convites pendentes ainda por recusar
  final: 'deactivate' | 'none'
}

export interface ExitWorker {
  write(job: ExitJob): Promise<void>
  discard(agent: string): Promise<void>
  // Whether the agent's file exists: exits work in progress (the operator's single exit answers 409).
  busy(agent: string): Promise<boolean>
  // Corre até o fim: nunca rejeita. Apaga o arquivo ao terminar.
  run(job: ExitJob): Promise<void>
  pending(): Promise<ExitJob[]>
}

// A verb stopped at `step` (the 502 `partial` names it); the message is the cause's errorReason.
export class StepError extends Error {
  readonly step: string
  constructor(step: string, cause: unknown) {
    super(errorReason(cause))
    this.name = 'StepError'
    this.step = step
  }
}

const SESSION_TTL_S = 60
const RETRY_MARGIN_MS = 250
const BACKOFF_START_MS = 1_000
const BACKOFF_CAP_MS = 60_000

const localpartOf = (mxid: string): string => mxid.slice(1, mxid.indexOf(':'))

function isJob(v: unknown): v is ExitJob {
  if (typeof v !== 'object' || v === null) return false
  const j = v as Record<string, unknown>
  const strings = (a: unknown): boolean => Array.isArray(a) && a.every((x) => typeof x === 'string')
  return (
    typeof j.agent === 'string' &&
    typeof j.userId === 'string' &&
    (j.code === 'transfer' || j.code === 'removal' || j.code === 'operator') &&
    (j.person === undefined || typeof j.person === 'string') &&
    strings(j.rooms) &&
    strings(j.invites) &&
    (j.final === 'deactivate' || j.final === 'none')
  )
}

export function exitWorker(deps: {
  dir: string // `<ORG_STORE_DIR>/exits`
  masAdmin: Pick<PeopleAdmin, 'deactivate' | 'findUserByUsername' | 'revokeSession'> & Pick<AgentAdmin, 'mintAgentProfileSession'>
  synapse: Pick<OrgHomeserver, 'leaveWithExit'>
  sleep?: (ms: number) => Promise<void>
}): ExitWorker {
  const { dir, masAdmin, synapse } = deps
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const fileOf = (agent: string): string => join(dir, `${localpartOf(agent)}.json`)
  const ready = mkdir(dir, { recursive: true })

  async function write(job: ExitJob): Promise<void> {
    await ready
    const file = fileOf(job.agent)
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(job))
    await rename(tmp, file)
  }

  async function discard(agent: string): Promise<void> {
    await rm(fileOf(agent), { force: true })
  }

  // Uma operação que só pode terminar: repete com backoff exponencial até dar certo.
  async function untilDone(op: () => Promise<void>): Promise<void> {
    let backoff = BACKOFF_START_MS
    for (;;) {
      try {
        return await op()
      } catch {
        await sleep(backoff)
        backoff = Math.min(backoff * 2, BACKOFF_CAP_MS)
      }
    }
  }

  // A conta já desativada saiu de toda sala pela própria desativação: não há mais de onde sair.
  async function gone(job: ExitJob): Promise<boolean> {
    const user = await masAdmin.findUserByUsername(localpartOf(job.agent))
    return user === null || user.deactivated
  }

  async function leaveAll(job: ExitJob): Promise<void> {
    const exit = { code: job.code, ...(job.person !== undefined ? { person: job.person } : {}) }
    const queue: Array<{ list: 'rooms' | 'invites'; room: string }> = [
      ...job.rooms.map((room) => ({ list: 'rooms' as const, room })),
      ...job.invites.map((room) => ({ list: 'invites' as const, room })),
    ]
    let session: SystemSession | undefined
    let used = false // a sessão atual já fez alguma saída
    let backoff = BACKOFF_START_MS
    const fail = async (): Promise<void> => {
      await sleep(backoff)
      backoff = Math.min(backoff * 2, BACKOFF_CAP_MS)
    }
    const drop = async (): Promise<void> => {
      if (session !== undefined) await masAdmin.revokeSession(session.id).catch(() => undefined)
      session = undefined
    }
    try {
      while (queue.length > 0) {
        const { list, room } = queue[0]!
        try {
          if (session === undefined) {
            try {
              session = await masAdmin.mintAgentProfileSession(job.userId, SESSION_TTL_S)
              used = false
            } catch (err) {
              if (await gone(job).catch(() => false)) return
              throw err
            }
          }
          const outcome = await synapse.leaveWithExit(session.token, room, job.agent, exit)
          if (outcome.ok || outcome.status === 403 || outcome.status === 404) {
            queue.shift()
            job[list] = job[list].filter((r) => r !== room)
            await write(job)
            used = true
            backoff = BACKOFF_START_MS
          } else if (outcome.status === 429) {
            await sleep((outcome.retryAfterMs ?? 0) + RETRY_MARGIN_MS)
          } else if (outcome.status === 401) {
            // Sessão vencida: outra. Uma recém-cunhada que já volta 401 não gira em laço.
            const fresh = !used
            await drop()
            if (fresh) await fail()
          } else {
            await fail()
          }
        } catch {
          await fail()
        }
      }
    } finally {
      await drop()
    }
  }

  return {
    write,
    discard,
    busy: (agent) => access(fileOf(agent)).then(
      () => true,
      () => false,
    ),

    async run(job) {
      await leaveAll(job)
      if (job.final === 'deactivate') {
        await untilDone(async () => {
          const user = await masAdmin.findUserByUsername(localpartOf(job.agent))
          if (user !== null && !user.deactivated) await masAdmin.deactivate(job.userId, { skipErase: true })
        })
      }
      await untilDone(() => discard(job.agent))
    },

    async pending() {
      await ready
      const jobs: ExitJob[] = []
      for (const name of await readdir(dir)) {
        if (!name.endsWith('.json')) continue
        try {
          const parsed: unknown = JSON.parse(await readFile(join(dir, name), 'utf8'))
          if (isJob(parsed)) jobs.push(parsed)
          else console.error('org: unreadable exits file skipped')
        } catch {
          console.error('org: unreadable exits file skipped')
        }
      }
      return jobs
    },
  }
}
