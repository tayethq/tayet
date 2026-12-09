import { afterEach, expect, it, vi } from 'vitest'
import { SectionStore } from '../src/acl/internal/sections'
import type { ChannelId, SectionId } from '../src/acl'

const alfa = 'alfa' as SectionId
const room = 'joined' as ChannelId
const archived = 'archived' as ChannelId
const left = 'left' as ChannelId
const empty = { sections: [], placement: {}, collapsed: [] }
const seed = { v: 1, sections: [{ id: alfa, name: 'Alfa' }], conversations: {}, collapsed: [] }
const content = (collapsed: string[]) => ({ ...seed, collapsed })

function harness(initial: unknown = seed) {
  const requests: Array<{ body: unknown; signal: AbortSignal; resolve: () => void; reject: (error: Error) => void }> = []
  const joined = new Set<string>([room, archived])
  const write = vi.fn((body: unknown, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => requests.push({ body, signal, resolve, reject })),
  )
  const emit = vi.fn()
  const store = new SectionStore({ write, joined: (id) => joined.has(id), channelId: (id) => id as ChannelId, emit })
  store.echo(initial)
  emit.mockClear()
  return { store, requests, joined, write, emit }
}

afterEach(() => vi.useRealTimers())

it.each([
  undefined, {}, null, { ...seed, v: 2 }, { ...seed, sections: {} },
  { ...seed, sections: [null] }, { ...seed, sections: [{ id: '', name: 'x' }] },
  { ...seed, sections: [{ id: 'x', name: 1 }] }, { ...seed, conversations: [] },
  { ...seed, conversations: { x: 1 } }, { ...seed, collapsed: {} }, { ...seed, collapsed: [1] },
].map((value) => [value]))('reads malformed content as empty (%j)', (value) => {
  const { store, write } = harness()
  store.echo(value)
  expect(store.get()).toEqual(empty)
  expect(write).not.toHaveBeenCalled()
})

it('filters the portrait, preserves ignored entries and prunes every left conversation on the next write', async () => {
  const initial = {
    ...seed,
    sections: [...seed.sections, { id: 'channels', name: 'Reserved' }, { id: 'direct', name: 'Reserved' }, { id: alfa, name: 'Repeat' }],
    conversations: { [room]: 'missing', [archived]: alfa, [left]: 'missing' },
    collapsed: ['direct', 'missing'],
    extra: true,
  }
  const { store, requests, write } = harness(initial)
  const portrait = { sections: seed.sections, placement: { [archived]: alfa }, collapsed: ['direct'] }
  expect(store.get()).toEqual(portrait)
  expect(store.get()).not.toBe(store.get())
  expect(write).not.toHaveBeenCalled()
  const changed = store.setCollapsed('channels', true)
  expect(requests[0]!.body).toEqual({
    ...initial,
    conversations: { [room]: 'missing', [archived]: alfa },
    collapsed: ['direct', 'missing', 'channels'],
  })
  requests[0]!.resolve()
  await changed
})

it('validates every gesture before changing the portrait or writing', async () => {
  const { store, write, emit } = harness()
  for (const run of [
    () => store.create('  '),
    () => store.create('😀'.repeat(41)),
    () => store.create(' ALFA '),
    () => store.create('Valid', left),
    () => store.move(left, alfa),
    () => store.move(room, 'missing' as SectionId),
    () => store.setCollapsed('missing' as SectionId, true),
  ]) await expect(run()).rejects.toThrow()
  expect(store.get()).toEqual({ ...empty, sections: seed.sections })
  expect(write).not.toHaveBeenCalled()
  expect(emit).not.toHaveBeenCalled()
})

it('trims a 40-code-point name and changes the portrait synchronously with one create-and-move write', async () => {
  const { store, requests, emit } = harness()
  const name = '😀'.repeat(40)
  const created = store.create(`  ${name}  `, room)
  const portrait = store.get()
  const added = portrait.sections[1]!
  expect(added.name).toBe(name)
  expect(['channels', 'direct']).not.toContain(added.id)
  expect(portrait.placement).toEqual({ [room]: added.id })
  expect(emit).toHaveBeenCalledExactlyOnceWith(portrait)
  expect(requests[0]!.body).toEqual({ ...seed, sections: [...seed.sections, added], conversations: { [room]: added.id } })
  requests[0]!.resolve()
  await expect(created).resolves.toBe(added.id)
})

it('settles unchanged gestures without writing or emitting', async () => {
  const { store, write, emit } = harness()
  await store.setCollapsed('direct', false)
  await store.move(room, null)
  expect(write).not.toHaveBeenCalled()
  expect(emit).not.toHaveBeenCalled()
})

it('writes whole values one at a time and settles the gestures in each request together', async () => {
  const { store, requests } = harness()
  const first = store.setCollapsed('channels', true)
  const second = store.move(room, alfa)
  const settled = vi.fn()
  void second.then(settled)
  const third = store.setCollapsed(alfa, true)
  expect(requests.map((r) => r.body)).toEqual([content(['channels'])])
  requests[0]!.resolve()
  await first
  expect(settled).not.toHaveBeenCalled()
  expect(requests.map((r) => r.body)).toEqual([
    content(['channels']), { ...content(['channels', alfa]), conversations: { [room]: alfa } },
  ])
  requests[1]!.resolve()
  await Promise.all([second, third])
  expect(settled).toHaveBeenCalledOnce()
  const movedBack = store.move(room, null)
  expect(requests[2]!.body).toEqual(content(['channels', alfa]))
  requests[2]!.resolve()
  await movedBack
})

it.each([false, true])('checks the deadline from the gesture call (later gesture in flight: %s)', async (sendLater) => {
  vi.useFakeTimers()
  const { store, requests, write } = harness()
  const first = store.setCollapsed('channels', true)
  const firstResult = sendLater ? expect(first).resolves.toBeUndefined() : expect(first).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(5_000)
  const second = store.setCollapsed(alfa, true)
  const secondResult = expect(second).rejects.toThrow()
  if (sendLater) {
    await vi.advanceTimersByTimeAsync(5_000)
    requests[0]!.resolve()
    await firstResult
    expect(requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(9_999)
  } else {
    await vi.advanceTimersByTimeAsync(9_999)
  }
  const active = requests.at(-1)!
  expect(active.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await Promise.all([firstResult, secondResult])
  expect(active.signal.aborted).toBe(true)
  active.resolve()
  await vi.runAllTimersAsync()
  expect(write).toHaveBeenCalledTimes(sendLater ? 2 : 1)
})

it('settles a confirmation at the deadline before the gesture timer fires', async () => {
  vi.useFakeTimers()
  const { store, requests, write, emit } = harness()
  const started = Date.now()
  const gesture = store.setCollapsed('channels', true)
  expect(emit).toHaveBeenCalledOnce()

  vi.setSystemTime(started + 15_000)
  requests[0]!.resolve()

  await expect(gesture).resolves.toBeUndefined()
  await vi.runAllTimersAsync()
  expect(store.get().collapsed).toEqual(['channels'])
  expect(requests[0]!.signal.aborted).toBe(false)
  expect(write).toHaveBeenCalledOnce()
  expect(emit).toHaveBeenCalledOnce()
})

it('rolls back once on 429, rejects the entire queue, and clears the echo flag without a retry', async () => {
  const { store, requests, emit } = harness()
  const first = expect(store.setCollapsed('channels', true)).rejects.toThrow()
  const second = expect(store.setCollapsed(alfa, true)).rejects.toThrow()
  store.echo(content(['direct']))
  expect(store.get().collapsed).toEqual(['channels', alfa])
  emit.mockClear()
  requests[0]!.reject(Object.assign(new Error('rate limited'), { httpStatus: 429 }))
  await Promise.all([first, second])
  expect(store.get().collapsed).toEqual(['direct'])
  expect(emit).toHaveBeenCalledOnce()
  expect(requests).toHaveLength(1)
  const later = store.setCollapsed(alfa, true)
  requests[1]!.resolve()
  await later
  expect(store.get().collapsed).toEqual(['direct', alfa])
})

it.each([false, true])('adopts the echo at final confirmation (equal portrait: %s)', async (equal) => {
  const { store, requests, emit } = harness()
  const gesture = store.setCollapsed('channels', true)
  emit.mockClear()
  store.echo(content([equal ? 'channels' : 'direct']))
  expect(store.get().collapsed).toEqual(['channels'])
  expect(emit).not.toHaveBeenCalled()
  requests[0]!.resolve()
  await gesture
  expect(store.get().collapsed).toEqual([equal ? 'channels' : 'direct'])
  expect(emit).toHaveBeenCalledTimes(equal ? 0 : 1)
})

it('keeps a confirmed local value until the next echo when none came during the write', async () => {
  const { store, requests, emit } = harness()
  const gesture = store.setCollapsed('channels', true)
  requests[0]!.resolve()
  await gesture
  expect(store.get().collapsed).toEqual(['channels'])
  store.echo(content(['direct']))
  expect(store.get().collapsed).toEqual(['direct'])
  expect(emit).toHaveBeenCalledTimes(2)
  expect(requests).toHaveLength(1)
})

it('clears the session and echo flag, aborts without an event, and ignores the old response', async () => {
  const { store, requests, emit } = harness()
  const old = expect(store.setCollapsed(alfa, true)).rejects.toThrow()
  store.echo(content(['direct']))
  emit.mockClear()
  store.reset()
  await old
  expect(requests[0]!.signal.aborted).toBe(true)
  expect(store.get()).toEqual(empty)
  expect(emit).not.toHaveBeenCalled()
  const fresh = store.setCollapsed('channels', true)
  requests[0]!.resolve()
  requests[1]!.resolve()
  await fresh
  expect(store.get().collapsed).toEqual(['channels'])
  expect(emit).toHaveBeenCalledOnce()
})

const beta = 'beta' as SectionId
const alphaEntry = seed.sections[0]!
const betaEntry = { id: beta, name: 'Beta' }
const twoSections = { ...seed, sections: [alphaEntry, betaEntry] }

it('renames every occurrence of a section and keeps its placement and collapsed state', async () => {
  const initial = {
    ...twoSections,
    sections: [...twoSections.sections, { id: alfa, name: 'Repeat' }],
    conversations: { [archived]: alfa },
    collapsed: [alfa, 'direct'],
  }
  const { store, requests } = harness(initial)
  for (const name of ['ALFA', '😀'.repeat(40)]) {
    const result = store.rename(alfa, `  ${name}  `)
    expect(store.get()).toEqual({
      sections: [{ id: alfa, name }, betaEntry],
      placement: initial.conversations,
      collapsed: initial.collapsed,
    })
    const request = requests.at(-1)!
    expect(request.body).toEqual({
      ...initial,
      sections: [{ id: alfa, name }, betaEntry, { id: alfa, name }],
    })
    expect((request.body as typeof initial).collapsed).toBe(initial.collapsed)
    request.resolve()
    await result
  }
  expect(requests).toHaveLength(2)
})

it('removes entries, placements and collapsed occurrences in one write and prunes left conversations', async () => {
  const initial = {
    ...twoSections,
    sections: [...twoSections.sections, { id: alfa, name: 'Repeat' }],
    conversations: { [room]: alfa, [archived]: alfa, [left]: beta },
    collapsed: [alfa, 'channels', alfa, beta],
  }
  const { store, requests } = harness(initial)
  const result = store.remove(alfa)
  expect(store.get()).toEqual({ sections: [betaEntry], placement: {}, collapsed: ['channels', beta] })
  expect(requests).toHaveLength(1)
  expect(requests[0]!.body).toEqual({
    ...initial,
    sections: [betaEntry],
    conversations: {},
    collapsed: ['channels', beta],
  })
  requests[0]!.resolve()
  await result
})

const alphaRepeat = { id: alfa, name: 'Repeat A' }
const betaRepeat = { id: beta, name: 'Repeat B' }
const reservedEntry = { id: 'direct', name: 'Ignored' }
it.each([
  [alfa, 'down', [alphaEntry, alphaRepeat, betaEntry], [betaEntry, alphaEntry, alphaRepeat]],
  [beta, 'up', [alphaEntry, alphaRepeat, betaEntry], [betaEntry, alphaEntry, alphaRepeat]],
  [alfa, 'down', [alphaEntry, betaEntry, betaRepeat], [betaEntry, alphaEntry, betaRepeat]],
  [beta, 'up', [alphaEntry, betaEntry, betaRepeat], [betaEntry, betaRepeat, alphaEntry]],
  [alfa, 'down', [alphaEntry, reservedEntry, betaEntry, betaRepeat], [reservedEntry, betaEntry, alphaEntry, betaRepeat]],
] as const)('moves %s %s as a block without changing the visible names', async (id, direction, sections, expected) => {
  const initial = { ...seed, sections, conversations: { [room]: alfa, [archived]: beta }, collapsed: [beta] }
  const { store, requests } = harness(initial)
  const result = store.reorder(id, direction)
  expect(store.get()).toEqual({ sections: [betaEntry, alphaEntry], placement: initial.conversations, collapsed: initial.collapsed })
  expect(requests).toHaveLength(1)
  expect(requests[0]!.body).toEqual({ ...initial, sections: expected })
  requests[0]!.resolve()
  await result
})

it('rejects unknown or reserved sections and invalid or taken names before emitting or writing', async () => {
  const initial = { ...twoSections, sections: [...twoSections.sections, reservedEntry] }
  const { store, write, emit } = harness(initial)
  for (const id of ['missing', reservedEntry.id] as SectionId[]) {
    await expect(store.rename(id, 'New')).rejects.toThrow('section not found')
    await expect(store.remove(id)).rejects.toThrow('section not found')
    await expect(store.reorder(id, 'up')).rejects.toThrow('section not found')
  }
  await expect(store.rename(alfa, '  ')).rejects.toThrow('invalid section name')
  await expect(store.rename(alfa, '😀'.repeat(41))).rejects.toThrow('invalid section name')
  await expect(store.rename(alfa, ' bETA ')).rejects.toThrow('section name already used')
  expect(store.get()).toEqual({ ...empty, sections: twoSections.sections })
  expect(write).not.toHaveBeenCalled()
  expect(emit).not.toHaveBeenCalled()
})

it('settles exact renames even for a legacy long name and moves beyond either end without a write', async () => {
  const name = '😀'.repeat(41)
  const single = harness({ ...seed, sections: [{ id: alfa, name }], conversations: { [left]: alfa } })
  await single.store.rename(alfa, name)
  await expect(single.store.rename(alfa, `${name}x`)).rejects.toThrow('invalid section name')
  await single.store.reorder(alfa, 'up')
  await single.store.reorder(alfa, 'down')
  const pair = harness(twoSections)
  await pair.store.reorder(alfa, 'up')
  await pair.store.reorder(beta, 'down')
  for (const { emit, write } of [single, pair]) {
    expect(write).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  }
})

const sectionGestures = [
  ['rename', (store: SectionStore) => store.rename(alfa, 'New')],
  ['remove', (store: SectionStore) => store.remove(alfa)],
  ['reorder', (store: SectionStore) => store.reorder(alfa, 'down')],
] as const

it.each(sectionGestures)('rolls back %s and rejects the whole pending queue on failure', async (_, run) => {
  const { store, requests, emit } = harness(twoSections)
  const first = expect(run(store)).rejects.toThrow('section save failed')
  const second = expect(store.setCollapsed('channels', true)).rejects.toThrow('section save failed')
  expect(store.get()).not.toEqual({ ...empty, sections: twoSections.sections })
  emit.mockClear()
  requests[0]!.reject(new Error('offline'))
  await Promise.all([first, second])
  expect(emit).toHaveBeenCalledExactlyOnceWith({ ...empty, sections: twoSections.sections })
  expect(requests).toHaveLength(1)
})

it.each(sectionGestures)('keeps %s visible during a pending write and adopts the echo when the queue clears', async (_, run) => {
  const { store, requests } = harness(twoSections)
  const result = run(store)
  const local = store.get()
  const external = { ...twoSections, collapsed: ['direct'] }
  store.echo(external)
  expect(store.get()).toEqual(local)
  requests[0]!.resolve()
  await result
  expect(store.get()).toEqual({ ...empty, sections: twoSections.sections, collapsed: external.collapsed })
})
