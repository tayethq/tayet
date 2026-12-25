// A fake ApprovalFacade over the Slack world (A3-4; no SDK, no stack): the card is a message of the agent
// with `approval` (options + state), as the core projects one of its own cards; `close` and `state` follow
// the core's contract (a closed card closes again with no write; an answered card stays answered).
import type { ApprovalFacade, ApprovalRequest, PreparedRequest } from '../../src/core/approvals'
import type { ApiApproval, ApiMessage } from '../../src/api/contract'
import { cardBlocksView } from '../../src/core/card-blocks'
import { ReadError } from '../../src/core/read'
import { WriteError } from '../../src/core/write'
import { ME, message, type Call, type World } from './slack-world'

export interface FakeApprovals extends ApprovalFacade {
  calls: Call[]
  // The person answered (the state the core would read).
  answer(conversation: string, ts: string, option: string, by: string, at: number): void
  // Who the core would refuse in `answerers` (not a person joined to the conversation), and whether its read
  // of the members fails.
  refused: Set<string>
  membersFail: boolean
}

let n = 0
const nextTs = (): string => `${1_732_000_000 + ++n}.000100`

export function fakeApprovals(world: World): FakeApprovals {
  const calls: Call[] = []
  const find = (conversation: string, ts: string): ApiMessage | undefined => (world.messages.get(conversation) ?? []).find((x) => x.id === ts)
  const card = (conversation: string, ts: string): ApiMessage & { approval: ApiApproval } => {
    const m = find(conversation, ts)
    if (m?.approval === undefined) throw new ReadError('message_not_found')
    return m as ApiMessage & { approval: ApiApproval }
  }
  // What the core checks before a send; the send makes no check of its own.
  const checked = (conversation: string, { inPlaceOf, ...rest }: ApprovalRequest): PreparedRequest => {
    world.read.conversation(conversation)
    if (rest.answerers !== undefined) {
      const refusal = check(rest.answerers)
      if (refusal !== undefined) throw refusal
    }
    const thread = inPlaceOf !== undefined ? find(conversation, inPlaceOf)?.thread : rest.thread
    if (thread !== undefined && find(conversation, thread) === undefined) throw new ReadError('message_not_found')
    const req = { ...rest, ...(thread !== undefined && { thread }) }
    return {
      send() {
        const fail = world.failNext.shift()
        if (fail !== undefined) return Promise.reject(fail)
        calls.push({ op: 'request', conversation, ...req })
        const m = message({
          id: nextTs(),
          conversation,
          author: ME.id,
          text: req.text,
          ...(req.rich !== undefined && { rich: req.rich as unknown as Record<string, unknown> }),
          ...(req.blocks !== undefined && { blocks: cardBlocksView(req.blocks) }),
          ...(req.thread !== undefined && { thread: req.thread }),
          ...(req.mentions !== undefined && { mentions: req.mentions }),
          approval: { options: req.options.map((o) => ({ ...o })), state: 'open', ...(req.answerers !== undefined && { answerers: [...req.answerers] }) },
        })
        world.messages.set(conversation, [m, ...(world.messages.get(conversation) ?? [])])
        return Promise.resolve(m)
      },
    }
  }
  const self: FakeApprovals = {
    calls,
    refused: new Set(),
    membersFail: false,
    prepare: (conversation, req) =>
      Promise.resolve().then(() => {
        calls.push({ op: 'prepare', conversation, ...req })
        return checked(conversation, req)
      }),
    request: (conversation, req) => Promise.resolve().then(() => checked(conversation, req).send()),
    close(conversation, ts, text) {
      const m = card(conversation, ts)
      if (m.approval.state === 'open') {
        calls.push({ op: 'close', conversation, ts, ...(text !== undefined && { text }) })
        m.approval.state = 'closed'
      }
      return Promise.resolve(m)
    },
    edit(conversation, ts, req) {
      const m = card(conversation, ts)
      calls.push({ op: 'edit', conversation, ts, ...req })
      m.text = req.text ?? m.text
      delete m.rich
      delete m.blocks
      if (req.blocks !== null) m.blocks = cardBlocksView(req.blocks)
      else if (req.rich !== undefined) m.rich = req.rich as unknown as Record<string, unknown>
      delete m.mentions
      return Promise.resolve(m)
    },
    state(conversation, ts) {
      const m = card(conversation, ts)
      return Promise.resolve({ conversation, id: ts, approval: m.approval })
    },
    answer(conversation, ts, option, by, at) {
      const m = card(conversation, ts)
      m.approval.state = 'answered'
      m.approval.answer = { option, by, at }
    },
  }
  // The core's check of a list: the shape, then the members (a failed read → upstream_failed).
  function check(answerers: readonly string[]): WriteError | undefined {
    if (answerers.length < 1 || answerers.length > 25 || new Set(answerers).size !== answerers.length || !answerers.every((a) => /^U[A-Z2-7]{10}$/.test(a))) return new WriteError('invalid_argument')
    if (self.membersFail) return new WriteError('upstream_failed')
    if (answerers.some((a) => self.refused.has(a))) return new WriteError('invalid_argument')
    return undefined
  }
  return self
}
