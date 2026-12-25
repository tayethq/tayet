import { MatrixEvent } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCardContent, CARD_MAX_BYTES } from '@tayet/shared/internal'
import { CardWriteError, cardWriteOf, cardWriteOfBlocks, cutFallback, fallbackIsCut, type CardWrite } from '../../src/core/cards'
import type { SendResult } from '../../src/core/queue'
import { card, cardWorld, CONV, original, USER } from '../support/card-core'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('structured card facade', () => {
  it('waits for acceptance and uses the thread root, mentions and blocks', async () => {
    const accepted = deferred<SendResult>()
    const world = cardWorld(() => accepted.promise)
    world.add('$reply', { msgtype: 'm.text', body: 'Reply', 'm.relates_to': { rel_type: 'm.thread', event_id: '$root' } })
    const done = vi.fn()
    const result = world.facade.create(CONV, { ...card('Build'), thread: 'reply', mentions: ['UBBBBBBBBBB'] }).then(done)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).not.toHaveBeenCalled()
    expect(world.jobs).toEqual([expect.objectContaining({
      kind: 'content', thread: '$root', content: expect.objectContaining({ 'm.mentions': { user_ids: [USER] } }) as unknown,
    })])
    accepted.resolve({ ok: true, messageId: '$accepted' })
    await result
    expect(done).toHaveBeenCalledWith(expect.objectContaining({
      id: 'accepted', text: 'Build', blocks: [{ type: 'header', text: 'Build' }], thread: 'root', mentions: ['UBBBBBBBBBB'],
    }))
  })

  it('checks fallback and edit size before any lookup or enqueue, even on creation', async () => {
    const { facade, eventOf, jobs } = cardWorld()
    const tooBig = { blocks: Array.from({ length: 14 }, () => ({ kind: 'section' as const, text: { text: 'a'.repeat(2900) } })), text: 'Build' }
    const editOnly = { ...tooBig, blocks: tooBig.blocks.slice(0, 11), text: 'b'.repeat(300) }
    expect(Buffer.byteLength(JSON.stringify(buildCardContent(editOnly.text, editOnly.blocks)))).toBeLessThan(CARD_MAX_BYTES)
    for (const [req, code] of [[tooBig, 'too_large'], [editOnly, 'too_large'], [{ ...card('Build'), text: 'é'.repeat(2049) }, 'fallback_too_large']] as const) {
      await expect(facade.create(CONV, req)).rejects.toBeInstanceOf(CardWriteError)
      await expect(facade.replace(CONV, 'first', req)).rejects.toMatchObject({ problem: { code } })
    }
    expect(jobs).toEqual([])
    expect(eventOf).not.toHaveBeenCalled()
    expect(cardWriteOf([{ type: 'header', text: 'Build' }], false)).toEqual(card('Build'))
  })

  it('tells a cut fallback from one that ends in an ellipsis of its own', () => {
    const cut = (text: string) => fallbackIsCut([{ kind: 'section', text: { text } }])
    expect([cut('a'), cut('a…'), cut('a'.repeat(4096)), cut('a'.repeat(4093) + '…')]).toEqual([false, false, false, false])
    expect([cut('a'.repeat(4097)), cut('a'.repeat(4094) + '…'), cut('…'.repeat(1366))]).toEqual([true, true, true])
  })

  it('takes blocks in the domain’s form with the same checks; a list over both limits is too large, not invalid', () => {
    const section = (n: number) => ({ kind: 'section' as const, text: { text: 'a'.repeat(n) } })
    const codeOf = (blocks: CardWrite['blocks'], text?: string): string => {
      try {
        cardWriteOfBlocks(blocks, text)
        return 'ok'
      } catch (err) {
        return (err as CardWriteError).problem.code
      }
    }
    expect(cardWriteOfBlocks(card('Build').blocks)).toEqual(card('Build'))
    expect(cardWriteOfBlocks(card('Build').blocks, 'Other')).toEqual({ ...card('Build'), text: 'Other' })
    expect(codeOf([section(3001)])).toBe('invalid')
    expect(codeOf(Array.from({ length: 51 }, () => section(1)))).toBe('invalid')
    expect(codeOf(Array.from({ length: 51 }, () => section(700)))).toBe('too_large')
    expect(codeOf(Array.from({ length: 12 }, () => section(3000)))).toBe('too_large')
    expect(codeOf([section(1)], 'a'.repeat(4097))).toBe('fallback_too_large')
  })

  it('cuts a fallback at its limit, whole characters only, and leaves a short one alone', () => {
    expect(cutFallback('a\n\nb ')).toBe('a\n\nb ')
    expect(cutFallback('a'.repeat(4096))).toBe('a'.repeat(4096))
    const cut = cutFallback('😀'.repeat(1025))
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(4096)
    expect(cut).toMatch(/^(?:😀)+…$/u)
  })

  it('keeps the last version per card, serves both cards in turn, and reports pending until accepted', async () => {
    const world = cardWorld()
    const { facade, jobs } = world
    for (const text of ['one', 'two', 'three']) {
      expect(await facade.replace(CONV, 'first', card(text))).toEqual({ conversation: CONV, id: 'first', pending: true })
    }
    await facade.replace(CONV, 'second', card('other'))
    expect(await facade.get(CONV, 'first')).toMatchObject({ message: { text: 'Build' }, pending: true })
    await vi.advanceTimersByTimeAsync(0)
    expect((await facade.get(CONV, 'first')).pending).toBe(false)
    expect((await facade.get(CONV, 'second')).pending).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(jobs).toMatchObject([
      { kind: 'card', content: { 'm.new_content': { body: 'three' }, 'm.mentions': {}, 'm.relates_to': { event_id: '$first' } } },
      { kind: 'card', content: { 'm.new_content': { body: 'other' }, 'm.relates_to': { event_id: '$second' } } },
    ])
    expect((await facade.get(CONV, 'second')).pending).toBe(false)
  })

  it('shares turns with panel and commands', async () => {
    const { facade, jobs, scheduler } = cardWorld()
    const turns: string[] = []
    const panel = scheduler.lane('panel', () => {
      turns.push('panel')
      return Promise.resolve({ kind: 'ok' })
    })
    const commands = scheduler.lane('commands', () => {
      turns.push('commands')
      return Promise.resolve({ kind: 'ok' })
    })
    for (const k of ['first', 'second']) {
      panel.schedule(k, null)
      commands.schedule(k, null)
      await facade.replace(CONV, k, card('Build'))
    }
    for (let i = 0; i < 6; i++) {
      const before = jobs.length
      await vi.advanceTimersByTimeAsync(i === 0 ? 0 : 10_000)
      if (jobs.length > before) turns.push('card')
    }
    expect(turns).toEqual(['panel', 'commands', 'card', 'panel', 'commands', 'card'])
  })

  it('keeps a limited version and drops after three failures without logging ids or text', async () => {
    const limited: SendResult = { ok: false, error: { kind: 'rate-limited', retryAfterMs: 15_000 } }
    const failed: SendResult = { ok: false, error: { kind: 'failed', errcode: null, status: null } }
    const world = cardWorld(vi.fn<() => Promise<SendResult>>().mockResolvedValueOnce(limited).mockResolvedValue(failed))
    await expect(world.facade.replace(CONV, 'first', card('Build'))).resolves.toMatchObject({ pending: true })
    await vi.advanceTimersByTimeAsync(14_999)
    expect(world.jobs).toHaveLength(1)
    expect((await world.facade.get(CONV, 'first')).pending).toBe(true)
    await vi.advanceTimersByTimeAsync(20_001)
    expect(world.jobs).toHaveLength(4)
    expect((await world.facade.get(CONV, 'first')).pending).toBe(false)
    expect(world.logs).toEqual([{ evt: 'card-ratelimited', retryAfterMs: 15_000 }, { evt: 'card-dropped', reason: 'failed' }])
  })

  it('drops a version when it finds the target redacted', async () => {
    const world = cardWorld()
    await world.facade.replace(CONV, 'first', card('Build'))
    vi.spyOn(world.events.get('$first')!, 'isRedacted').mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(world.jobs).toEqual([])
    expect(world.logs).toEqual([{ evt: 'card-dropped', reason: 'removed' }])
  })

  it('drops a version when a pending removal targets an uncached message', async () => {
    const world = cardWorld()
    await world.facade.replace(CONV, 'first', card('Build'))
    const stale = world.events.get('$first')!.event
    world.events.delete('$first')
    world.fetchRoomEvent.mockResolvedValueOnce(stale)
    world.pending.push(new MatrixEvent({ type: 'm.room.redaction', redacts: '$first' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(world.jobs).toEqual([])
    expect(world.logs).toEqual([{ evt: 'card-dropped', reason: 'removed' }])
  })

  it('drops the pending version on a successful removal', async () => {
    const world = cardWorld()
    await world.facade.replace(CONV, 'first', card('Build'))
    await world.write.remove(CONV, 'first')
    await vi.advanceTimersByTimeAsync(0)
    expect(world.jobs.map((j) => j.kind)).toEqual(['redact'])
    expect((await world.facade.get(CONV, 'first')).pending).toBe(false)
  })

  it('does not send an edit when DELETE completes during the writer lookup', async () => {
    const world = cardWorld()
    await world.facade.replace(CONV, 'first', card('Build'))
    world.events.delete('$first')
    const lookup = deferred<Awaited<ReturnType<typeof world.fetchRoomEvent>>>()
    world.fetchRoomEvent.mockReturnValueOnce(lookup.promise)
    await vi.advanceTimersByTimeAsync(0)
    expect(world.fetchRoomEvent).toHaveBeenCalledTimes(1)
    world.add('$first')
    await world.write.remove(CONV, 'first')
    lookup.resolve(world.events.get('$first')!.event)
    await vi.advanceTimersByTimeAsync(0)
    expect(world.jobs.map((j) => j.kind)).toEqual(['redact'])
    expect(world.logs).toEqual([{ evt: 'card-dropped', reason: 'removed' }])
  })

  it('requires a readable original card owned by the agent on PUT and GET', async () => {
    const { add, facade, jobs } = cardWorld()
    add('$other', original, USER)
    add('$text', { msgtype: 'm.text', body: 'Build' })
    add('$approval', { msgtype: 'io.tayet.approval', body: 'Build' })
    for (const [id, code] of [['other', 'not_own_message'], ['text', 'not_card'], ['approval', 'not_card']] as const) {
      await expect(facade.replace(CONV, id, card('Build'))).rejects.toMatchObject({ code })
      await expect(facade.get(CONV, id)).rejects.toMatchObject({ code })
    }
    expect(jobs).toEqual([])
  })
})
