import { describe, it, expect } from 'vitest'
import type { CardBlock } from '@tayet/shared'
import { buildApprovalEditContent, CARD_MAX_BYTES, cardBlocksWire, cardFallbackText, readCardBlocks, richTextContent } from '@tayet/shared/internal'
import { approvalBlocksOf, approvalFallbackOf, CARD_EDIT_TARGET, CardWriteError } from '../../src/core/cards'
import { cardBlocksView } from '../../src/core/card-blocks'
import type { WriteJob } from '../../src/core/send'
import { approvalCoreWorld, contentOf, CORE_ME, type CoreEvent } from '../support/approval-core'

// Blocks in an approval request: the creation, the edit (absent keeps them, null removes them, a list
// replaces them), the close with and without new content, and the seal, which repeats them; the size of the
// closing edit is checked before any write, never in the seal.

const OPTIONS = [
  { id: 'approve', label: 'Aprovar', style: 'primary' as const },
  { id: 'reject', label: 'Rejeitar' },
]
const ALICE = '@alice:test.local'
const ALICE_TOKEN = 'UALICEAAAAA'
const tokenOf = (u: string): string => (u === CORE_ME ? 'UME00000000' : u === ALICE ? ALICE_TOKEN : 'UOTHERAAAAA')
const BLOCK = 'io.tayet.approval'

const blocksOf = (raw: unknown[], markdown = false): CardBlock[] => approvalBlocksOf(raw, markdown)
const DEPLOY = blocksOf([{ type: 'header', text: 'Deploy 42' }, { type: 'section', text: 'Três serviços mudam.' }])
// Formatting, a container and a plan: what a byte-for-byte repetition must keep.
const RICH = blocksOf([
  { type: 'section', text: 'Muda **o banco** e o _cache_' },
  { type: 'container', title: 'Detalhes', subtitle: 'v2', is_collapsible: true, child_blocks: [{ type: 'section', fields: ['Serviço\napi', 'Risco\n**alto**'] }, { type: 'context', elements: [{ type: 'text', text: 'há 2 min' }] }] },
  { type: 'plan', title: 'Passos', tasks: [{ task_id: 'a', title: 'Migrar', status: 'complete', details: 'feito em `5s`' }, { task_id: 'b', title: 'Trocar', status: 'pending' }] },
], true)
const OTHER = blocksOf([{ type: 'alert', text: 'Novo plano', level: 'warning' }])

const card = (id: string, block: Record<string, unknown> = {}, body = 'Publicar?', shown?: Record<string, unknown>): CoreEvent => ({
  id,
  original: { msgtype: BLOCK, body, [BLOCK]: { options: OPTIONS, ...block } },
  ...(shown !== undefined && { shown }),
})
const shownWith = (body: string, block: Record<string, unknown>): Record<string, unknown> => ({ msgtype: BLOCK, body, [BLOCK]: { options: OPTIONS, ...block } })
const blockOf = (job: WriteJob | undefined): Record<string, unknown> => contentOf(job)[BLOCK] as Record<string, unknown>
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (err) {
    return err instanceof CardWriteError ? `card:${err.problem.code}` : (err as { code: string }).code
  }
}

describe('creation with blocks', () => {
  it('with a text: the text is the fallback, no format is sent, the answer carries the blocks and no rich', async () => {
    const w = await approvalCoreWorld({ tokenOf })
    const out = await w.core.facade.request(w.conversation, { text: 'Publicar o deploy?', rich: [{ t: 'p', children: [{ t: 'text', text: 'x' }] }], options: OPTIONS, blocks: DEPLOY })
    expect((w.jobs[0] as { content: unknown }).content).toEqual({ msgtype: BLOCK, body: 'Publicar o deploy?', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(DEPLOY) } })
    expect(out).toEqual({
      id: w.tsOf('$sent1'),
      conversation: w.conversation,
      author: 'UME00000000',
      text: 'Publicar o deploy?',
      blocks: cardBlocksView(DEPLOY),
      mentionsMe: false,
      reactions: [],
      approval: { options: OPTIONS, state: 'open' },
    })
    await w.cleanup()
  })

  it('without a text: the generated fallback, also when it is empty; without blocks a blank text is still refused', async () => {
    const w = await approvalCoreWorld({ tokenOf })
    const out = await w.core.facade.request(w.conversation, { text: approvalFallbackOf(DEPLOY), options: OPTIONS, blocks: DEPLOY })
    expect(out.text).toBe('Deploy 42\n\nTrês serviços mudam.')
    expect(contentOf(w.jobs[0]).body).toBe('Deploy 42\n\nTrês serviços mudam.')
    const empty = blocksOf([{ type: 'context', elements: [] }])
    expect(approvalFallbackOf(empty)).toBe('')
    const blank = await w.core.facade.request(w.conversation, { text: approvalFallbackOf(empty), options: OPTIONS, blocks: empty })
    expect(blank).toMatchObject({ text: '', blocks: [{ type: 'context', elements: [] }] })
    expect(await code(w.core.facade.request(w.conversation, { text: ' ', options: OPTIONS }))).toBe('invalid_argument')
    expect(w.jobs).toHaveLength(2)
    await w.cleanup()
  })

  it('`needed` and `answerers` stay in every content: the creation, the edit, the close and the seal', async () => {
    const w = await approvalCoreWorld({ tokenOf, joined: [ALICE, '@bob:test.local'] })
    const sent = await w.core.facade.request(w.conversation, { text: 'Publicar?', options: OPTIONS, blocks: DEPLOY, needed: 2, answerers: [ALICE_TOKEN, 'UOTHERAAAAA'] })
    expect(blockOf(w.jobs[0])).toEqual({ options: OPTIONS, needed: 2, answerers: [ALICE, '@bob:test.local'], blocks: cardBlocksWire(DEPLOY) })
    await w.core.facade.edit(w.conversation, sent.id, { blocks: OTHER })
    expect(blockOf(w.jobs[1])).toEqual({ options: OPTIONS, needed: 2, answerers: [ALICE, '@bob:test.local'], blocks: cardBlocksWire(OTHER) })
    await w.core.facade.close(w.conversation, sent.id)
    expect(blockOf(w.jobs[2])).toEqual({ options: OPTIONS, needed: 2, answerers: [ALICE, '@bob:test.local'], blocks: cardBlocksWire(OTHER), closed: true })
    const v = await approvalCoreWorld({ tokenOf, events: [card('$c', { needed: 2, answerers: [ALICE, '@bob:test.local'], blocks: cardBlocksWire(DEPLOY) })] })
    await v.core.seal('!room:test.local', '$c')
    expect(blockOf(v.jobs[0])).toEqual({ options: OPTIONS, needed: 2, answerers: [ALICE, '@bob:test.local'], blocks: cardBlocksWire(DEPLOY), closed: true })
    await w.cleanup()
    await v.cleanup()
  })
})

describe('a request in the place of another (prepare)', () => {
  const root: CoreEvent = { id: '$root', original: { msgtype: 'm.text', body: 'raiz' } }
  const relation = (job: WriteJob | undefined) => (job as unknown as { content: Record<string, unknown> }).content['m.relates_to']
  const prepare = (w: Awaited<ReturnType<typeof approvalCoreWorld>>, id: string) =>
    w.core.facade.prepare(w.conversation, { text: 'Novo?', options: OPTIONS, blocks: DEPLOY, inPlaceOf: w.tsOf(id) })

  it('goes in the same thread, by the message’s own relation, or at the top; nothing is sent before `send`', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [root, { ...card('$reply'), thread: '$root' }, card('$top')] })
    const [reply, top] = [await prepare(w, '$reply'), await prepare(w, '$top')]
    expect(w.jobs).toEqual([])
    expect(await reply.send()).toMatchObject({ thread: w.tsOf('$root'), blocks: cardBlocksView(DEPLOY) })
    expect(await top.send()).not.toHaveProperty('thread')
    expect(relation(w.jobs[0])).toMatchObject({ rel_type: 'm.thread', event_id: '$root' })
    expect(w.jobs[0]).toMatchObject({ thread: '$root' })
    expect(relation(w.jobs[1])).toBeUndefined()
    await w.cleanup()
  })

  it('a thread whose first message cannot be found is refused, never sent at the top', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [{ ...card('$reply'), thread: '$gone' }] })
    expect(await code(prepare(w, '$reply'))).toBe('message_not_found')
    expect(w.jobs).toEqual([])
    await w.cleanup()
  })
})

describe('the edit (absent keeps, null removes, a list replaces)', () => {
  const withBlocks = (id: string) => card(id, { blocks: cardBlocksWire(DEPLOY) }, 'Pedido com blocos')

  it('a list replaces all of them; without text the fallback is generated, also over a text of its own', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [withBlocks('$c')] })
    const ts = w.tsOf('$c')
    const out = await w.core.facade.edit(w.conversation, ts, { blocks: OTHER })
    expect((w.jobs[0] as { content: unknown }).content).toEqual({
      msgtype: BLOCK,
      body: '* Novo plano',
      'm.new_content': { msgtype: BLOCK, body: 'Novo plano', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(OTHER) } },
      'm.relates_to': { rel_type: 'm.replace', event_id: '$c' },
      'm.mentions': {},
    })
    expect(out).toMatchObject({ text: 'Novo plano', blocks: cardBlocksView(OTHER), editedAt: 2_000, approval: { state: 'open' } })
    expect(out).not.toHaveProperty('rich')
    await w.core.facade.edit(w.conversation, ts, { text: 'Com texto', blocks: DEPLOY })
    expect(contentOf(w.jobs[1])).toMatchObject({ body: 'Com texto', [BLOCK]: { blocks: cardBlocksWire(DEPLOY) } })
    await w.cleanup()
  })

  it('null removes them: the text with its format again', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [withBlocks('$c')] })
    const rich = [{ t: 'p' as const, children: [{ t: 'strong' as const, children: [{ t: 'text' as const, text: 'Só' }] }, { t: 'text' as const, text: ' texto' }] }]
    const out = await w.core.facade.edit(w.conversation, w.tsOf('$c'), { text: 'Só texto', rich, blocks: null })
    expect(contentOf(w.jobs[0])).toEqual({ msgtype: BLOCK, ...richTextContent('Só texto', rich), [BLOCK]: { options: OPTIONS } })
    expect(contentOf(w.jobs[0])).toHaveProperty('formatted_body')
    expect(out).toMatchObject({ text: 'Só texto', rich })
    expect(out).not.toHaveProperty('blocks')
    await w.cleanup()
  })

  it('absent (the PATCH without blocks): only the text changes, the blocks stay and the format is dropped', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [withBlocks('$c'), card('$closed', { blocks: cardBlocksWire(DEPLOY), closed: true })] })
    const rich = [{ t: 'p' as const, children: [{ t: 'strong' as const, children: [{ t: 'text' as const, text: 'Novo' }] }] }]
    const out = await w.write.edit(w.conversation, w.tsOf('$c'), 'Novo', rich)
    expect(contentOf(w.jobs[0])).toEqual({ msgtype: BLOCK, body: 'Novo', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(DEPLOY) } })
    expect(out).toMatchObject({ text: 'Novo', blocks: cardBlocksView(DEPLOY) })
    expect(out).not.toHaveProperty('rich')
    // A closed request keeps its close mark.
    await w.write.edit(w.conversation, w.tsOf('$closed'), 'Outro')
    expect(blockOf(w.jobs[1])).toEqual({ options: OPTIONS, blocks: cardBlocksWire(DEPLOY), closed: true })
    await w.cleanup()
  })

  it('null on a request with no blocks writes the same bytes as the text edit', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [card('$a'), card('$b')] })
    const rich = [{ t: 'p' as const, children: [{ t: 'em' as const, children: [{ t: 'text' as const, text: 'Novo' }] }] }]
    const a = await w.core.facade.edit(w.conversation, w.tsOf('$a'), { text: 'Novo', rich, blocks: null })
    const b = await w.write.edit(w.conversation, w.tsOf('$b'), 'Novo', rich)
    expect(JSON.stringify(w.jobs[0]).replaceAll('$a', '$b')).toBe(JSON.stringify(w.jobs[1]))
    expect({ ...a, id: '' }).toEqual({ ...b, id: '' })
    await w.cleanup()
  })

  it('null right after an edit with blocks that has not come back yet: the queued blocks go too', async () => {
    const w = await approvalCoreWorld({ tokenOf, lag: true, events: [card('$c')] })
    await w.core.facade.edit(w.conversation, w.tsOf('$c'), { text: 'Com', blocks: DEPLOY })
    await w.core.facade.edit(w.conversation, w.tsOf('$c'), { text: 'Sem', blocks: null })
    await w.core.facade.close(w.conversation, w.tsOf('$c'))
    expect(w.jobs.map((job) => 'blocks' in blockOf(job))).toEqual([true, false, false])
    await w.cleanup()
  })

  it('the target is checked before any write: someone else’s, a structured card, a text message', async () => {
    const w = await approvalCoreWorld({
      tokenOf,
      events: [
        { ...withBlocks('$theirs'), sender: '@a-zzzzzzzzzzzz:test.local' },
        { id: '$card', original: { msgtype: 'io.tayet.card', body: 'x', 'io.tayet.card': { blocks: [{ type: 'header', text: 'x' }] } } },
        { id: '$text', original: { msgtype: 'm.text', body: 'oi' } },
      ],
    })
    expect(await code(w.core.facade.edit(w.conversation, w.tsOf('$theirs'), { blocks: OTHER }))).toBe('not_own_message')
    expect(await code(w.core.facade.edit(w.conversation, w.tsOf('$card'), { blocks: OTHER }))).toBe('not_editable')
    expect(await code(w.core.facade.edit(w.conversation, w.tsOf('$text'), { blocks: null, text: 'x' }))).toBe('not_approval')
    expect(w.jobs).toEqual([])
    await w.cleanup()
  })
})

describe('the close and the seal', () => {
  const withBlocks = (id: string) => card(id, {}, 'Publicar?', shownWith('Pedido editado', { blocks: cardBlocksWire(DEPLOY) }))

  it('without new content: the current text and blocks; with text: the blocks stay; with blocks: they replace; null without text keeps the text', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [withBlocks('$a'), withBlocks('$b'), withBlocks('$c'), withBlocks('$d')] })
    const kept = await w.core.facade.close(w.conversation, w.tsOf('$a'))
    expect(contentOf(w.jobs[0])).toEqual({ msgtype: BLOCK, body: 'Pedido editado', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(DEPLOY), closed: true } })
    expect(kept).toMatchObject({ text: 'Pedido editado', blocks: cardBlocksView(DEPLOY), editedAt: 2_000 })
    expect(kept).not.toHaveProperty('rich')
    await w.core.facade.close(w.conversation, w.tsOf('$b'), 'Encerrado', [{ t: 'p', children: [{ t: 'text', text: 'Encerrado' }] }])
    expect(contentOf(w.jobs[1])).toEqual({ msgtype: BLOCK, body: 'Encerrado', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(DEPLOY), closed: true } })
    const replaced = await w.core.facade.close(w.conversation, w.tsOf('$c'), undefined, undefined, OTHER)
    expect(contentOf(w.jobs[2])).toEqual({ msgtype: BLOCK, body: 'Novo plano', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(OTHER), closed: true } })
    expect(replaced).toMatchObject({ text: 'Novo plano', blocks: cardBlocksView(OTHER) })
    const removed = await w.core.facade.close(w.conversation, w.tsOf('$d'), undefined, undefined, null)
    expect(contentOf(w.jobs[3])).toEqual({ msgtype: BLOCK, body: 'Pedido editado', [BLOCK]: { options: OPTIONS, closed: true } })
    expect(removed).not.toHaveProperty('blocks')
    await w.cleanup()
  })

  it('the seal repeats the blocks, the target read from the timeline and from the server', async () => {
    const shown = shownWith('Pedido editado', { blocks: cardBlocksWire(DEPLOY) })
    const original = { msgtype: BLOCK, body: 'Publicar?', [BLOCK]: { options: OPTIONS } }
    const w = await approvalCoreWorld({
      tokenOf,
      events: [withBlocks('$local')],
      server: {
        $remote: {
          event_id: '$remote',
          type: 'm.room.message',
          sender: CORE_ME,
          room_id: '!room:test.local',
          origin_server_ts: 1_000,
          content: original,
          unsigned: {
            'm.relations': {
              'm.replace': { event_id: '$edit', type: 'm.room.message', sender: CORE_ME, room_id: '!room:test.local', origin_server_ts: 1_500, content: { msgtype: BLOCK, body: '* Pedido editado', 'm.new_content': shown, 'm.relates_to': { rel_type: 'm.replace', event_id: '$remote' } } },
            },
          },
        },
      },
    })
    await w.core.seal('!room:test.local', '$local')
    await w.core.seal('!room:test.local', '$remote')
    const expected = { msgtype: BLOCK, body: 'Pedido editado', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(DEPLOY), closed: true } }
    expect(contentOf(w.jobs[0])).toEqual(expected)
    expect(contentOf(w.jobs[1])).toEqual(expected)
    expect((w.jobs[1] as { content: Record<string, unknown> }).content['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: '$remote' })
    await w.cleanup()
  })

  it('blocks that do not read count as none: the request closes and seals with its text, and never throws', async () => {
    const throwing: Record<string, unknown> = { options: OPTIONS }
    Object.defineProperty(throwing, 'blocks', { enumerable: true, get: () => { throw new Error('unreadable') } })
    const w = await approvalCoreWorld({
      tokenOf,
      events: [
        card('$bad', {}, 'Publicar?', shownWith('Texto atual', { blocks: [{ type: 'nope' }] })),
        card('$sealbad', {}, 'Publicar?', shownWith('Texto atual', { blocks: 'x' })),
        card('$throws', {}, 'Publicar?', { msgtype: BLOCK, body: 'Texto guardado', [BLOCK]: throwing }),
      ],
    })
    const out = await w.core.facade.close(w.conversation, w.tsOf('$bad'))
    expect(contentOf(w.jobs[0])).toEqual({ msgtype: BLOCK, body: 'Texto atual', [BLOCK]: { options: OPTIONS, closed: true } })
    expect(out).not.toHaveProperty('blocks')
    await w.core.seal('!room:test.local', '$sealbad')
    expect(contentOf(w.jobs[1])).toEqual({ msgtype: BLOCK, body: 'Texto atual', [BLOCK]: { options: OPTIONS, closed: true } })
    await w.core.seal('!room:test.local', '$throws')
    expect(contentOf(w.jobs[2])).toEqual({ msgtype: BLOCK, body: 'Texto guardado', [BLOCK]: { options: OPTIONS, closed: true } })
    await w.cleanup()
  })

  it('an edit that completes while the close checks the answers is what the close keeps', async () => {
    let paused = false
    let reached!: () => void
    let release!: () => void
    const atCheck = new Promise<void>((r) => (reached = r))
    const gate = new Promise<void>((r) => (release = r))
    const w = await approvalCoreWorld({
      tokenOf,
      events: [withBlocks('$p')],
      beforeRead: async () => {
        if (!paused) return
        reached()
        await gate
      },
    })
    paused = true
    const closing = w.core.facade.close(w.conversation, w.tsOf('$p'))
    await atCheck
    paused = false
    await w.core.facade.edit(w.conversation, w.tsOf('$p'), { blocks: OTHER })
    release()
    const out = await closing
    expect(w.jobs).toHaveLength(2)
    expect(contentOf(w.jobs[1])).toEqual({ msgtype: BLOCK, body: 'Novo plano', [BLOCK]: { options: OPTIONS, blocks: cardBlocksWire(OTHER), closed: true } })
    expect(out).toMatchObject({ text: 'Novo plano', blocks: cardBlocksView(OTHER) })
    await w.cleanup()
  })

  it('byte for byte: the blocks of the close and of the seal are the ones of the edit before them, in the contract’s key order', async () => {
    const named = { needed: 2, answerers: [ALICE, '@bob:test.local'] }
    const w = await approvalCoreWorld({ tokenOf, events: [card('$a', named), card('$b', named)] })
    for (const id of ['$a', '$b']) await w.core.facade.edit(w.conversation, w.tsOf(id), { blocks: RICH })
    await w.core.facade.close(w.conversation, w.tsOf('$a'))
    await w.core.seal('!room:test.local', '$b')
    const [editA, editB, close, seal] = w.jobs.map((j) => JSON.stringify(blockOf(j).blocks))
    expect(close).toBe(editA)
    expect(seal).toBe(editB)
    // Formatting survives (a format and a formatted body inside the blocks).
    expect(close).toContain('formatted_body')
    for (const job of w.jobs.slice(2)) {
      const content = (job as { content: Record<string, unknown> }).content
      expect(Object.keys(content)).toEqual(['msgtype', 'body', 'm.new_content', 'm.relates_to', 'm.mentions'])
      expect(Object.keys(contentOf(job))).toEqual(['msgtype', 'body', BLOCK])
      expect(Object.keys(blockOf(job))).toEqual(['options', 'needed', 'answerers', 'blocks', 'closed'])
      expect(contentOf(job).body).toBe(cardFallbackText(RICH))
    }
    await w.cleanup()
  })

  it('byte for byte: kept blocks go out as stored, also a fenced code with trailing blank lines that a new read would change', async () => {
    const fenced = blocksOf([{ type: 'section', text: 'Saída:\n\n```\nfeito\n\n\n```' }, { type: 'section', fields: ['```\nx\n\n```'] }], true)
    const stored = cardBlocksWire(fenced)
    // What a read and a new serialization would write is not what was stored: the test guards a real change.
    const reread = readCardBlocks(structuredClone(stored))
    expect('blocks' in reread && JSON.stringify(cardBlocksWire(reread.blocks))).not.toBe(JSON.stringify(stored))
    const shown = () => shownWith('Pedido', { blocks: structuredClone(stored) })
    const w = await approvalCoreWorld({ tokenOf, events: [card('$f', {}, 'Pedido', shown()), card('$g', {}, 'Pedido', shown()), card('$h', {}, 'Pedido', shown())] })
    await w.core.facade.close(w.conversation, w.tsOf('$f'))
    await w.write.edit(w.conversation, w.tsOf('$g'), 'Só o texto')
    await w.core.seal('!room:test.local', '$h')
    expect(w.jobs).toHaveLength(3)
    for (const job of w.jobs) expect(JSON.stringify(blockOf(job).blocks)).toBe(JSON.stringify(stored))
    await w.cleanup()
  })
})

// ── Size: the closing edit is the largest content a request can become ──────────────────────────────
// Blocks whose closing edit (for `target`) has exactly `bytes` bytes. ASCII only: one character, one byte.
function sizedBlocks(bytes: number, target: string, text = 'Pedido'): CardBlock[] {
  const filler = (n: number) => Array.from({ length: Math.floor(n / 2900) }, () => ({ type: 'section', text: 'a'.repeat(2900) }))
  const make = (pad: number) => blocksOf([...filler(bytes - 500),{ type: 'section', text: 'b'.repeat(pad) }])
  const size = (blocks: CardBlock[]) => Buffer.byteLength(JSON.stringify(buildApprovalEditContent(text, undefined, OPTIONS, true, target, undefined, undefined, blocks)))
  const pad = 10 + bytes - size(make(10))
  const blocks = make(pad)
  expect(size(blocks)).toBe(bytes)
  return blocks
}

describe('size (the closing edit)', () => {
  it('a request that fits as an edit but not as its closing edit is refused at the creation, nothing queued', async () => {
    const w = await approvalCoreWorld({ tokenOf })
    const over = sizedBlocks(CARD_MAX_BYTES + 1, CARD_EDIT_TARGET)
    const open = Buffer.byteLength(JSON.stringify(buildApprovalEditContent('Pedido', undefined, OPTIONS, false, CARD_EDIT_TARGET, undefined, undefined, over)))
    expect(open).toBeLessThanOrEqual(CARD_MAX_BYTES)
    expect(await code(w.core.facade.request(w.conversation, { text: 'Pedido', options: OPTIONS, blocks: over }))).toBe('card:too_large')
    expect(w.jobs).toEqual([])
    expect(w.watch.size).toBe(0)
    // At the limit: created, closed with the same blocks given again, and sealed.
    const at = sizedBlocks(CARD_MAX_BYTES, CARD_EDIT_TARGET)
    expect(await code(w.core.facade.request(w.conversation, { text: 'Pedido', options: OPTIONS, blocks: at }))).toBe('ok')
    expect(w.jobs).toHaveLength(1)
    await w.cleanup()
  })

  it('the same in the edit; a request at the limit closes and seals', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [card('$c', {}, 'Pedido'), card('$d', {}, 'Pedido'), card('$e', {}, 'Pedido')] })
    expect(await code(w.core.facade.edit(w.conversation, w.tsOf('$c'), { text: 'Pedido', blocks: sizedBlocks(CARD_MAX_BYTES + 1, '$c') }))).toBe('card:too_large')
    expect(w.jobs).toEqual([])
    const at = (id: string) => sizedBlocks(CARD_MAX_BYTES, id)
    expect(await code(w.core.facade.edit(w.conversation, w.tsOf('$c'), { text: 'Pedido', blocks: at('$c') }))).toBe('ok')
    expect(await code(w.core.facade.close(w.conversation, w.tsOf('$c')))).toBe('ok')
    expect(await code(w.core.facade.close(w.conversation, w.tsOf('$d'), 'Pedido', undefined, at('$d')))).toBe('ok')
    expect(await code(w.core.facade.edit(w.conversation, w.tsOf('$e'), { text: 'Pedido', blocks: at('$e') }))).toBe('ok')
    await w.core.seal('!room:test.local', '$e')
    expect(w.jobs).toHaveLength(5)
    expect(Buffer.byteLength(JSON.stringify((w.jobs[4] as { content: unknown }).content))).toBe(CARD_MAX_BYTES)
    await w.cleanup()
  })

  it('a 5 KiB text on a request that keeps its blocks is refused as the fallback, in the edit and in the close; nothing queued', async () => {
    const w = await approvalCoreWorld({ tokenOf, events: [card('$c', { blocks: cardBlocksWire(DEPLOY) })] })
    const long = 'x'.repeat(5 * 1024)
    expect(await code(w.write.edit(w.conversation, w.tsOf('$c'), long))).toBe('card:fallback_too_large')
    expect(await code(w.core.facade.close(w.conversation, w.tsOf('$c'), long))).toBe('card:fallback_too_large')
    expect(await code(w.core.facade.request(w.conversation, { text: long, options: OPTIONS, blocks: DEPLOY }))).toBe('card:fallback_too_large')
    expect(w.jobs).toEqual([])
    await w.cleanup()
  })

  it('the seal is never checked: a stored request over the limit is still sealed', async () => {
    const huge = cardBlocksWire(sizedBlocks(CARD_MAX_BYTES + 200, '$c'))
    const w = await approvalCoreWorld({ tokenOf, events: [card('$c', { blocks: huge }, 'Pedido'), card('$d', { blocks: huge }, 'Pedido')] })
    await w.core.seal('!room:test.local', '$c')
    expect(blockOf(w.jobs[0])).toMatchObject({ blocks: huge, closed: true })
    // A close without new content is not checked either.
    expect(await code(w.core.facade.close(w.conversation, w.tsOf('$d')))).toBe('ok')
    expect(w.jobs).toHaveLength(2)
    await w.cleanup()
  })
})
