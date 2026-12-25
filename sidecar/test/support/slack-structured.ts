// A fake CardFacade over the Slack world (no SDK, no stack): a card is one of the agent's messages, known by its
// id and not by its blocks, as the core knows it by its type. A replacement is queued: the world shows it only
// after `settle()`.
import type { CardFacade, CardWrite } from '../../src/core/cards'
import type { ApiMessage } from '../../src/api/contract'
import { cardBlocksView } from '../../src/core/card-blocks'
import { ReadError } from '../../src/core/read'
import { WriteError } from '../../src/core/write'
import { ME, message, type Call, type World } from './slack-world'

export interface FakeStructured extends CardFacade {
  calls: Call[]
  // The ids of the agent's cards.
  ids: Set<string>
  // The queued replacements reach the server.
  settle(): void
}

let n = 0
const nextTs = (): string => `${1_733_000_000 + ++n}.000100`

export function fakeStructured(world: World): FakeStructured {
  const calls: Call[] = []
  const ids = new Set<string>()
  const queued: Array<() => void> = []
  const find = (conversation: string, ts: string): ApiMessage => {
    world.read.conversation(conversation)
    const m = (world.messages.get(conversation) ?? []).find((x) => x.id === ts)
    if (m === undefined) throw new ReadError('message_not_found')
    return m
  }
  const own = (conversation: string, ts: string): ApiMessage => {
    const m = find(conversation, ts)
    if (m.author !== ME.id) throw new WriteError('not_own_message')
    if (!ids.has(ts)) throw new WriteError('not_card')
    return m
  }
  /* eslint-disable @typescript-eslint/require-await -- a refusal is a rejection */
  return {
    calls,
    ids,
    settle: () => queued.splice(0).forEach((apply) => apply()),
    async create(conversation, req) {
      world.read.conversation(conversation)
      if (req.thread !== undefined) find(conversation, req.thread)
      if ((req.mentions?.length ?? 0) > 50) throw new WriteError('invalid_argument')
      const fail = world.failNext.shift()
      if (fail !== undefined) throw fail
      calls.push({ op: 'create', conversation, ...req })
      const m = message({
        id: nextTs(),
        conversation,
        author: ME.id,
        text: req.text,
        blocks: cardBlocksView(req.blocks),
        ...(req.thread !== undefined && { thread: req.thread }),
        ...(req.mentions !== undefined && { mentions: req.mentions }),
      })
      ids.add(m.id)
      world.messages.set(conversation, [m, ...(world.messages.get(conversation) ?? [])])
      return { ...m }
    },
    async replace(conversation, ts, req: CardWrite) {
      const m = own(conversation, ts)
      calls.push({ op: 'replace', conversation, ts, ...req })
      queued.push(() => {
        m.text = req.text
        m.blocks = cardBlocksView(req.blocks)
        delete m.mentions
      })
      return { conversation, id: ts, pending: true }
    },
    async get(conversation, ts) {
      return { message: { ...own(conversation, ts) }, pending: queued.length > 0 }
    },
  }
}
