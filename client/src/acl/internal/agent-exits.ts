// ADR-120 (Proposto) dec. 8 and 9 — the client's reader of agent exits (PLANO-ADMIN §8.13, M1, M2, P7). An exit
// is the agent's own `m.room.member` with `membership: 'leave'` and the `io.tayet.exit` field, written by the
// org service as the agent. This module keeps, per conversation, the exits seen on every page of the main
// timeline that answers and on the live tail; the ACL resolves the person against #all at read time.
// Pure: no SDK object, no id leaves through anything but the record handed to the ACL.

export const EXIT_FIELD = 'io.tayet.exit'

export type ExitCode = 'transfer' | 'removal' | 'operator'
const CODES: ReadonlySet<string> = new Set<ExitCode>(['transfer', 'removal', 'operator'])

// The parts of a membership event this reader looks at, taken out of the SDK event by the caller.
export interface MemberEventView {
  id: string | undefined
  type: string
  sender: string | undefined
  stateKey: string | undefined
  ts: number
  content: Record<string, unknown>
  prevContent: Record<string, unknown>
}

export interface ExitRecord {
  id: string
  at: number
  agent: string
  // The agent's name in the conversation, from the event's own previous content (M2).
  name: string
  code: ExitCode
  // The raw id the field carries; the ACL shows it only when it is the agent's current operator (S4).
  person?: string
}

// The exit, or undefined when the event does not draw a line: someone else's kick (S3), not an agent, not a
// leave, an unknown code (W2), an agent that was not in the conversation, such as a refused invite (P7), or an
// event without the agent's name in its previous content (M2).
export function exitRecordOf(ev: MemberEventView, isAgent: (mxid: string) => boolean): ExitRecord | undefined {
  if (ev.type !== 'm.room.member' || ev.id === undefined || ev.sender === undefined) return undefined
  if (ev.sender !== ev.stateKey || !isAgent(ev.sender)) return undefined
  if (ev.content.membership !== 'leave' || ev.prevContent.membership !== 'join') return undefined
  const field = ev.content[EXIT_FIELD]
  if (typeof field !== 'object' || field === null) return undefined
  const { code, person } = field as { code?: unknown; person?: unknown }
  if (typeof code !== 'string' || !CODES.has(code)) return undefined
  const name = ev.prevContent.displayname
  if (typeof name !== 'string' || name.trim().length === 0) return undefined
  return {
    id: ev.id,
    at: ev.ts,
    agent: ev.sender,
    name: name.trim(),
    code: code as ExitCode,
    ...(typeof person === 'string' && person.length > 0 && code !== 'removal' && { person }),
  }
}

// The exits per conversation, by event id. Cleared on disconnect.
export class AgentExitStore {
  private readonly byRoom = new Map<string, Map<string, ExitRecord>>()

  // Whether the record is new for the conversation.
  note(roomId: string, record: ExitRecord): boolean {
    let room = this.byRoom.get(roomId)
    if (!room) {
      room = new Map()
      this.byRoom.set(roomId, room)
    }
    if (room.has(record.id)) return false
    room.set(record.id, record)
    return true
  }

  // The conversation's exits in time order.
  list(roomId: string): ExitRecord[] {
    return [...(this.byRoom.get(roomId)?.values() ?? [])].sort((a, b) => a.at - b.at)
  }

  // The conversations holding an exit of this agent.
  roomsWith(agent: string): string[] {
    const out: string[] = []
    for (const [roomId, room] of this.byRoom) {
      for (const record of room.values()) {
        if (record.agent === agent) {
          out.push(roomId)
          break
        }
      }
    }
    return out
  }

  clear(): void {
    this.byRoom.clear()
  }
}
