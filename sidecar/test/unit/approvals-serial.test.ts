import { describe, it, expect } from 'vitest'
import type { CardBlock } from '@tayet/shared'
import { cardBlocksWire } from '@tayet/shared/internal'
import { cardBlocksView } from '../../src/core/card-blocks'
import { approvalBlocksOf } from '../../src/core/cards'
import type { CardReading } from '../../src/core/approvals'
import type { SendResult } from '../../src/core/queue'
import type { WriteJob } from '../../src/core/send'
import { createRequestWrites } from '../../src/core/request-writes'
import { approvalCoreWorld, contentOf, CORE_ME, CORE_ROOM, type CoreEvent } from '../support/approval-core'

// The writes of one request, one at a time: the edit, the close and the seal each read the request, build
// their content and send it with no other write of that request in between, and each one starts from what
// the write before it left, also before the sync brings that write back.

const OPTIONS = [{ id: 'approve', label: 'Aprovar' }]
const BLOCK = 'io.tayet.approval'
const blocksOf = (text: string): CardBlock[] => approvalBlocksOf([{ type: 'header', text }], false)
const OLD = blocksOf('Antes')
const NEW = blocksOf('Depois')
const LAST = blocksOf('Por fim')
const original = { msgtype: BLOCK, body: 'Antes', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(OLD) } }
const card = (id: string): CoreEvent => ({ id, original })
const written = (job: WriteJob | undefined) => {
  const content = contentOf(job)
  const block = content[BLOCK] as { blocks?: unknown; closed?: unknown }
  return { body: content.body, blocks: block.blocks, closed: block.closed === true }
}
const FAILED: SendResult = { ok: false, error: { kind: 'failed', status: 500 } } as SendResult
const ANSWERED = { state: { kind: 'answered', option: 'approve', by: '@alice:test.local', at: 1_500 }, closedAt: undefined, ignored: [], answerIds: ['$answer'] } as unknown as CardReading

const gate = () => {
  let open!: () => void
  const wait = new Promise<void>((r) => (open = r))
  return { wait, open }
}
// Every step that can run without the gate has run.
const settle = () => new Promise<void>((r) => setTimeout(r, 20))

// The first write waits at the queue until `open`; the timeline never shows a write by itself.
async function paused(events = [card('$c')], first: SendResult | void = undefined) {
  const g = gate()
  const w = await approvalCoreWorld({ events, lag: true, beforeAccept: (n) => (n === 1 ? g.wait.then(() => first) : Promise.resolve()) })
  return { ...w, open: g.open }
}

type World = Awaited<ReturnType<typeof paused>>
const editing = (w: World, blocks = NEW, id = '$c') => w.core.facade.edit(w.conversation, w.tsOf(id), { blocks })
const closing = (w: World, id = '$c') => w.core.facade.close(w.conversation, w.tsOf(id))

describe('writes of the same request, in line', () => {
  it('an edit in the queue before the close: the close waits and takes the edit’s blocks', async () => {
    const w = await paused()
    const edit = editing(w)
    await settle()
    const close = closing(w)
    await settle()
    expect(w.jobs).toHaveLength(1)
    w.open()
    await edit
    expect(await close).toMatchObject({ text: 'Depois', blocks: cardBlocksView(NEW) })
    expect(w.jobs.map(written)).toEqual([
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: false },
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: true },
    ])
    await w.cleanup()
  })

  it('a close in the queue before the edit: the edit waits and keeps the request closed, with blocks and with only a text', async () => {
    const w = await paused()
    const close = closing(w)
    await settle()
    const edit = editing(w)
    await settle()
    const text = w.write.edit(w.conversation, w.tsOf('$c'), 'Só o texto')
    await settle()
    expect(w.jobs).toHaveLength(1)
    w.open()
    await Promise.all([close, edit, text])
    expect(w.jobs.map(written)).toEqual([
      { body: 'Antes', blocks: cardBlocksWire(OLD), closed: true },
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: true },
      { body: 'Só o texto', blocks: cardBlocksWire(NEW), closed: true },
    ])
    await w.cleanup()
  })

  it('an edit before the seal, also one of only the text: the seal takes what the edit left', async () => {
    const w = await paused()
    const text = w.write.edit(w.conversation, w.tsOf('$c'), 'Só o texto')
    await settle()
    const edit = editing(w)
    await settle()
    const seal = w.core.seal(CORE_ROOM, '$c')
    await settle()
    expect(w.jobs).toHaveLength(1)
    w.open()
    await Promise.all([text, edit, seal])
    expect(w.jobs.map(written)).toEqual([
      { body: 'Só o texto', blocks: cardBlocksWire(OLD), closed: false },
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: false },
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: true },
    ])
    await w.cleanup()
  })

  it('the seal before an edit: the edit keeps the request closed; a second seal and a close write nothing more', async () => {
    const w = await paused()
    const seal = w.core.seal(CORE_ROOM, '$c')
    await settle()
    const edit = editing(w)
    await settle()
    const again = w.core.seal(CORE_ROOM, '$c')
    const close = closing(w)
    await settle()
    expect(w.jobs).toHaveLength(1)
    w.open()
    await Promise.all([seal, edit, again])
    expect(await close).toMatchObject({ text: 'Depois', blocks: cardBlocksView(NEW) })
    expect(w.jobs.map(written)).toEqual([
      { body: 'Antes', blocks: cardBlocksWire(OLD), closed: true },
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: true },
    ])
    await w.cleanup()
  })

  it('a write that fails lets the next one go, from the content before it', async () => {
    const w = await paused([card('$c')], FAILED)
    const edit = editing(w)
    const failed = expect(edit).rejects.toMatchObject({ code: 'upstream_failed' })
    await settle()
    const close = closing(w)
    await settle()
    expect(w.jobs).toHaveLength(1)
    w.open()
    await failed
    await close
    expect(written(w.jobs[1])).toEqual({ body: 'Antes', blocks: cardBlocksWire(OLD), closed: true })
    await editing(w, LAST)
    expect(written(w.jobs[2])).toEqual({ body: 'Por fim', blocks: cardBlocksWire(LAST), closed: true })
    await w.cleanup()
  })

  it('two requests do not wait for each other', async () => {
    const w = await paused([card('$c'), card('$d')])
    const edit = editing(w)
    await settle()
    await editing(w, LAST, '$d')
    await closing(w, '$d')
    expect(w.jobs.slice(1).map(written)).toEqual([
      { body: 'Por fim', blocks: cardBlocksWire(LAST), closed: false },
      { body: 'Por fim', blocks: cardBlocksWire(LAST), closed: true },
    ])
    w.open()
    await edit
    await w.cleanup()
  })

  it('a request read from the server starts from the last accepted write until the server shows it, or a newer one', async () => {
    const replace = (id: string, at: number, blocks: CardBlock[]) => ({
      'm.relations': {
        'm.replace': {
          event_id: id, type: 'm.room.message', sender: CORE_ME, room_id: CORE_ROOM, origin_server_ts: at,
          content: { msgtype: BLOCK, body: '* x', 'm.new_content': { ...original, body: 'Servidor', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(blocks) } }, 'm.relates_to': { rel_type: 'm.replace', event_id: '$r' } },
        },
      },
    })
    const remote: Record<string, unknown> = { event_id: '$r', type: 'm.room.message', sender: CORE_ME, room_id: CORE_ROOM, origin_server_ts: 1_000, content: original }
    const w = await approvalCoreWorld({ server: { $r: remote } })
    const text = (t: string) => w.write.edit(w.conversation, w.tsOf('$r'), t)
    // Accepted at 2_000; the server's answer is still the original, then an older edit.
    await w.core.facade.edit(w.conversation, w.tsOf('$r'), { blocks: NEW })
    await text('um')
    expect(written(w.jobs[1])).toEqual({ body: 'um', blocks: cardBlocksWire(NEW), closed: false })
    remote.unsigned = replace('$older', 1_500, OLD)
    await text('dois')
    expect(written(w.jobs[2]).blocks).toEqual(cardBlocksWire(NEW))
    // An edit after it, which this process did not write.
    remote.unsigned = replace('$newer', 3_000, LAST)
    await text('três')
    expect(written(w.jobs[3]).blocks).toEqual(cardBlocksWire(LAST))
    await w.cleanup()
  })
})

describe('the close of a request that already has its answer', () => {
  it('seals it without waiting for itself, and answers with an edit that completed during the check', async () => {
    const g = gate()
    const reached = gate()
    const w = await approvalCoreWorld({
      events: [card('$c')], lag: true, readings: [ANSWERED],
      beforeRead: () => {
        reached.open()
        return g.wait
      },
    })
    const close = w.core.facade.close(w.conversation, w.tsOf('$c'))
    await reached.wait
    const edit = w.core.facade.edit(w.conversation, w.tsOf('$c'), { blocks: NEW })
    await settle()
    expect(w.jobs).toHaveLength(1)
    g.open()
    await edit
    const out = await close
    expect(out).toMatchObject({ text: 'Depois', blocks: cardBlocksView(NEW), approval: { state: 'answered' } })
    expect(w.jobs.map(written)).toEqual([
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: false },
      { body: 'Depois', blocks: cardBlocksWire(NEW), closed: true },
    ])
    await w.cleanup()
  })

  it('an already closed request answers with an edit that completed during the check', async () => {
    const g = gate()
    const reached = gate()
    const closed = { ...original, [BLOCK]: { ...original[BLOCK], closed: true } }
    const w = await approvalCoreWorld({
      events: [{ id: '$c', original, shown: closed }], lag: true,
      beforeRead: () => {
        reached.open()
        return g.wait
      },
    })
    const close = w.core.facade.close(w.conversation, w.tsOf('$c'))
    await reached.wait
    const edit = w.core.facade.edit(w.conversation, w.tsOf('$c'), { blocks: NEW })
    await settle()
    g.open()
    await edit
    expect(await close).toMatchObject({ text: 'Depois', blocks: cardBlocksView(NEW) })
    expect(w.jobs.map(written)).toEqual([{ body: 'Depois', blocks: cardBlocksWire(NEW), closed: true }])
    await w.cleanup()
  })
})

describe('what the line keeps', () => {
  it('no entry of a line that ended, failed or not, and at most `max` accepted writes', async () => {
    const writes = createRequestWrites(2)
    await Promise.allSettled([
      writes.run('a', () => Promise.resolve()),
      writes.run('a', () => Promise.reject(new Error('x'))),
      writes.run('b', () => Promise.resolve()),
    ])
    await settle()
    expect(writes.sizes()).toEqual({ lines: 0, accepted: 0 })
    for (const key of ['a', 'b', 'c', 'a']) writes.accept(key, { editId: '$' + key, shown: { key } })
    expect(writes.sizes().accepted).toBe(2)
    // The oldest left; the edit the server shows is the one accepted, so nothing is kept for it any more.
    expect(writes.shownOf('b', { read: true }, undefined)).toEqual({ read: true })
    expect(writes.shownOf('c', { read: true }, undefined)).toEqual({ key: 'c' })
    expect(writes.shownOf('c', { read: true }, { id: '$c', synced: true, at: 1 })).toEqual({ read: true })
    expect(writes.shownOf('c', { read: true }, undefined)).toEqual({ read: true })
    // The SDK's own copy of a write not yet in the sync does not end it.
    expect(writes.shownOf('a', { read: true }, { id: '$a', synced: false, at: 9 })).toEqual({ read: true })
    expect(writes.shownOf('a', { read: true }, { id: '$z', synced: false, at: 9 })).toEqual({ key: 'a' })
    expect(writes.sizes()).toEqual({ lines: 0, accepted: 1 })
  })
})
