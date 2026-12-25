// The MCP server's unit harness (S-g1, PLANO-AGENTES §0.3.13): the Slack tests' in-memory facades
// (slack-world.ts), the real local API server with `/mcp` on an ephemeral port, and the real MCP client
// (`Client` + `StreamableHTTPClientTransport`) in either protocol era.
import { isDeepStrictEqual } from 'node:util'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { PROTOCOL_PATTERNS } from '@tayet/shared/leak-scan'
import { createApiServer, type ApiServer } from '../../src/api/server'
import type { McpErrorCode } from '../../src/api/mcp/contract'
import type { SetTimer } from '../../src/api/mcp/wait'
import type { ApprovalFacade } from '../../src/core/approvals'
import type { CardFacade } from '../../src/core/cards'
import type { PanelFacade } from '../../src/core/panels'
import type { CommandsFacade } from '../../src/core/commands'
import { createWorld, TOKEN, type World } from './slack-world'

export { TOKEN }

export type Era = 'legacy' | 'modern'
export const MODERN = '2026-07-28'

export interface McpHarness {
  world: World
  api: ApiServer
  url: string
  logs: Array<Record<string, unknown>>
  // A connected client (the 2025 handshake, or the 2026-07-28 era pinned).
  client(era?: Era, token?: string): Promise<Client>
  // A raw POST/GET to /mcp (what the client cannot send: no token, an Origin, …).
  raw(init?: RequestInit): Promise<{ status: number; headers: Headers; body: unknown }>
  close(): Promise<void>
}

export async function startMcp(opts: { world?: World; setTimer?: SetTimer; approvals?: ApprovalFacade; cards?: CardFacade; panels?: PanelFacade; commands?: CommandsFacade } = {}): Promise<McpHarness> {
  const world = opts.world ?? createWorld()
  const logs: Array<Record<string, unknown>> = []
  const api = createApiServer({
    read: world.read,
    write: world.write,
    state: () => 'online',
    token: TOKEN,
    listen: { host: '127.0.0.1', port: 0 },
    log: (l) => logs.push(l),
    ...(opts.approvals !== undefined && { approvals: opts.approvals }),
    ...(opts.cards !== undefined && { cards: opts.cards }),
    ...(opts.panels !== undefined && { panels: opts.panels }),
    ...(opts.commands !== undefined && { commands: opts.commands }),
    mcp: { ...(opts.setTimer !== undefined && { setTimer: opts.setTimer }) },
  })
  const url = await api.start()
  const clients: Client[] = []
  return {
    world,
    api,
    url,
    logs,
    async client(era = 'legacy', token = TOKEN) {
      const client = new Client({ name: 'mcp-test', version: '0.0.0' }, era === 'modern' ? { versionNegotiation: { mode: { pin: MODERN } } } : {})
      const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } })
      await client.connect(transport)
      clients.push(client)
      return client
    },
    async raw(init = {}) {
      const res = await fetch(`${url}/mcp`, {
        method: 'POST',
        ...init,
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(init.headers as Record<string, string>) },
      })
      const text = await res.text()
      let body: unknown = text
      try {
        body = JSON.parse(text)
      } catch {
        // SSE or empty: the raw text.
      }
      return { status: res.status, headers: res.headers, body }
    },
    async close() {
      await Promise.all(clients.map((c) => c.close().catch(() => {})))
      await api.close()
    },
  }
}

// The tests' own scan over a whole native value: no protocol id shape anywhere (mxid, room id, event id,
// media URI, the `u-`/`a-` localparts). The Slack tests' idLeaks also checks Slack's id keys, which do
// not fit the native shapes (a message's `id` is its ts).
const ID_SHAPES = PROTOCOL_PATTERNS.filter((p) => ['mxid', 'room-id', 'event-id', 'mxc-uri', 'opaque-localpart', 'agent-localpart'].includes(p.name))
export function idShapeLeaks(v: unknown): string[] {
  const out: string[] = []
  const walk = (x: unknown, path: string): void => {
    if (typeof x === 'string') for (const p of ID_SHAPES) if (p.re.test(x)) out.push(`${path}: ${p.name}`)
    if (Array.isArray(x)) x.forEach((y, i) => walk(y, `${path}[${i}]`))
    else if (x !== null && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, `${path}.${k}`)
  }
  walk(v, '$')
  return out
}

// A tool's answer, typed loosely for the asserts.
export interface ToolAnswer {
  isError?: boolean
  content: Array<{ type: string; text: string }>
  structuredContent?: Record<string, unknown>
}

// Every code a tool can refuse with (the type keeps the list complete): the only words of an answer a failure prints.
const ERROR_CODES: Record<McpErrorCode, true> = {
  conversation_not_found: true,
  user_not_found: true,
  message_not_found: true,
  invalid_cursor: true,
  invalid_argument: true,
  not_member: true,
  not_own_message: true,
  not_editable: true,
  not_approval: true,
  not_card: true,
  invalid_blocks: true,
  card_too_large: true,
  rate_limited: true,
  payload_too_large: true,
  file_too_large: true,
  file_not_found: true,
  upstream_failed: true,
  revoked: true,
  unavailable: true,
  content_refused: true,
  internal: true,
}

// The value of a good answer, for a run whose log must carry no message, id or token: a failure says the tool and
// the kind of failure, never the answer nor what it was checked against.
export function quietValue(tool: string, a: ToolAnswer, ids: readonly string[]): Record<string, unknown> {
  const fail = (kind: string): Error => new Error(`${tool}: ${kind}`)
  if (a.isError === true) {
    const code = a.structuredContent?.code
    throw fail(`refused (${typeof code === 'string' && Object.hasOwn(ERROR_CODES, code) ? code : 'no known code'})`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(a.content[0]?.text ?? 'null')
  } catch {
    throw fail('the text is not JSON')
  }
  if (a.structuredContent === undefined || !isDeepStrictEqual(parsed, a.structuredContent)) throw fail('the text and the structured content differ')
  if (idShapeLeaks(a.structuredContent).length > 0) throw fail('an id shape in the answer')
  const raw = JSON.stringify(a)
  if (ids.some((id) => raw.includes(id))) throw fail('a protocol id in the answer')
  return a.structuredContent
}

// One call and its quietValue. What a rejected call says can carry what the server answered: it is not repeated.
export async function quietCall(client: Pick<Client, 'callTool'>, tool: string, args: Record<string, unknown>, ids: readonly string[]): Promise<Record<string, unknown>> {
  const a = await client.callTool({ name: tool, arguments: args }).catch(() => {
    throw new Error(`${tool}: the call failed`)
  })
  return quietValue(tool, a as unknown as ToolAnswer, ids)
}

export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
  return (await client.callTool({ name, arguments: args })) as unknown as ToolAnswer
}
