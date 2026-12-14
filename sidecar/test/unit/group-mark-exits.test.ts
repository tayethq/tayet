import { afterEach, expect, it } from 'vitest'
import { projectBody } from '../../src/core/read'
import { callTool, startMcp } from '../support/mcp-world'
import { BOB, GENERAL, TOKEN, createWorld, message, startSlack } from '../support/slack-world'

const body = projectBody({ body: {
  kind: 'text', text: 'bold <@backend> @Bob',
  rich: [{ t: 'p', children: [
    { t: 'strong', children: [{ t: 'text', text: 'bold' }] },
    { t: 'text', text: ' <' },
    { t: 'mention', group: '01234567-abcd-4321-8abc-000000000001', handle: 'backend' },
    { t: 'text', text: '> ' },
    { t: 'mention', ref: 0, label: 'Bob' },
  ] }],
} } as never, { 'io.tayet.mentions': [] })
const marked = structuredClone({ ...message({
  id: '1730000100.000100', ...body, mentions: [BOB.id],
}), groupMention: true, slackPersons: [{ path: [0, 4], mention: 0 }] })
const headers = { authorization: `Bearer ${TOKEN}` }
let close: (() => Promise<void>) | undefined

afterEach(async () => {
  await close?.()
  close = undefined
})

it.each(['SSE', 'GET history', 'MCP read_messages', 'Slack conversations.history'] as const)(
  'keeps internal mention marks off the wire in %s',
  async (exit) => {
    const world = createWorld()
    world.messages.set(GENERAL.id, [marked])
    if (exit === 'Slack conversations.history') {
      const h = await startSlack({ world })
      close = () => h.close()
      const { status, body: result } = await h.raw('conversations.history', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: GENERAL.id }),
      })
      expect(status).toBe(200)
      expect(result).toMatchObject({ ok: true, messages: [{ ts: marked.id, text: `*bold* &lt;@backend&gt; <@${BOB.id}>` }] })
      expect(JSON.stringify(result)).not.toMatch(/"(groupMention|slackPersons|mentionsKey|mention|ref)"|data-tayet-mention/)
      return
    }

    const h = await startMcp({ world })
    close = () => h.close()
    const expected = { id: marked.id, text: marked.text, mentions: marked.mentions, rich: marked.rich }
    if (exit === 'GET history') {
      const res = await fetch(`${h.url}/v1/conversations/${GENERAL.id}/messages`, { headers })
      expect(res.status).toBe(200)
      const result: unknown = await res.json()
      expect(result).toMatchObject({ messages: [expected] })
      expect(JSON.stringify(result)).not.toMatch(/"(groupMention|slackPersons|mentionsKey|mention|ref)"|data-tayet-mention/)
      return
    }
    if (exit === 'MCP read_messages') {
      const result = await callTool(await h.client(), 'read_messages', { conversation: GENERAL.id })
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent).toMatchObject({ messages: [expected] })
      expect(JSON.stringify(result.structuredContent)).not.toMatch(/"(groupMention|slackPersons|mentionsKey|mention|ref)"|data-tayet-mention/)
      const content = JSON.parse(result.content[0]!.text) as unknown
      expect(content).toEqual(result.structuredContent)
      return
    }

    const res = await fetch(`${h.url}/v1/events`, { headers, signal: AbortSignal.timeout(3000) })
    expect(res.status).toBe(200)
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    try {
      world.emit({ type: 'message.received', conversation: GENERAL.id, message: marked })
      let stream = ''
      let frame: RegExpExecArray | null = null
      while (frame === null) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error('SSE stream ended before message.received')
        stream += chunk.value
        frame = /event: message\.received\ndata: (.+)\n\n/.exec(stream)
      }
      expect(JSON.parse(frame[1]!)).toMatchObject({ type: 'message.received', message: expected })
      expect(frame[1]).not.toMatch(/"(groupMention|slackPersons|mentionsKey|mention|ref)"|data-tayet-mention/)
      expect(h.api.bus.since(`${h.api.bus.epoch}-0`)).toMatchObject({ entries: [{ event: { message: { groupMention: true, mentionsKey: true } } }] })
    } finally {
      await reader.cancel()
    }
  },
)
