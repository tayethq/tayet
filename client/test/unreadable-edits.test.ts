import { expect, it } from 'vitest'
import { MatrixEvent } from 'matrix-js-sdk'
import { UnreadableEdits } from '../src/acl/internal/unreadable-edits'

it('records, deduplicates, and removes an unreadable edit by id', () => {
  const edits = new UnreadableEdits(3, 3)
  expect(edits.record('room', 'card', 'a', 30)).toBe(true)
  expect(edits.record('room', 'card', 'a', 30)).toBe(false)
  expect(edits.record('room', 'card', 'b', 20)).toBe(true)
  expect(edits.latest('room', 'card')).toBe(30)
  expect(edits.remove('elsewhere', 'a')).toBeUndefined()
  expect(edits.latest('room', 'card')).toBe(30)
  expect(edits.remove('room', 'a')).toBe('card')
  expect(edits.latest('room', 'card')).toBe(20)
  expect(edits.remove('room', 'b')).toBe('card')
  expect(edits.latest('room', 'card')).toBeUndefined()
})

it('keeps pending and readable edits scoped to the room even for the same card id', () => {
  const edits = new UnreadableEdits(2, 2)
  const readable = new MatrixEvent({ event_id: '$readable', room_id: 'room' })
  edits.record('room', 'card', '$waiting', 10)
  edits.decrypted('room', 'card', '$readable', readable)
  expect(edits.latest('elsewhere', 'card')).toBeUndefined()
  expect(edits.readable('elsewhere', 'card')).toEqual([])

  edits.record('elsewhere', 'card', '$waiting', 20)
  expect(edits.latest('room', 'card')).toBe(10)
  expect(edits.latest('elsewhere', 'card')).toBe(20)
  expect(edits.readable('room', 'card')).toEqual([readable])
  expect(edits.readable('elsewhere', 'card')).toEqual([])
})

it('keeps the newest edits by instant and id when a card reaches its cap', () => {
  const edits = new UnreadableEdits(2, 2)
  edits.record('room', 'card', 'z', 5)
  edits.record('room', 'card', 'c', 2)
  edits.record('room', 'card', 'a', 2)
  expect(edits.remove('room', 'a')).toBeUndefined()
  expect(edits.latest('room', 'card')).toBe(5)
  expect(edits.remove('room', 'c')).toBe('card')
})

it('evicts the least recently recorded unheld card, then the least recent held card', () => {
  const held = new Set(['a', 'c', 'd'])
  const edits = new UnreadableEdits(2, 3, (_room, id) => held.has(id))
  edits.record('room', 'a', 'a1', 1)
  edits.record('room', 'b', 'b1', 2)
  edits.record('room', 'c', 'c1', 3)
  expect(edits.latest('room', 'a')).toBe(1)
  expect(edits.latest('room', 'b')).toBeUndefined()
  edits.record('room', 'a', 'a2', 4)
  edits.record('room', 'd', 'd1', 5)
  expect(edits.latest('room', 'a')).toBe(4)
  expect(edits.latest('room', 'c')).toBeUndefined()
  edits.dropCard('room', 'a')
  expect(edits.latest('room', 'a')).toBeUndefined()
  edits.clear()
  expect(edits.latest('room', 'd')).toBeUndefined()
})

it('keeps a held card when the incoming card is the only unheld one', () => {
  const edits = new UnreadableEdits(1, 2, (_room, id) => id === 'held')
  edits.record('room', 'held', 'a', 1)
  expect(edits.record('room', 'unheld', 'b', 2)).toBe(false)
  expect(edits.latest('room', 'held')).toBe(1)
  expect(edits.latest('room', 'unheld')).toBeUndefined()
})

it('remembers successful copies within the per-card cap and releases them with the card', () => {
  const edits = new UnreadableEdits(2, 1)
  const first = new MatrixEvent({ event_id: '$first' })
  const second = new MatrixEvent({ event_id: '$second' })
  edits.record('room', 'card', '$first', 1)
  edits.decrypted('room', 'card', '$first', first)
  expect(edits.latest('room', 'card')).toBeUndefined()
  expect(edits.record('room', 'card', '$first', 1)).toBe(false)
  edits.decrypted('room', 'card', '$second', second)
  expect(edits.readable('room', 'card')).toEqual([second])
  expect(edits.remove('elsewhere', '$second')).toBeUndefined()
  expect(edits.readable('room', 'card')).toEqual([second])
  edits.dropCard('room', 'card')
  expect(edits.readable('room', 'card')).toEqual([])
})
