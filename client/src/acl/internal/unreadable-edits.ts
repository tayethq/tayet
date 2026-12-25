import type { MatrixEvent } from 'matrix-js-sdk'

type CardEdits = { room: string; card: string; waiting: Map<string, number>; decrypted: Map<string, MatrixEvent> }
const keyOf = (room: string, card: string): string => `${room}\u0000${card}`

/** Bounded session state for edits awaiting a key and their successfully decrypted copies. */
export class UnreadableEdits {
  private readonly cards = new Map<string, CardEdits>()

  constructor(
    private readonly cardCap: number,
    private readonly editCap: number,
    private readonly held: (room: string, card: string) => boolean = () => false,
  ) {}

  record(room: string, card: string, id: string, at: number): boolean {
    const key = keyOf(room, card)
    const entry = this.entry(room, card)
    if (entry.decrypted.has(id)) return false
    this.cards.delete(key)
    this.cards.set(key, entry)
    if (entry.waiting.has(id)) return false
    entry.waiting.set(id, at)
    if (entry.waiting.size > this.editCap) {
      const ordered = [...entry.waiting].sort(([a, aAt], [b, bAt]) => aAt - bAt || (a < b ? -1 : 1))
      entry.waiting.delete(ordered[0]![0])
    }
    this.trim()
    return this.cards.has(key) && entry.waiting.has(id)
  }

  has(room: string, card: string, id: string): boolean {
    return this.cards.get(keyOf(room, card))?.waiting.has(id) ?? false
  }

  decrypted(room: string, card: string, id: string, event: MatrixEvent): void {
    const entry = this.entry(room, card)
    entry.waiting.delete(id)
    // Retain a readable copy for cards loaded outside the room's live relations.
    entry.decrypted.delete(id)
    entry.decrypted.set(id, event)
    if (entry.decrypted.size > this.editCap) entry.decrypted.delete(entry.decrypted.keys().next().value!)
    this.trim()
  }

  readable(room: string, card: string): MatrixEvent[] {
    return [...(this.cards.get(keyOf(room, card))?.decrypted.values() ?? [])]
  }

  remove(room: string, id: string): string | undefined {
    for (const [key, entry] of this.cards) {
      if (entry.room !== room) continue
      if (!entry.waiting.delete(id) && !entry.decrypted.delete(id)) continue
      if (entry.waiting.size === 0 && entry.decrypted.size === 0) this.cards.delete(key)
      return entry.card
    }
    return undefined
  }

  latest(room: string, card: string): number | undefined {
    const waiting = this.cards.get(keyOf(room, card))?.waiting
    return waiting?.size ? Math.max(...waiting.values()) : undefined
  }

  dropCard(room: string, card: string): void {
    this.cards.delete(keyOf(room, card))
  }

  clear(): void {
    this.cards.clear()
  }

  private entry(room: string, card: string): CardEdits {
    const key = keyOf(room, card)
    const existing = this.cards.get(key)
    if (existing) return existing
    const entry = { room, card, waiting: new Map<string, number>(), decrypted: new Map<string, MatrixEvent>() }
    this.cards.set(key, entry)
    return entry
  }

  private trim(): void {
    if (this.cards.size <= this.cardCap) return
    const first = this.cards.keys().next().value
    const unheld = [...this.cards].find(([, entry]) => !this.held(entry.room, entry.card))
    const evict = unheld?.[0] ?? first
    if (evict !== undefined) this.cards.delete(evict)
  }
}
