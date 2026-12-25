import { describe, expect, it } from 'vitest'
import type { Message, Timestamp } from '../src/acl'
import {
  SearchIndex,
  excerptOf,
  matchesAll,
  normalizeForSearch,
  queryTerms,
  searchableText,
} from '../src/acl/internal/search-index'
import {
  createMemorySearchStore,
  memorySearchDbNames,
  searchDbName,
  wipeSearchIndexes,
  type SearchEntry,
} from '../src/acl/internal/search-store'

// ADR-074 dec. 1/2/5/6: normalization, AND matching, the excerpt, idempotent upsert, removal and the
// memory store that stands in for IndexedDB in Node.

let seq = 0
function entry(text: string, over: Partial<SearchEntry> = {}): SearchEntry {
  seq += 1
  const eventId = over.eventId ?? `$e${seq}`
  const snapshot = {
    id: eventId,
    channelId: over.roomId ?? '!r',
    author: '@a',
    body: { kind: 'text', text },
    sentAt: over.ts ?? seq,
    reactions: [],
    mine: false,
    mentionsMe: false,
  } as unknown as Message
  return {
    eventId,
    roomId: '!r',
    sender: '@a',
    ts: seq,
    text,
    norm: normalizeForSearch(text),
    snapshot,
    ...over,
  }
}

const all = (): boolean => true

describe('normalization (dec. 5)', () => {
  it('folds case and accents', () => {
    expect(normalizeForSearch('Ação RÁPIDA Über Çà')).toBe('acao rapida uber ca')
  })

  it('a combining mark in the source folds like the precomposed letter', () => {
    expect(normalizeForSearch('é')).toBe(normalizeForSearch('é'))
  })

  it('terms split on whitespace; under 2 characters the query is empty', () => {
    expect(queryTerms('  Reunião   amanhã ')).toEqual(['reuniao', 'amanha'])
    expect(queryTerms(' a ')).toEqual([])
    expect(queryTerms('')).toEqual([])
  })

  it('every term must match (AND), as a substring anywhere', () => {
    const norm = normalizeForSearch('A reunião foi movida para amanhã cedo')
    expect(matchesAll(norm, queryTerms('reun AMANHA'))).toBe(true)
    expect(matchesAll(norm, queryTerms('reuniao ontem'))).toBe(false)
  })
})

describe('excerpt', () => {
  it('cuts the original text around the earliest match, accents kept', () => {
    const ex = excerptOf('Vamos marcar a reunião na sala grande', queryTerms('REUNIAO'))
    expect(ex).toEqual({ before: 'Vamos marcar a ', match: 'reunião', after: ' na sala grande' })
  })

  it('maps through a combining mark and squashes line breaks in the context', () => {
    const ex = excerptOf('primeira linha\nsegunda café aqui', queryTerms('café'))
    expect(ex.match).toBe('café')
    expect(ex.before).toBe('primeira linha segunda ')
  })

  it('bounds the context on both sides', () => {
    const long = 'x'.repeat(100) + 'alvo' + 'y'.repeat(100)
    const ex = excerptOf(long, ['alvo'])
    expect(ex.before).toBe('x'.repeat(40))
    expect(ex.after).toBe('y'.repeat(40))
  })
})

describe('searchable text (dec. 2)', () => {
  it('text, file name and image name; nothing for unavailable/unsupported', () => {
    expect(searchableText({ kind: 'text', text: 'oi' })).toBe('oi')
    expect(
      searchableText({ kind: 'file', media: 'm' as never, name: 'plano.pdf', size: 1, mimetype: 'application/pdf' }),
    ).toBe('plano.pdf')
    expect(searchableText({ kind: 'image', media: 'm' as never, alt: 'foto.png' })).toBe('foto.png')
    expect(searchableText({ kind: 'unavailable', arrival: 'awaited' })).toBeUndefined()
    expect(searchableText({ kind: 'unsupported', shape: {} as never })).toBeUndefined()
  })
})

describe('SearchIndex', () => {
  it('upsert is idempotent by event id and the newest content wins', async () => {
    const idx = new SearchIndex(createMemorySearchStore('t-upsert'))
    await idx.ready
    idx.upsert([entry('primeiro texto', { eventId: '$x' })])
    idx.upsert([entry('primeiro texto', { eventId: '$x' })])
    expect(idx.size).toBe(1)
    idx.upsert([entry('texto editado', { eventId: '$x' })])
    expect(idx.size).toBe(1)
    expect(idx.search('primeiro', all)).toEqual([])
    expect(idx.search('editado', all).map((h) => h.entry.eventId)).toEqual(['$x'])
  })

  it('remove drops the entry from memory and from the store', async () => {
    const store = createMemorySearchStore('t-remove')
    const idx = new SearchIndex(store)
    await idx.ready
    idx.upsert([entry('apagar isto', { eventId: '$gone' })])
    idx.remove('$gone')
    expect(idx.search('apagar', all)).toEqual([])
    await new Promise((r) => setTimeout(r, 0))
    expect((await store.load()).entries).toEqual([])
  })

  it('results are newest first and narrowed by room', async () => {
    const idx = new SearchIndex(createMemorySearchStore('t-order'))
    await idx.ready
    idx.upsert([
      entry('alfa velho', { eventId: '$1', ts: 10 }),
      entry('alfa novo', { eventId: '$2', ts: 30 }),
      entry('alfa meio', { eventId: '$3', ts: 20, roomId: '!other' }),
    ])
    expect(idx.search('alfa', all).map((h) => h.entry.eventId)).toEqual(['$2', '$3', '$1'])
    expect(idx.search('alfa', (r) => r === '!r').map((h) => h.entry.eventId)).toEqual(['$2', '$1'])
  })

  it('the memory store survives the instance: a second index of the same name loads entries and cursors', async () => {
    const first = new SearchIndex(createMemorySearchStore('t-persist'))
    await first.ready
    first.upsert([entry('persistente', { eventId: '$p' })])
    first.setCursor({ roomId: '!r', token: 't1', done: false })
    await new Promise((r) => setTimeout(r, 0))

    const second = new SearchIndex(createMemorySearchStore('t-persist'))
    await second.ready
    expect(second.search('persist', all).map((h) => h.entry.eventId)).toEqual(['$p'])
    expect(second.cursor('!r')).toEqual(first.cursor('!r'))
  })

  it('a removal before the load finishes is not undone by the load', async () => {
    const name = 't-race'
    const seed = new SearchIndex(createMemorySearchStore(name))
    await seed.ready
    seed.upsert([entry('corrida', { eventId: '$r' })])
    await new Promise((r) => setTimeout(r, 0))

    const idx = new SearchIndex(createMemorySearchStore(name))
    idx.remove('$r') // before `ready`
    await idx.ready
    expect(idx.search('corrida', all)).toEqual([])
  })

  it('wipe deletes every account database', async () => {
    const name = searchDbName('@someone:example.org')
    expect(name).toMatch(/^tayet-search-[0-9a-f]{8}$/)
    expect(name).not.toContain('someone')
    const idx = new SearchIndex(createMemorySearchStore(name))
    await idx.ready
    idx.upsert([entry('algo')])
    await new Promise((r) => setTimeout(r, 0))
    expect(memorySearchDbNames()).toContain(name)
    await wipeSearchIndexes()
    expect(memorySearchDbNames().filter((n) => n.startsWith('tayet-search-'))).toEqual([])
  })
})

describe('page reconciliation', () => {
  it.each([
    [20, 10, false, 'held'],
    [20, undefined, false, 'held'],
    [20, 20, false, 'page'],
    [20, 30, false, 'page'],
    [undefined, undefined, false, 'page'],
    [undefined, 30, true, 'held'],
  ] as const)('held %s, page %s, weak %s yields %s', async (heldAt, pageAt, weak, result) => {
    const index = new SearchIndex(createMemorySearchStore(`page-${seq}`))
    await index.ready
    const held = entry('held')
    const page = entry('page', { eventId: held.eventId })
    held.snapshot.editedAt = heldAt as Timestamp | undefined
    page.snapshot.editedAt = pageAt as Timestamp | undefined
    index.upsert([held])
    index.upsertFromPage([{ entry: page, weak }])
    expect(index.get(held.eventId)?.text).toBe(result)
    index.upsert([page])
    index.upsert([held])
    expect(index.get(held.eventId)).toEqual(held)
  })

  it('stores a weak first copy and applies only compatible edits, preserving the target metadata', async () => {
    const index = new SearchIndex(createMemorySearchStore(`edit-${seq}`))
    await index.ready
    const original = entry('original')
    const body = { kind: 'text', text: 'Édit' } as const
    const edit = { targetId: original.eventId, sender: original.sender, roomId: original.roomId, body, text: body.text, at: 20 as Timestamp }
    index.upsertFromPage([{ entry: original, weak: true }])
    expect(index.get(original.eventId)).toEqual(original)
    index.editFromPage({ ...edit, sender: '@other' })
    index.editFromPage({ ...edit, roomId: '!other' })
    index.editFromPage({ ...edit, body: { kind: 'unavailable', arrival: 'awaited' } })
    expect(index.get(original.eventId)).toEqual(original)
    index.editFromPage(edit)
    index.editFromPage({ ...edit, at: 10 as Timestamp, text: 'older' })
    expect(index.get(original.eventId)).toEqual({
      ...original,
      text: body.text,
      norm: 'edit',
      snapshot: { ...original.snapshot, body, editedAt: 20 },
    })
  })

  it('drains against stored entries and rejects every write to an id removed during load', async () => {
    const store = createMemorySearchStore(`queue-${seq}`)
    const held = entry('held')
    held.snapshot.editedAt = 50 as Timestamp
    const removed = entry('removed')
    await store.putEntries([held, removed])
    await store.putCursor({ roomId: '!legacy', done: true })
    await store.putCursor({ roomId: '!other', done: true, rev: -1 })
    const index = new SearchIndex(store)
    const older = entry('older', { eventId: held.eventId })
    const edit = { targetId: removed.eventId, sender: removed.sender, roomId: removed.roomId, body: removed.snapshot.body, text: removed.text, at: 60 as Timestamp }
    index.upsertFromPage([{ entry: older, weak: false }, { entry: removed, weak: false }])
    index.editFromPage(edit)
    index.remove(removed.eventId)
    index.upsert([removed])
    await index.ready
    index.upsertFromPage([{ entry: removed, weak: false }])
    index.editFromPage(edit)
    index.upsert([removed])
    expect(index.get(removed.eventId)).toBeUndefined()
    expect((await store.load()).entries).toEqual([held])
    expect(index.cursor('!legacy')).toBeUndefined()
    expect(index.cursor('!other')).toBeUndefined()
    index.setCursor({ roomId: '!legacy', done: true })
    expect(index.cursor('!legacy')?.rev).toBeGreaterThan(0)
    expect((await store.load()).cursors).toContainEqual(index.cursor('!legacy'))
  })
})

it('drains queued entries and edits in page order', async () => {
  const store = createMemorySearchStore(`page-order-${seq}`)
  const index = new SearchIndex(store)
  const original = entry('original')
  const body = { kind: 'text', text: 'changed' } as const
  index.upsertFromPage([{ entry: original, weak: false }])
  index.editFromPage({
    targetId: original.eventId, roomId: original.roomId, sender: original.sender,
    body, text: body.text, at: 30 as Timestamp,
  })
  index.upsertFromPage([{ entry: original, weak: false }])
  await index.ready
  expect(index.get(original.eventId)?.snapshot.body).toEqual(body)
  expect((await store.load()).entries.map((row) => row.text)).toEqual(['changed'])
})

it('updates a card in place and keeps requests, images and files unchanged', async () => {
  const index = new SearchIndex(createMemorySearchStore(`edit-kinds-${seq}`))
  await index.ready
  const card = entry('original card')
  card.snapshot.body = { kind: 'card', text: card.text }
  const bodies: Message['body'][] = [
    { kind: 'approval', text: 'request' } as Message['body'],
    { kind: 'image', media: 'test' as never, alt: 'image' },
    { kind: 'file', media: 'test' as never, name: 'file', size: 1, mimetype: 'text/plain' },
  ]
  const others = bodies.map((body) => {
    const target = entry('original')
    target.snapshot.body = body
    return target
  })
  index.upsert([card, ...others])
  for (const target of [card, ...others]) {
    const body = { ...target.snapshot.body, text: 'changed' }
    index.editFromPage({
      targetId: target.eventId, roomId: target.roomId, sender: target.sender, body, text: 'changed', at: 30 as Timestamp,
    })
  }
  expect(index.get(card.eventId)?.snapshot.body).toEqual({ kind: 'card', text: 'changed' })
  for (const other of others) expect(index.get(other.eventId)).toEqual(other)
})
