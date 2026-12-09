import type { ChannelId } from '@tayet/shared'
import type { SectionId, Sections } from '../types'

export const SECTIONS_KEY = 'io.tayet.sections'
const DEADLINE_MS = 15_000

type Section = Sections['collapsed'][number]
type StoredSections = {
  v: 1
  sections: Array<{ id: string; name: string }>
  conversations: Record<string, string>
  collapsed: string[]
}

const empty = (): StoredSections => ({ v: 1, sections: [], conversations: {}, collapsed: [] })
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parse(value: unknown): StoredSections {
  if (!object(value) || value.v !== 1 ||
      !Array.isArray(value.sections) ||
      !value.sections.every((entry: unknown) => object(entry) && typeof entry.id === 'string' && entry.id.length > 0 && typeof entry.name === 'string') ||
      !object(value.conversations) || !Object.values(value.conversations).every((id) => typeof id === 'string') ||
      !Array.isArray(value.collapsed) || !value.collapsed.every((id) => typeof id === 'string')) return empty()
  return value as StoredSections
}

const reserved = (id: string) => id === 'channels' || id === 'direct'

function personalSections(content: StoredSections): Sections['sections'] {
  const seen = new Set<string>()
  return content.sections.flatMap(({ id, name }) => {
    if (reserved(id) || seen.has(id)) return []
    seen.add(id)
    return [{ id: id as SectionId, name }]
  })
}

function samePlacement(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const entries = Object.entries(a)
  return entries.length === Object.keys(b).length && entries.every(([key, id]) => Object.hasOwn(b, key) && b[key] === id)
}

function sameArray<T>(a: readonly T[], b: readonly T[], equal: (x: T, y: T) => boolean): boolean {
  return a.length === b.length && a.every((value, i) => equal(value, b[i]!))
}

const sameId = (a: string, b: string) => a === b

interface Dependencies {
  write: (content: StoredSections, signal: AbortSignal) => Promise<unknown>
  joined: (room: string) => boolean
  channelId: (room: string) => ChannelId
  emit: (sections: Sections) => void
}

interface Gesture {
  deadline: number
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class SectionStore {
  private synced: unknown
  private local: StoredSections | undefined
  private pending: Gesture[] = []
  private inFlight: AbortController | undefined
  private epoch = 0
  private echoWhilePending = false
  private lastPortrait: Sections = { sections: [], placement: {}, collapsed: [] }

  constructor(private readonly deps: Dependencies) {}

  private current(): StoredSections {
    return this.local ?? parse(this.synced)
  }

  private portrait(): Sections {
    const content = this.current()
    const sections = personalSections(content)
    const ids = new Set<string>(sections.map(({ id }) => id))
    const placement = Object.fromEntries(
      Object.entries(content.conversations).flatMap(([room, id]) =>
        ids.has(id) ? [[this.deps.channelId(room), id as SectionId]] : [],
      ),
    )
    const collapsed = content.collapsed.filter((id): id is Section => reserved(id) || ids.has(id))
    for (const section of sections) Object.freeze(section)
    return Object.freeze({
      sections: Object.freeze(sections),
      placement: Object.freeze(placement),
      collapsed: Object.freeze(collapsed),
    })
  }

  get(): Sections {
    return (this.lastPortrait = this.portrait())
  }

  async create(input: string, room?: string): Promise<SectionId> {
    const deadline = Date.now() + DEADLINE_MS
    const current = this.current()
    const name = input.trim()
    const length = [...name].length
    if (length < 1 || length > 40) throw new Error('invalid section name')
    if (personalSections(current).some((section) => section.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('section name already used')
    }
    if (room !== undefined && !this.deps.joined(room)) throw new Error('conversation not found')
    const id = crypto.randomUUID() as SectionId
    await this.gesture(deadline, current, {
      ...current,
      sections: [...current.sections, { id, name }],
      conversations: room === undefined ? current.conversations : { ...current.conversations, [room]: id },
    })
    return id
  }

  async move(room: string, to: SectionId | null): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS
    const current = this.current()
    if (!this.deps.joined(room)) throw new Error('conversation not found')
    if (to !== null && !personalSections(current).some(({ id }) => id === to)) throw new Error('section not found')
    const conversations = to === null ? { ...current.conversations } : { ...current.conversations, [room]: to }
    if (to === null) delete conversations[room]
    return this.gesture(deadline, current, { ...current, conversations })
  }

  async setCollapsed(section: Section, collapsed: boolean): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS
    const current = this.current()
    if (!reserved(section) && !personalSections(current).some(({ id }) => id === section)) throw new Error('section not found')
    let ids = current.collapsed
    if (!collapsed) ids = ids.filter((id) => id !== section)
    else if (!ids.includes(section)) ids = [...ids, section]
    return this.gesture(deadline, current, { ...current, collapsed: ids })
  }

  async rename(section: SectionId, input: string): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS
    const current = this.current()
    const personal = personalSections(current)
    const existing = personal.find(({ id }) => id === section)
    if (!existing) throw new Error('section not found')
    const name = input.trim()
    if (name === existing.name) return
    const length = [...name].length
    if (length < 1 || length > 40) throw new Error('invalid section name')
    if (personal.some(({ id, name: other }) => id !== section && other.toLowerCase() === name.toLowerCase())) {
      throw new Error('section name already used')
    }
    const sections = current.sections.map((entry) => entry.id === section ? { ...entry, name } : entry)
    return this.gesture(deadline, current, { ...current, sections })
  }

  async remove(section: SectionId): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS
    const current = this.current()
    if (!personalSections(current).some(({ id }) => id === section)) throw new Error('section not found')
    return this.gesture(deadline, current, {
      ...current,
      sections: current.sections.filter(({ id }) => id !== section),
      conversations: Object.fromEntries(Object.entries(current.conversations).filter(([, id]) => id !== section)),
      collapsed: current.collapsed.filter((id) => id !== section),
    })
  }

  async reorder(section: SectionId, direction: 'up' | 'down'): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS
    const current = this.current()
    const personal = personalSections(current)
    const at = personal.findIndex(({ id }) => id === section)
    if (at === -1) throw new Error('section not found')
    const neighbour = personal[at + (direction === 'up' ? -1 : 1)]
    if (!neighbour) return
    const moving = current.sections.filter(({ id }) => id === section)
    const remaining = current.sections.filter(({ id }) => id !== section)
    const beside = remaining.findIndex(({ id }) => id === neighbour.id) + (direction === 'down' ? 1 : 0)
    const sections = [...remaining.slice(0, beside), ...moving, ...remaining.slice(beside)]
    return this.gesture(deadline, current, { ...current, sections })
  }

  private async gesture(deadline: number, before: StoredSections, next: StoredSections): Promise<void> {
    next.conversations = Object.fromEntries(Object.entries(next.conversations).filter(([room]) => this.deps.joined(room)))
    if (next.sections === before.sections && samePlacement(next.conversations, before.conversations) &&
        sameArray(next.collapsed, before.collapsed, sameId)) return

    this.local = next
    // Register before notifying subscribers, so a synchronous read or gesture sees the same queue.
    const settled = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), Math.max(0, deadline - Date.now()))
      this.pending.push({ deadline, resolve, reject, timer })
    })
    try {
      this.publish()
    } finally {
      void this.pump()
    }
    return settled
  }

  private async pump(): Promise<void> {
    const first = this.pending[0]
    if (this.inFlight || !first || !this.local) return
    if (Date.now() >= first.deadline) {
      this.fail()
      return
    }
    const epoch = this.epoch
    const sent = this.pending.length
    const request = new AbortController()
    this.inFlight = request
    // A gesture's own timer aborts the request even if it started in the queue. Race the abort
    // against the response because cancellation in the transport may end before body consumption.
    const ended = new Promise<never>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(new Error('section write ended')), { once: true })
    })
    try {
      await Promise.race([this.deps.write(this.local, request.signal), ended])
    } catch {
      if (epoch === this.epoch) this.fail()
      return
    }
    if (epoch !== this.epoch) return
    for (const gesture of this.pending.splice(0, sent)) {
      clearTimeout(gesture.timer)
      gesture.resolve()
    }
    this.inFlight = undefined
    if (this.pending.length === 0 && this.echoWhilePending) {
      this.local = undefined
      this.echoWhilePending = false
      this.publish()
    }
    void this.pump()
  }

  echo(content: unknown): void {
    this.synced = content
    if (this.pending.length || this.inFlight) this.echoWhilePending = true
    else this.local = undefined
    this.publish()
  }

  private clear(error: Error): void {
    this.epoch += 1
    this.inFlight?.abort()
    this.inFlight = undefined
    this.local = undefined
    this.echoWhilePending = false
    for (const gesture of this.pending.splice(0)) {
      clearTimeout(gesture.timer)
      gesture.reject(error)
    }
  }

  private fail(): void {
    this.clear(new Error('section save failed'))
    this.publish()
  }

  reset(): void {
    this.clear(new Error('session ended'))
    this.synced = undefined
    this.lastPortrait = this.portrait()
  }

  private publish(): void {
    const next = this.portrait()
    const last = this.lastPortrait
    if (sameArray(next.sections, last.sections, (a, b) => a.id === b.id && a.name === b.name) &&
        samePlacement(next.placement, last.placement) &&
        sameArray(next.collapsed, last.collapsed, sameId)) return
    this.lastPortrait = next
    this.deps.emit(next)
  }
}
