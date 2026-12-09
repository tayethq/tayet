import { Method, type IPushRule, type MatrixClient } from 'matrix-js-sdk'
import type { AclTelemetry } from '@tayet/shared'

// ADR-117 dec. 2: for each direct conversation and each group the person is in, a room rule (`room` kind, id = the
// room) with the action `notify` and the marker `io.tayet.push`, whose value is the conversation's kind. The push
// service sends only what carries the marker (or the server's mention highlight); the default rules stay, so the
// count is untouched (ADR-068 D1).
//
// A muted conversation's room rule is the mute rule instead, one action only, the marker `io.tayet.mute`
// with the value `true` (no `notify`, no `io.tayet.push`). A room rule with neither marker is somebody else's: the
// background writes never read it as ours, overwrite it or delete it; muting is the person's choice and writes over
// whatever rule the room has.
//
// Background writes: the sweep (once per connection) and the check of one room decide from the SDK's cached
// rules whether a room is worth a turn. At its turn the room's membership and kind are read again and the account's
// rule set is read from the server, the room's rule taken from it; only then is the write decided. Nothing local remembers a background write.
//
// Gestures: mute and unmute run ahead of the waiting background rooms and wait only for the request in
// flight. One request at a time, each with a deadline. A 429 ends the background writes until the next connection;
// a gesture is still tried. A background failure is signalled without any id and swallowed.

export const PUSH_TWEAK = 'io.tayet.push'
export const MUTE_TWEAK = 'io.tayet.mute'
export const RULE_DEADLINE_MS = 15_000
export type ConversationTag = 'direct' | 'group'

export type RuleWrite = { op: 'put'; roomId: string; actions: IPushRule['actions'] } | { op: 'delete'; roomId: string }

// A room rule, cached or answered by the server.
export type RoomRule = { kind: 'mute' } | { kind: 'push'; value: unknown } | { kind: 'foreign' } | { kind: 'none' }

// What the room is to the session at this moment.
export interface RoomFacts {
  joined: boolean
  tag: ConversationTag | undefined
}

function tweakOf(rule: Pick<IPushRule, 'actions'>, name: string): { value: unknown } | undefined {
  for (const a of rule.actions as unknown[]) {
    const tweak = a as { set_tweak?: unknown; value?: unknown } | null
    if (typeof tweak === 'object' && tweak !== null && tweak.set_tweak === name) return { value: tweak.value }
  }
  return undefined
}

// Undefined for a mute rule: a keeper that knows only this marker leaves the mute rule alone.
export function markOf(rule: Pick<IPushRule, 'actions'>): { marked: true; value: unknown } | undefined {
  const t = tweakOf(rule, PUSH_TWEAK)
  return t ? { marked: true, value: t.value } : undefined
}

export function readRule(rule: Pick<IPushRule, 'actions'> | undefined): RoomRule {
  if (!rule || !Array.isArray(rule.actions)) return rule ? { kind: 'foreign' } : { kind: 'none' }
  if (tweakOf(rule, MUTE_TWEAK)) return { kind: 'mute' }
  const mark = markOf(rule)
  return mark ? { kind: 'push', value: mark.value } : { kind: 'foreign' }
}

export function ruleActions(tag: ConversationTag): IPushRule['actions'] {
  // The SDK types the tweak name as a closed enum; the marker is ours (ADR-117 dec. 2).
  return ['notify', { set_tweak: PUSH_TWEAK, value: tag }] as unknown as IPushRule['actions']
}

export function muteActions(): IPushRule['actions'] {
  return [{ set_tweak: MUTE_TWEAK, value: true }] as unknown as IPushRule['actions']
}

// The background decision for one room: from the room's facts and its rule, the write or none.
export function decide(roomId: string, facts: RoomFacts, rule: RoomRule): RuleWrite | undefined {
  if (rule.kind === 'foreign') return undefined
  if (!facts.joined) return rule.kind === 'none' ? undefined : { op: 'delete', roomId }
  if (rule.kind === 'mute') return undefined
  if (facts.tag === undefined) return rule.kind === 'push' ? { op: 'delete', roomId } : undefined
  if (rule.kind === 'push' && rule.value === facts.tag) return undefined
  return { op: 'put', roomId, actions: ruleActions(facts.tag) }
}

export type PushRulesClient = Pick<MatrixClient, 'http' | 'pushRules'>

function statusOf(e: unknown): unknown {
  return (e as { httpStatus?: unknown } | null)?.httpStatus
}

function isRateLimited(e: unknown): boolean {
  const err = e as { httpStatus?: unknown; errcode?: unknown } | null
  return err?.httpStatus === 429 || err?.errcode === 'M_LIMIT_EXCEEDED'
}

export interface PushRuleKeeperDeps {
  // The live client of the session, or undefined once it ended.
  client: () => PushRulesClient | undefined
  // The direct conversations and groups the session is in, read when the sweep runs.
  desired: () => Map<string, ConversationTag>
  // The room's membership and kind, read at this moment.
  facts: (roomId: string) => RoomFacts
  // A gesture's write was confirmed in time: its state now stands over the cached rules.
  written?: (roomId: string) => void
  telemetry: AclTelemetry
  // The gateway's tracker of fire-and-forget work, drained by disconnect().
  detach: (work: Promise<unknown>) => void
}

interface Gesture {
  roomId: string
  muted: boolean
  gen: number
  deadline: number
  expired: boolean
  resolve: () => void
  reject: (e: Error) => void
}

export class PushRuleKeeper {
  private readonly background: string[] = []
  private readonly gestures: Gesture[] = []
  // room → the state a resolved gesture wrote, until the next push-rules event.
  private readonly overlay = new Map<string, boolean>()
  private running = false
  private stopped = false
  private generation = 0

  constructor(private readonly deps: PushRuleKeeperDeps) {}

  // A new connection (or its end): the 429 stop, the queues and what the gestures wrote start over.
  reset(): void {
    this.stopped = false
    this.generation += 1
    this.background.length = 0
    this.overlay.clear()
    for (const g of this.gestures.splice(0)) g.reject(new Error('session ended'))
  }

  // A push-rules event arrived: from now on the cached rules are the state.
  rulesChanged(): void {
    this.overlay.clear()
  }

  isMuted(roomId: string): boolean {
    const written = this.overlay.get(roomId)
    if (written !== undefined) return written
    return this.cached(roomId).kind === 'mute'
  }

  // The rule the room has on the server, by the SDK's cache.
  private cached(roomId: string): RoomRule {
    const rules = this.deps.client()?.pushRules?.global?.room ?? []
    return readRule(rules.find((r) => r.rule_id === roomId))
  }

  sweep(): void {
    if (this.stopped) return
    const rooms = new Set(this.deps.desired().keys())
    for (const r of this.deps.client()?.pushRules?.global?.room ?? []) rooms.add(r.rule_id)
    for (const roomId of rooms) this.check(roomId)
  }

  // `left`: the session has just left the room, so the server's answer decides whatever the cache says.
  check(roomId: string, opts: { left?: boolean } = {}): void {
    if (this.stopped) return
    if (!opts.left && !decide(roomId, this.deps.facts(roomId), this.cached(roomId))) return
    if (!this.background.includes(roomId)) this.background.push(roomId)
    this.pump()
  }

  // Mute or unmute one conversation. Rejects at the deadline, counted from this call.
  gesture(roomId: string, muted: boolean): Promise<void> {
    if (this.isMuted(roomId) === muted) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        g.expired = true
        const i = this.gestures.indexOf(g)
        if (i >= 0) this.gestures.splice(i, 1)
        reject(new Error('deadline'))
      }, RULE_DEADLINE_MS)
      const g: Gesture = {
        roomId,
        muted,
        gen: this.generation,
        deadline: Date.now() + RULE_DEADLINE_MS,
        expired: false,
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      }
      this.gestures.push(g)
      this.pump()
    })
  }

  private pump(): void {
    if (this.running) return
    this.running = true
    const work = (async () => {
      try {
        for (;;) {
          const g = this.gestures.shift()
          if (g) await this.runGesture(g)
          else {
            const roomId = this.background.shift()
            if (roomId === undefined) break
            await this.runBackground(roomId)
          }
        }
      } finally {
        this.running = false
      }
    })()
    this.deps.detach(work)
  }

  private async runGesture(g: Gesture): Promise<void> {
    const client = this.deps.client()
    if (g.expired || g.gen !== this.generation || !client) {
      if (!g.expired) g.reject(new Error('session ended'))
      return
    }
    let write: RuleWrite
    if (g.muted) write = { op: 'put', roomId: g.roomId, actions: muteActions() }
    else {
      const { tag } = this.deps.facts(g.roomId)
      write = tag ? { op: 'put', roomId: g.roomId, actions: ruleActions(tag) } : { op: 'delete', roomId: g.roomId }
    }
    try {
      await this.send(client, write, g.deadline - Date.now())
    } catch (e) {
      if (g.gen === this.generation && isRateLimited(e)) this.stopped = true
      g.reject(new Error('push rule not written'))
      return
    }
    if (g.expired || g.gen !== this.generation || this.deps.client() !== client) return
    this.overlay.set(g.roomId, g.muted)
    this.deps.written?.(g.roomId)
    g.resolve()
  }

  private async runBackground(roomId: string): Promise<void> {
    const gen = this.generation
    const client = this.deps.client()
    if (this.stopped || !client) return
    const facts = this.deps.facts(roomId)
    let rule: RoomRule
    try {
      rule = await this.read(client, roomId)
    } catch (e) {
      if (gen !== this.generation) return
      this.fail(e)
      return
    }
    if (gen !== this.generation || this.stopped || this.deps.client() !== client) return
    // A gesture came in while the rule was read: it goes first and the room is read again afterwards.
    if (this.gestures.length > 0) {
      if (!this.background.includes(roomId)) this.background.push(roomId)
      return
    }
    const write = decide(roomId, facts, rule)
    if (!write) return
    try {
      await this.send(client, write, RULE_DEADLINE_MS)
    } catch (e) {
      if (gen !== this.generation) return
      this.fail(e)
    }
  }

  private fail(e: unknown): void {
    if (isRateLimited(e)) {
      this.stopped = true
      this.background.length = 0
    }
    this.signal()
  }

  private path(roomId: string): string {
    return `/pushrules/global/room/${encodeURIComponent(roomId)}`
  }

  // The account's rule set, one GET that answers even when the room has no rule (a GET of the room's own rule
  // answers 404 then, which the browser logs as a console error). The room's rule is taken from its `room` list;
  // absent is no rule. The answer never reaches the SDK's cached rules.
  private async read(client: PushRulesClient, roomId: string): Promise<RoomRule> {
    const global = await this.bounded(RULE_DEADLINE_MS, (abortSignal) =>
      client.http.authedRequest<{ room?: IPushRule[] }>(Method.Get, '/pushrules/global/', undefined, undefined, { abortSignal }),
    )
    return readRule(global.room?.find((r) => r.rule_id === roomId))
  }

  private async send(client: PushRulesClient, w: RuleWrite, ms: number): Promise<void> {
    if (w.op === 'put') {
      await this.bounded(ms, (abortSignal) =>
        client.http.authedRequest(Method.Put, this.path(w.roomId), undefined, { actions: w.actions }, { abortSignal }),
      )
      return
    }
    try {
      await this.bounded(ms, (abortSignal) =>
        client.http.authedRequest(Method.Delete, this.path(w.roomId), undefined, undefined, { abortSignal }),
      )
    } catch (e) {
      // Already gone (another access of the account got there first): the state is the desired one.
      if (statusOf(e) !== 404) throw e
    }
  }

  // The request's abort signal plus a race against an own timer, which also covers the response's body.
  private async bounded<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (ms <= 0) throw new Error('deadline')
    const own = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const ended = new Promise<never>((_, reject) => {
      own.signal.addEventListener('abort', () => reject(new Error('deadline')), { once: true })
    })
    try {
      timer = setTimeout(() => own.abort(), ms)
      return await Promise.race([work(own.signal), ended])
    } finally {
      clearTimeout(timer)
    }
  }

  private signal(): void {
    // Payload-free by construction (ADR-007 §3): it says WHAT failed, never for whom or which room.
    this.deps.telemetry.untranslated({ conceptKind: 'protocol-event', shape: { eventType: 'push-rules-unwritten' } })
  }
}
