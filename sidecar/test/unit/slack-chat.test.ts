import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ALICE, DM, GENERAL, ME, TOKEN, call, createWorld, idLeaks, message, refusal, refusalData, startSlack, type SlackHarness } from '../support/slack-world'
import { fakeApprovals } from '../support/slack-approvals'
import { fakeStructured } from '../support/slack-structured'
import { approvalCoreWorld, contentOf } from '../support/approval-core'

// chat.postMessage / update / delete through the real @slack/web-api (PLANO-AGENTES §0.3.12 items 4, 7, 11).

let h: SlackHarness
beforeEach(async () => {
  h = await startSlack()
})
afterEach(() => h.close())

const ok = async (method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const res = await call(h.client(), method, args)
  expect(idLeaks(res)).toEqual([])
  return res
}
const posts = () => h.world.calls.filter((c) => c.op === 'post')

describe('chat.postMessage', () => {
  it('mrkdwn → rich + mentions; the answer is { channel, ts, message } as a read shows it', async () => {
    const res = await ok('chat.postMessage', { channel: GENERAL.id, text: 'oi <@UALICEAAAAA>, o *deploy* saiu' })
    expect(posts()).toEqual([
      {
        op: 'post',
        conversation: GENERAL.id,
        text: 'oi @Alice Souza, o deploy saiu',
        rich: [{ t: 'p', children: [{ t: 'text', text: 'oi @Alice Souza, o ' }, { t: 'strong', children: [{ t: 'text', text: 'deploy' }] }, { t: 'text', text: ' saiu' }] }],
        mentions: [ALICE.id],
      },
    ])
    expect(res).toMatchObject({ channel: GENERAL.id, ts: expect.stringMatching(/^\d+\.\d{6}$/) as unknown, message: { type: 'message', user: ME.id, text: 'oi <@UALICEAAAAA>, o *deploy* saiu' } })
    expect(res).not.toHaveProperty('response_metadata.warnings')
  })

  it('the WebClient helper; mrkdwn: false sends the text as is (escapes decoded)', async () => {
    const res = await h.client().chat.postMessage({ channel: DM.id, text: '*literal* &amp; <@UALICEAAAAA>', mrkdwn: false })
    expect(res.ok).toBe(true)
    expect(posts()[0]).toEqual({ op: 'post', conversation: DM.id, text: '*literal* & <@UALICEAAAAA>' })
  })

  it('thread_ts → the native thread; an unknown thread → thread_not_found', async () => {
    await ok('chat.postMessage', { channel: GENERAL.id, text: 'na thread', thread_ts: '1730000100.000100' })
    expect(posts()[0]).toMatchObject({ thread: '1730000100.000100' })
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'x', thread_ts: '1730009999.000999' })).toBe('thread_not_found')
  })

  it('the ignored arguments come back as warnings (P6: the agent speaks as itself)', async () => {
    const res = await ok('chat.postMessage', { channel: GENERAL.id, text: 'x', username: 'Outro', icon_emoji: ':robot_face:', icon_url: 'https://ex.com/i.png', as_user: true, reply_broadcast: true })
    expect(res.response_metadata).toMatchObject({
      warnings: ['ignored_argument:reply_broadcast', 'ignored_argument:username', 'ignored_argument:icon_url', 'ignored_argument:icon_emoji', 'ignored_argument:as_user'],
    })
  })

  it('blocks with no text are flattened; actions dropped with blocks_unsupported:actions', async () => {
    const res = await ok('chat.postMessage', {
      channel: GENERAL.id,
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: 'Relatório' } },
        { type: 'section', text: { type: 'mrkdwn', text: 'tudo *ok*' } },
        { type: 'divider' },
        { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Aprovar' }, action_id: 'a' }] },
      ],
    })
    expect(posts()[0]).toMatchObject({ text: 'Relatório\n\ntudo ok' })
    expect(res.response_metadata).toMatchObject({ warnings: ['blocks_unsupported:actions'] })
    expect(res.message).not.toHaveProperty('blocks')
  })

  it('text wins over blocks', async () => {
    await ok('chat.postMessage', { channel: GENERAL.id, text: 'o texto', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'o bloco' } }] })
    expect(posts()[0]).toMatchObject({ text: 'o texto' })
  })

  it('refusals: no text → no_text; unknown channel → channel_not_found; too long → msg_too_long; an id in the text → invalid_arguments before any effect', async () => {
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id })).toBe('no_text')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: '   ' })).toBe('no_text')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [{ type: 'divider' }] })).toBe('no_text')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: 'CNOTHEREAAA', text: 'x' })).toBe('channel_not_found')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'x'.repeat(33 * 1024) })).toBe('msg_too_long')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'fale com @bob:server.example' })).toBe('invalid_arguments')
    expect(posts()).toEqual([])
  })

  it('an id shape in the text: the platform error carries one line per finding in response_metadata.messages, never the text', async () => {
    const data = await refusalData(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'fale com @bob:server.example em !sala:server.example' })
    expect(data).toEqual({
      ok: false,
      error: 'invalid_arguments',
      response_metadata: { messages: ['[ERROR] content looks like an internal id: user_id', '[ERROR] content looks like an internal id: conversation_id'] },
    })
    expect(JSON.stringify(data)).not.toContain('@bob')
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'slack chat.postMessage', path: '$.text', pattern: 'mxid' })
    expect(posts()).toEqual([])
  })

  it('a probe finding that is not an id shape (a word of the deny list in the channel) stays internal_error, with no messages', async () => {
    const data = await refusalData(h.client(), 'chat.postMessage', { channel: 'verify-room', text: 'ask @alice:tayet.local' })
    expect(data).toMatchObject({ ok: false, error: 'internal_error' })
    expect(data).not.toHaveProperty('response_metadata.messages')
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'slack chat.postMessage', path: '$.conversation', pattern: 'verify' })
    expect(posts()).toEqual([])
  })

  it('an id shape in the channel (the structural scan) stays internal_error with no messages, alone or with an id shape in the text', async () => {
    for (const text of ['ok', 'ask @alice:tayet.local']) {
      const data = await refusalData(h.client(), 'chat.postMessage', { channel: '!abc:tayet.local', text })
      expect(data).toMatchObject({ ok: false, error: 'internal_error' })
      expect(data).not.toHaveProperty('response_metadata.messages')
    }
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'slack chat.postMessage', path: '$.conversation', pattern: 'room-id' })
    expect(posts()).toEqual([])
  })

  it('an scp address in the text is not a user id: the post happens; a user id is still refused before any effect', async () => {
    const text = 'scp dev@build-host:project/test/goldens/home.png .'
    // Not through ok(): its net is the full pattern set, where this address still flags by design.
    const res = await call(h.client(), 'chat.postMessage', { channel: GENERAL.id, text })
    expect(res).toMatchObject({ ok: true, message: { text } })
    expect(posts()).toMatchObject([{ op: 'post', conversation: GENERAL.id, text }])
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'ask @alice:tayet.local' })).toBe('invalid_arguments')
    expect(posts()).toHaveLength(1)
  })
})

describe('chat.update / chat.delete', () => {
  it('update: own message, mrkdwn → rich; someone else’s → cant_update_message', async () => {
    const posted = await ok('chat.postMessage', { channel: GENERAL.id, text: 'rascunho' })
    const res = await ok('chat.update', { channel: GENERAL.id, ts: posted.ts, text: '_final_' })
    expect(res).toMatchObject({ channel: GENERAL.id, ts: posted.ts, text: '_final_', message: { text: '_final_', edited: { user: ME.id } } })
    expect(h.world.calls.find((c) => c.op === 'edit')).toMatchObject({ text: 'final', rich: [{ t: 'p', children: [{ t: 'em', children: [{ t: 'text', text: 'final' }] }] }] })
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts: '1730000100.000100', text: 'x' })).toBe('cant_update_message')
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts: '1730009999.000999', text: 'x' })).toBe('message_not_found')
  })

  it('update with an id shape in the text → invalid_arguments with its line, nothing edited', async () => {
    const posted = await ok('chat.postMessage', { channel: GENERAL.id, text: 'rascunho' })
    const data = await refusalData(h.client(), 'chat.update', { channel: GENERAL.id, ts: posted.ts, text: 'ver mxc://server.example/m' })
    expect(data).toEqual({ ok: false, error: 'invalid_arguments', response_metadata: { messages: ['[ERROR] content looks like an internal id: media_address'] } })
    expect(h.logs).toContainEqual({ evt: 'leak-blocked', where: 'slack chat.update', path: '$.text', pattern: 'mxc-uri' })
    expect(h.world.calls.filter((c) => c.op === 'edit')).toEqual([])
  })

  it('delete: own message; someone else’s → cant_delete_message; unknown → message_not_found', async () => {
    const posted = await ok('chat.postMessage', { channel: GENERAL.id, text: 'apagar' })
    expect(await ok('chat.delete', { channel: GENERAL.id, ts: posted.ts })).toMatchObject({ ok: true, channel: GENERAL.id, ts: posted.ts })
    expect(h.world.calls.find((c) => c.op === 'remove')).toEqual({ op: 'remove', conversation: GENERAL.id, ts: posted.ts })
    expect(await refusal(h.client(), 'chat.delete', { channel: GENERAL.id, ts: '1730000100.000100' })).toBe('cant_delete_message')
    expect(await refusal(h.client(), 'chat.delete', { channel: GENERAL.id, ts: '1730009999.000999' })).toBe('message_not_found')
  })
})

describe('the markdown block and markdown_text', () => {
  const MD = '**bold** and\n- one\n- two'
  const RICH = [
    { t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'bold' }] }, { t: 'text', text: ' and' }] },
    { t: 'ul', items: [[{ t: 'p', children: [{ t: 'text', text: 'one' }] }], [{ t: 'p', children: [{ t: 'text', text: 'two' }] }]] },
  ]
  const SENT = { text: 'bold and\n\n- one\n- two', rich: RICH }

  it('blocks with a markdown block: standard Markdown, no warning', async () => {
    const res = await ok('chat.postMessage', { channel: GENERAL.id, blocks: [{ type: 'markdown', text: MD }] })
    expect(posts()).toEqual([{ op: 'post', conversation: GENERAL.id, ...SENT }])
    expect(res).not.toHaveProperty('response_metadata.warnings')
  })

  it('text + a markdown block: the block is the content', async () => {
    await ok('chat.postMessage', { channel: GENERAL.id, text: 'the fallback', blocks: [{ type: 'markdown', text: MD }] })
    expect(posts()).toEqual([{ op: 'post', conversation: GENERAL.id, ...SENT }])
  })

  it('text + a section block, no markdown block: the text wins, as before', async () => {
    await ok('chat.postMessage', { channel: GENERAL.id, text: 'the *text*', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'the block' } }] })
    expect(posts()[0]).toMatchObject({ text: 'the text' })
  })

  it('a mention outside code is resolved into mentions; inside backticks it stays literal', async () => {
    await ok('chat.postMessage', { channel: GENERAL.id, blocks: [{ type: 'markdown', text: 'hi <@UALICEAAAAA>, see `<@UALICEAAAAA>`' }] })
    expect(posts()).toEqual([
      { op: 'post', conversation: GENERAL.id, text: 'hi @Alice Souza, see <@UALICEAAAAA>', rich: [{ t: 'p', children: [{ t: 'text', text: 'hi @Alice Souza, see ' }, { t: 'code', text: '<@UALICEAAAAA>' }] }], mentions: [ALICE.id] },
    ])
  })

  it('a markdown block with an empty text as the only content → no_text', async () => {
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, blocks: [{ type: 'markdown', text: '' }] })).toBe('no_text')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, text: 'x', blocks: [{ type: 'markdown', text: '  ' }] })).toBe('no_text')
    expect(posts()).toEqual([])
  })

  it('markdown_text alone: the same content as one markdown block, on chat.postMessage and chat.update', async () => {
    const posted = await ok('chat.postMessage', { channel: GENERAL.id, markdown_text: MD })
    expect(posts()).toEqual([{ op: 'post', conversation: GENERAL.id, ...SENT }])
    await ok('chat.update', { channel: GENERAL.id, ts: posted.ts, markdown_text: MD })
    expect(h.world.calls.filter((c) => c.op === 'edit')).toEqual([{ op: 'edit', conversation: GENERAL.id, ts: posted.ts, ...SENT }])
  })

  it('markdown_text with text or with blocks → markdown_text_conflict; not a string → invalid_arguments; nothing sent', async () => {
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, markdown_text: MD, text: 'x' })).toBe('markdown_text_conflict')
    expect(await refusal(h.client(), 'chat.postMessage', { channel: GENERAL.id, markdown_text: MD, blocks: [{ type: 'divider' }] })).toBe('markdown_text_conflict')
    // A non-string only exists in a JSON body (the WebClient's form body turns any value into a string).
    const json = async (body: Record<string, unknown>) =>
      (await (await fetch(`${h.url}/slack/api/chat.postMessage`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as Record<string, unknown>
    expect(await json({ channel: GENERAL.id, markdown_text: 42 })).toEqual({ ok: false, error: 'invalid_arguments' })
    expect(await json({ channel: GENERAL.id, markdown_text: { text: MD } })).toEqual({ ok: false, error: 'invalid_arguments' })
    const posted = await ok('chat.postMessage', { channel: GENERAL.id, text: 'draft' })
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts: posted.ts, markdown_text: MD, text: 'x' })).toBe('markdown_text_conflict')
    expect(posts()).toHaveLength(1)
    expect(h.world.calls.filter((c) => c.op === 'edit')).toEqual([])
  })
})

describe('the markdown block on an approval card', () => {
  let dir: string
  let card: SlackHarness
  afterEach(async () => {
    await card.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('text + an actions block + a markdown block: the card request comes from the blocks, not from the text', async () => {
    dir = await mkdtemp(join(tmpdir(), 'slack-chat-md-'))
    const world = createWorld()
    const approvals = fakeApprovals(world)
    card = await startSlack({ world, approvals, cardsFile: join(dir, 'slack-cards.json') })
    await call(card.client(), 'chat.postMessage', {
      channel: GENERAL.id,
      text: 'the fallback',
      blocks: [
        { type: 'markdown', text: 'Ship **2.1**?' },
        { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Yes' }, action_id: 'yes' }, { type: 'button', text: { type: 'plain_text', text: 'No' }, action_id: 'no' }] },
      ],
    })
    expect(approvals.calls.filter((c) => c.op === 'request')).toEqual([
      {
        op: 'request',
        conversation: GENERAL.id,
        text: 'Ship 2.1?',
        rich: [{ t: 'p', children: [{ t: 'text', text: 'Ship ' }, { t: 'strong', children: [{ t: 'text', text: '2.1' }] }, { t: 'text', text: '?' }] }],
        options: [
          { id: 'yes', label: 'Yes' },
          { id: 'no', label: 'No' },
        ],
      },
    ])
  })
})

// The real approval core under the layer: chat.update on a request created with blocks by the native API
// edits the text and closes the request, and both writes keep the blocks; a text over the fallback limit is
// msg_too_long, with nothing written.
describe('chat.update on a request with blocks', () => {
  it('the text edit and the close keep the blocks; an over-long fallback → msg_too_long', async () => {
    const core = await approvalCoreWorld({ conversation: GENERAL.id, meToken: ME.id })
    const world = createWorld()
    world.write = core.write
    await h.close()
    h = await startSlack({ world, approvals: core.core.facade })
    const create = async (): Promise<string> => {
      const res = await fetch(`${h.url}/v1/conversations/${GENERAL.id}/approvals`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Publicar?', blocks: [{ type: 'header', text: 'Deploy 42' }], options: [{ id: 'yes', label: 'Yes' }] }),
      })
      expect(res.status).toBe(200)
      const id = ((await res.json()) as { id: string }).id
      // What the read side would show of the agent's own request.
      world.messages.set(GENERAL.id, [message({ id, author: ME.id, text: 'Publicar?', approval: { options: [{ id: 'yes', label: 'Yes' }], state: 'open' } }), ...(world.messages.get(GENERAL.id) ?? [])])
      return id
    }
    const [ts, long] = [await create(), await create()]
    const blocks = [{ type: 'header', text: 'Deploy 42' }]
    const res = await ok('chat.update', { channel: GENERAL.id, ts, text: 'Publicado *por outra via*' })
    expect(res).toMatchObject({ channel: GENERAL.id, ts })
    const edit = { msgtype: 'io.tayet.approval', body: 'Publicado por outra via', 'io.tayet.approval': { options: [{ id: 'yes', label: 'Yes' }], blocks } }
    expect(contentOf(core.jobs[2])).toEqual(edit)
    expect(contentOf(core.jobs[3])).toEqual({ ...edit, 'io.tayet.approval': { ...edit['io.tayet.approval'], closed: true } })
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts: long, text: 'x'.repeat(5 * 1024) })).toBe('msg_too_long')
    expect(core.jobs).toHaveLength(4)
    expect(h.logs.some((l) => l.evt === 'api-error')).toBe(false)
    await core.cleanup()
  })

  it('with the cards facade: a plain update takes the blocks out in the one edit, with the format back; a new card goes in the same thread', async () => {
    const options = [{ id: 'yes', label: 'Yes' }]
    const wire = [{ type: 'header', text: 'Deploy 42' }]
    const request = (id: string, thread?: string) => ({ id, original: { msgtype: 'io.tayet.approval', body: 'Publicar?', 'io.tayet.approval': { options, blocks: wire } }, ...(thread !== undefined && { thread }) })
    const core = await approvalCoreWorld({ conversation: GENERAL.id, meToken: ME.id, events: [{ id: '$root', original: { msgtype: 'm.text', body: 'raiz' } }, request('$a'), request('$b', '$root'), request('$c', '$gone')] })
    const world = createWorld()
    world.write = core.write
    const shown = (id: string) => message({ id: core.tsOf(id), author: ME.id, text: 'Publicar?', blocks: [{ type: 'header', text: 'Deploy 42' }], approval: { options, state: 'open' } })
    world.messages.set(GENERAL.id, ['$a', '$b', '$c'].map(shown))
    await h.close()
    h = await startSlack({ world, approvals: core.core.facade, cards: fakeStructured(world) })
    // The text over the fallback limit is no problem once there are no blocks.
    const res = await ok('chat.update', { channel: GENERAL.id, ts: core.tsOf('$a'), text: `*Publicado* ${'x'.repeat(5 * 1024)}` })
    expect(res.message).not.toHaveProperty('blocks')
    expect(core.jobs).toHaveLength(2)
    expect(contentOf(core.jobs[0])).toMatchObject({ body: `Publicado ${'x'.repeat(5 * 1024)}`, formatted_body: expect.stringContaining('<strong>Publicado</strong>') as unknown, 'io.tayet.approval': { options } })
    for (const job of core.jobs) expect(contentOf(job)['io.tayet.approval']).not.toHaveProperty('blocks')
    expect(contentOf(core.jobs[1])['io.tayet.approval']).toEqual({ options, closed: true })
    // Other buttons, in a thread.
    const blocks = [{ type: 'alert', text: { type: 'plain_text', text: 'Novo' } }, { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Ok' }, action_id: 'ok' }] }]
    core.jobs.length = 0
    expect((await ok('chat.update', { channel: GENERAL.id, ts: core.tsOf('$b'), blocks })).message).toMatchObject({ thread_ts: core.tsOf('$root'), blocks: [{ type: 'alert', text: { type: 'plain_text', text: 'Novo' }, level: 'default' }] })
    expect(core.jobs.map((job) => (job as { thread?: string }).thread)).toEqual([undefined, '$root'])
    // Its thread cannot be found: nothing is closed or sent.
    core.jobs.length = 0
    expect(await refusal(h.client(), 'chat.update', { channel: GENERAL.id, ts: core.tsOf('$c'), blocks })).toBe('thread_not_found')
    expect(core.jobs).toEqual([])
    await core.cleanup()
  })
})

// The real approval core under the layer, with the cards facade and the layer's file of cards on disk.
describe('chat.update on a request with blocks: the order of the effects and the refusals', () => {
  const OPTIONS = [{ id: 'yes', label: 'Yes' }]
  const PERSON = '@alice:test.local'
  const ID = '@u-abcdefghijkl:chat.example.com'
  const buttons = (id: string, label: string) => ({ type: 'actions', block_id: 'b', elements: [{ type: 'button', text: { type: 'plain_text', text: label }, action_id: id }] })
  const ALERT = { type: 'alert', text: { type: 'plain_text', text: 'Novo' } }
  let dir: string
  let core: Awaited<ReturnType<typeof approvalCoreWorld>>
  let accepted: (n: number) => void
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'slack-chat-core-'))
    accepted = () => {}
    const request = (id: string, thread?: string) => ({
      id,
      original: { msgtype: 'io.tayet.approval', body: 'Publicar?', 'io.tayet.approval': { options: OPTIONS, blocks: [{ type: 'header', text: 'Deploy 42' }] } },
      ...(thread !== undefined && { thread }),
    })
    core = await approvalCoreWorld({
      conversation: GENERAL.id,
      meToken: ME.id,
      joined: [PERSON],
      tokenOf: (u) => (u === PERSON ? ALICE.id : ME.id),
      events: [{ id: '$root', original: { msgtype: 'm.text', body: 'raiz' } }, request('$a'), request('$b', '$root'), request('$c', '$gone')],
      beforeAccept: (n) => Promise.resolve(accepted(n)),
    })
    const world = createWorld()
    world.write = core.write
    // The read shows neither the blocks nor the thread: what the update does is decided by the core.
    world.messages.set(GENERAL.id, ['$a', '$b', '$c'].map((id) => message({ id: core.tsOf(id), author: ME.id, text: 'Publicar?', approval: { options: OPTIONS, state: 'open' } })))
    await h.close()
    h = await startSlack({ world, approvals: core.core.facade, cards: fakeStructured(world), cardsFile: join(dir, 'slack-cards.json') })
  })
  afterEach(async () => {
    await core.cleanup()
    await rm(dir, { recursive: true, force: true })
  })
  const update = (id: string, args: Record<string, unknown>) => ({ channel: GENERAL.id, ts: core.tsOf(id), ...args })
  const file = () => readFile(join(dir, 'slack-cards.json'), 'utf8')
  const approvalIn = (n: number) => contentOf(core.jobs[n])['io.tayet.approval']

  it.each<[string, Record<string, unknown>]>([
    ['a text', { text: 'Feito *já*' }],
    ['a plain section', { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Feito *já*' } }] }],
  ])('%s takes the blocks out in one edit, with the format back; with the same buttons the request stays open', async (_what, args) => {
    const formatted = { body: 'Feito já', formatted_body: expect.stringContaining('<strong>já</strong>') as unknown }
    await ok('chat.update', update('$a', args))
    expect(core.jobs).toHaveLength(2)
    expect(contentOf(core.jobs[0])).toMatchObject(formatted)
    expect([approvalIn(0), approvalIn(1)]).toEqual([{ options: OPTIONS }, { options: OPTIONS, closed: true }])
    core.jobs.length = 0
    await ok('chat.update', update('$b', { ...args, blocks: [...((args.blocks as unknown[] | undefined) ?? []), buttons('yes', 'Yes')] }))
    expect(core.jobs).toHaveLength(1)
    expect(contentOf(core.jobs[0])).toMatchObject(formatted)
    expect(approvalIn(0)).toEqual({ options: OPTIONS })
  })

  it('the new request is the one checked before the close: its people and its thread are not looked up again', async () => {
    // Once the close is accepted, a second look at either would refuse.
    accepted = (n) => {
      if (n !== 1) return
      core.events.delete('$root')
      core.joined.splice(1)
    }
    const res = await ok('chat.update', update('$b', { blocks: [ALERT, buttons('ok', 'Ok')], metadata: { event_type: 'approval', event_payload: { approvers: [ALICE.id] } } }))
    expect(res.message).toMatchObject({ thread_ts: core.tsOf('$root'), blocks: [{ ...ALERT, level: 'default' }] })
    expect(core.jobs).toHaveLength(2)
    expect(approvalIn(0)).toMatchObject({ options: OPTIONS, closed: true })
    expect(core.jobs[1]).toMatchObject({ thread: '$root' })
    expect(approvalIn(1)).toMatchObject({ options: [{ id: 'ok', label: 'Ok' }], answerers: [PERSON] })
  })

  it('refused, the request stays open and the layer’s file as it was: a thread that is gone, a person who is not there, an id only in the formatted text', async () => {
    // An entry in the file first, by an edit in place.
    for (const id of ['$a', '$c']) await ok('chat.update', update(id, { text: 'Agora?', blocks: [buttons('yes', 'Yes')] }))
    const before = await file()
    expect((JSON.parse(before) as { cards: unknown[] }).cards).toHaveLength(2)
    core.jobs.length = 0
    const next = [ALERT, buttons('ok', 'Ok')]
    expect(await refusal(h.client(), 'chat.update', update('$c', { blocks: next }))).toBe('thread_not_found')
    expect(await refusal(h.client(), 'chat.update', update('$a', { blocks: next, metadata: { event_type: 'approval', event_payload: { approvers: ['UBOBAAAAAAA'] } } }))).toBe('invalid_arguments')
    const text = `<https://ex.com/${ID}|aqui>`
    for (const blocks of [undefined, [buttons('yes', 'Yes')], [buttons('ok', 'Ok')]]) {
      expect(await refusal(h.client(), 'chat.update', update('$a', { text, ...(blocks !== undefined && { blocks }) }))).toBe('invalid_arguments')
    }
    expect(core.jobs).toEqual([])
    expect(await file()).toBe(before)
  })
})
