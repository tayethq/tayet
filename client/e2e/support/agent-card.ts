import { expect, type Browser, type Page } from '@playwright/test'
import { HOMESERVER } from '../../test/support/synapse'
import type { E2eUser } from '../fixtures/users'
import { closeAdmin, openAdmin } from './admin'
import { AGENTS, MANAGE, TIMELINE } from './labels'
import { signIn } from './login'
import { addMember, closePicker, createChannel, deleteChannelsNamed, openManage } from './rooms'
import { setDisplayName } from './server-facts'
import { channelRow, messages, row } from './workspace'

export const SEEN = 60_000
export const APPROVAL_TITLE = 'Publicar a versão 2.4?'
export const APPROVE = 'Aprovar'
const CARD_TYPE = 'io.tayet.card'
const APPROVAL_TYPE = 'io.tayet.approval'

type WireText = { text: string; format?: string; formatted_body?: string }
type Inner =
  | { type: 'header'; text: string }
  | { type: 'section'; text?: WireText; fields?: WireText[] }
  | { type: 'context'; elements: ({ type: 'text' } & WireText | { type: 'image'; alt_text: string })[] }
type AlertLevel = 'default' | 'info' | 'success' | 'warning' | 'error'
type WireStatus = 'complete' | 'in_progress' | 'pending' | 'error'
export type WireTask = { task_id: string; title: string; status: WireStatus; details?: WireText; output?: WireText }
export type WireBlock = Inner
  | { type: 'alert'; level: AlertLevel; text: string }
  | { type: 'container'; title: string; subtitle?: string; child_blocks: Inner[]; is_collapsible: boolean; default_collapsed: boolean }
  | { type: 'plan'; title: string; tasks: WireTask[] }
  | ({ type: 'task_card' } & WireTask)

export const header = (text: string): Inner => ({ type: 'header', text })
const rich = (text: string, formatted_body: string): WireText => ({ text, format: 'org.matrix.custom.html', formatted_body })
export const section = (text: string, html?: string): Inner =>
  ({ type: 'section', text: html ? rich(text, html) : { text } })
const fields = (...entries: [string, string, string?][]): Inner => ({
  type: 'section', fields: entries.map(([name, value, html = value]) =>
    rich(`${name}\n${value}`, `<p><strong>${name}</strong></p><p>${html}</p>`)),
})
const context = (...values: WireText[]): Inner => ({
  type: 'context', elements: values.map((value) => ({ type: 'text', ...value })),
})
export const container = (title: string, subtitle: string | undefined, child_blocks: Inner[], default_collapsed = false, is_collapsible = true): WireBlock =>
  ({ type: 'container', title, ...(subtitle && { subtitle }), child_blocks, is_collapsible, default_collapsed })
const alert = (level: AlertLevel, text: string): Extract<WireBlock, { type: 'alert' }> => ({ type: 'alert', level, text })
const list = (...items: string[]): Inner => section(items.join('\n'), `<ul>${items.map((value) => `<li>${value}</li>`).join('')}</ul>`)
const link = (label: string, url: string): string => `<a href="${url}">${label}</a>`

const success = alert('success', 'Publicado em produção, sem erros.')
const financeSuccess = alert('success', 'Concluído, sem pendências.')
const summary = fields(['Ambiente', 'Produção'], ['Duração', '4 min 12 s'])
const narrowSummary = fields(['Notas', '18 conferidas'], ['Total', 'R$ 42.310,00'])
const updated = { text: 'Atualizado às 9:20' }
const updatedNarrow = { text: 'Atualizado às 9:34' }
const publication = 'Publicação da página de entrada'
const version = section('A versão 2.4 está no ar para todos os membros.',
  '<p>A versão <code>2.4</code> está no ar para <strong>todos os membros</strong>.</p>')
const ver = rich('Ver registro', `<p>${link('Ver registro', 'https://vega.example/registros')}</p>`)
const exampleAddress = 'vega.example/publicacoes/2026-12-21/pagina-de-entrada'
const financeAddress = 'planilhas.example/novembro/conferencia'

export const fiveAlerts = [
  alert('default', 'A publicação começa às 14h.'),
  alert('info', 'Próxima janela: quinta, 10h.'),
  success,
  alert('warning', 'Três testes da página de entrada passaram do tempo e foram repetidos. O resultado não mudou, mas a próxima publicação deve levar cerca de dez minutos a mais do que o normal.'),
  alert('error', 'Não foi possível avisar o canal de operações.'),
]

export const artboardApproval = [
  header(APPROVAL_TITLE),
  alert('warning', 'Dois testes ainda não rodaram em produção.'),
  section('Troca a tela de boas-vindas para todos os membros. Dá para voltar à versão anterior depois.',
    '<p>Troca a tela de boas-vindas para <strong>todos os membros</strong>. Dá para voltar à versão anterior depois.</p>'),
  fields(['Mudanças', '21 itens'], ['Tempo fora do ar', 'nenhum']),
  container('O que muda', '5 partes', [list('Texto e imagem do topo', 'Botão de entrada', 'Aviso de cookies')], true),
  container('Como voltar atrás', '2 passos', [section('Republicar a versão 2.3 e avisar o canal de operações.')], true),
]

export function artboardCards(width: 'wide' | 'narrow'): Array<{ id: string; title?: string; blocks: WireBlock[] }> {
  const wide = width === 'wide'
  const compactTitle = wide ? 'Deploy 2.4' : 'Fechamento de novembro'
  return [
    { id: 'obCard', title: compactTitle, blocks: [
      header(compactTitle), wide ? success : financeSuccess, wide ? summary : narrowSummary, context(wide ? updated : updatedNarrow),
    ] },
    { id: 'obAlertas', title: 'Os cinco níveis', blocks: [header('Os cinco níveis'), ...fiveAlerts] },
    { id: 'obSo', blocks: [alert('error', 'A coleta de hoje falhou. Nova tentativa às 15h.')] },
    wide ? { id: 'obBlocos', title: publication, blocks: [
      header(publication), success, section(
        'A versão 2.4 troca a tela de boas-vindas para todos os membros. O que mudou:\nTexto novo no topo, ver o antes e depois\nBotão de entrada maior',
        `<p>A versão <code>2.4</code> troca a tela de boas-vindas para <strong>todos os membros</strong>. O que mudou:</p><ul><li>Texto novo no topo, ${link('ver o antes e depois', 'https://vega.example/comparacao')}</li><li>Botão de entrada maior</li></ul>`,
      ),
      header('Números da publicação'),
      fields(['Ambiente', 'Produção'], ['Duração', '4 min 12 s'], ['Testes', '214 passaram, 3 repetidos'], ['Responsável', 'Marina Alves'],
        ['Endereço de conferência', exampleAddress, link(exampleAddress, `https://${exampleAddress}`)]),
      context({ text: 'Relatório automático' }, updated, ver),
    ] } : { id: 'obBlocos', title: compactTitle, blocks: [
      header(compactTitle), financeSuccess, section(
        'As notas batem com os pedidos. Duas vencem nesta semana:\nPorto Print, quinta\nFrete Sul, sexta',
        `<p>As notas batem com os pedidos. <strong>Duas</strong> vencem nesta semana:</p><ul><li>${link('Porto Print', 'https://planilhas.example/porto-print')}, quinta</li><li>Frete Sul, sexta</li></ul>`,
      ),
      header('Resumo por conta'),
      fields(['Notas', '18 conferidas'], ['Total', 'R$ 42.310,00'], ['Conta principal', 'R$ 31.980,00'], ['Conta reserva', 'R$ 10.330,00'],
        ['Planilha de conferência', financeAddress, link(financeAddress, `https://${financeAddress}`)]),
      context({ text: 'Relatório automático' }, updatedNarrow, { text: 'Próximo às 14:00' }),
    ] },
    { id: 'obCont', title: publication, blocks: [
      header(publication), success, version,
      container('O que mudou', '3 itens', [list('Texto novo no topo', 'Botão de entrada maior', 'Imagem de fundo mais leve')]),
      container('Testes', '214 passaram, 3 repetidos', [
        fields(['Duração', '4 min 12 s'], ['Repetidos', '3, todos na página de entrada']),
        context(rich('Ver registro completo', `<p>${link('Ver registro completo', 'https://vega.example/registros')}</p>`)),
      ]),
      container('Próxima janela', 'quinta, 10h', [section('Marina confirma até quarta, 18h.')], true),
    ] },
    { id: 'obContFixo', title: publication, blocks: [
      header(publication), version, container('Resumo', 'sempre visível', [summary], false, false),
      container('Observações de quem revisou a publicação e o que ficou combinado para a próxima janela de quinta-feira',
        'atualizado há pouco por Marina Alves e Rafael Souza', [section('Sem observações.')], true),
      container('Sem subtítulo', undefined, [section('Nada a acrescentar.')], true),
      context({ text: 'Relatório automático' }, updated),
    ] },
  ]
}

// C3b: plans and steps (workspace.md §58.6). The texts are those of the artboards word for word
// (WorkspaceShell.dc.html:808, 816, 825, 850; WorkspaceStack.dc.html:596, 604, 613, 638); the demo links with
// href="#" get https *.example destinations, as in C3a. "Etapas" is the agent's title, not product copy.
export const step = (task_id: string, title: string, status: WireStatus, extra: Partial<WireTask> = {}): WireTask =>
  ({ task_id, title, status, ...extra })
export const plan = (title: string, tasks: WireTask[]): WireBlock => ({ type: 'plan', title, tasks })
export const PLAN_TITLE = 'Publicação da versão 2.4'
export const RUNNING_STEP = 'Preparar a produção'
const follow = rich('Conferindo as três cópias do serviço. Acompanhar',
  `<p>Conferindo as três cópias do serviço. ${link('Acompanhar', 'https://vega.example/publicacoes/producao')}</p>`)
export const nineteenSteps = (): WireTask[] => [
  ...['Congelar a versão', 'Gerar o pacote', 'Conferir assinaturas', 'Rodar os testes rápidos', 'Rodar os testes completos',
    'Publicar em homologação', 'Conferir a homologação', 'Avisar o canal de operações', 'Fechar a janela de mudanças']
    .map((title, i) => step(`c${i + 1}`, title, 'complete')),
  step('producao', RUNNING_STEP, 'in_progress', { details: follow }),
  ...['Publicar em 10% da produção', 'Medir por 15 minutos', 'Publicar em 50% da produção', 'Medir por 15 minutos',
    'Publicar para todos', 'Conferir a página de entrada', 'Avisar os membros', 'Registrar a publicação', 'Reabrir a janela de mudanças']
    .map((title, i) => step(`p${i + 1}`, title, 'pending')),
]
export const planCards = {
  // Both artboards close obPlano with the context line "Atualizado às 9:20" (BL5), sent as agent content.
  obPlano: [header(PLAN_TITLE), alert('info', 'Nenhuma ação necessária agora.'), plan('Etapas', nineteenSteps()), context(updated)],
  obPlanoErro: [header(PLAN_TITLE), plan('Etapas', [
    step('pacote', 'Gerar o pacote', 'complete'),
    step('testes', 'Rodar os testes', 'complete', { details: { text: '214 passaram, 3 repetidos.' } }),
    step('homologacao', 'Publicar em homologação', 'error', {
      details: { text: 'O servidor recusou a conexão três vezes.' }, output: { text: 'conexão recusada: homologacao-2\ntentativa 3 de 3' },
    }),
    step('conferir', 'Conferir a homologação', 'pending'),
    step('todos', 'Publicar para todos', 'pending'),
  ])],
} satisfies Record<string, WireBlock[]>
export const approvalPlan = (homologation: WireStatus): WireBlock[] => [
  header(APPROVAL_TITLE), section('A homologação passou. O próximo passo publica para todos.'), plan('Etapas', [
    step('pacote', 'Gerar o pacote', 'complete'), step('testes', 'Rodar os testes', 'complete'),
    step('homologacao', 'Publicar em homologação', homologation),
    step('todos', 'Publicar para todos', 'pending'), step('avisar', 'Avisar os membros', 'pending'),
  ]),
]
// The title matches the `verify` pattern of findProtocolLeaksInText (workspace.md §58.11, EX11): it is sent
// only for the PNG, after the last leak check of each spec.
export const TASK_TITLE = 'Verificação da página de entrada'
export const taskCard: WireBlock[] = [
  header(TASK_TITLE),
  { type: 'task_card', ...step('textos', 'Conferir os textos em inglês e português', 'complete', {
    details: rich('Nenhuma diferença. Ver a comparação', `<p>Nenhuma diferença. ${link('Ver a comparação', 'https://vega.example/comparacao')}</p>`),
  }) },
  { type: 'task_card', ...step('abertura', 'Medir o tempo de abertura', 'in_progress') },
]

const approvalOptions = [{ id: 'approve', label: APPROVE, style: 'primary' }, { id: 'adjust', label: 'Pedir ajustes' }, { id: 'reject', label: 'Recusar' }]
const approvalContent = (blocks: WireBlock[], answerers: string[]) =>
  ({ msgtype: APPROVAL_TYPE, body: 'Resumo da decisão', [APPROVAL_TYPE]: { blocks, options: approvalOptions, answerers } })

class Agent {
  private txn = 0
  constructor(private readonly credential: string, private readonly room: string, private readonly suffix: string) {}

  static async call<T>(credential: string, path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(`${HOMESERVER}/_matrix/client/${path}`, {
      method, headers: { Authorization: `Bearer ${credential}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(SEEN),
    })
    if (!response.ok) throw new Error(`agent ${method} -> ${response.status}`)
    return await response.json() as T
  }

  private async send(content: Record<string, unknown>): Promise<string> {
    const path = `v3/rooms/${encodeURIComponent(this.room)}/send/m.room.message/blocks${++this.txn}_${this.suffix}`
    return (await Agent.call<{ event_id: string }>(this.credential, path, 'PUT', content)).event_id
  }

  card(blocks: WireBlock[], text = 'Resumo da publicação', thread?: string): Promise<string> {
    return this.send({ msgtype: CARD_TYPE, body: text, [CARD_TYPE]: { blocks },
      ...(thread && { 'm.relates_to': { rel_type: 'm.thread', event_id: thread } }) })
  }

  edit(target: string, blocks: WireBlock[]): Promise<string> {
    const body = 'Resumo da publicação'
    return this.send({ msgtype: CARD_TYPE, body: `* ${body}`,
      'm.new_content': { msgtype: CARD_TYPE, body, [CARD_TYPE]: { blocks } },
      'm.relates_to': { rel_type: 'm.replace', event_id: target }, 'm.mentions': {} })
  }

  approval(blocks: WireBlock[], answerers: string[]): Promise<string> {
    return this.send(approvalContent(blocks, answerers))
  }

  editApproval(target: string, blocks: WireBlock[], answerers: string[]): Promise<string> {
    const content = approvalContent(blocks, answerers)
    return this.send({ ...content, body: `* ${content.body}`, 'm.new_content': content,
      'm.relates_to': { rel_type: 'm.replace', event_id: target } })
  }

  text(body: string, thread?: string): Promise<string> {
    return this.send({ msgtype: 'm.text', body, ...(thread && { 'm.relates_to': { rel_type: 'm.thread', event_id: thread } }) })
  }
}

const localpart = (user: E2eUser) => user.email.split('@')[0]!
export type Session = { agent: Agent; channel: string; name: string; operator: Page; marina: Page; members: { operator: string; marina: string; rafael: string } }

export async function withCardChannel(
  browser: Browser, width: 'wide' | 'narrow', users: [E2eUser, E2eUser, E2eUser],
  run: (session: Session) => Promise<void>,
): Promise<void> {
  const [owner, marinaUser, rafaelUser] = users
  const prefix = `blocos-${width}-`
  const suffix = Math.random().toString(36).slice(2, 8)
  const channel = prefix + suffix
  const name = `${width === 'wide' ? 'Relatório diário' : 'Ledger'} ${suffix}`
  const marinaFixture = `Marina Alves ${suffix}`
  const rafaelFixture = `Rafael Souza ${suffix}`
  await deleteChannelsNamed(prefix)
  const contexts = await Promise.all(users.map(() => browser.newContext({
    viewport: { width: 1180, height: 780 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1,
  })))
  try {
    const [operator, marina, rafael] = await Promise.all(contexts.map((ctx) => ctx.newPage())) as [Page, Page, Page]
    await signIn(marina, marinaUser)
    await setDisplayName(localpart(marinaUser), marinaFixture)
    await signIn(rafael, rafaelUser)
    await setDisplayName(localpart(rafaelUser), rafaelFixture)
    await signIn(operator, owner)
    await createChannel(operator, { name: channel, kind: 'public' })
    await openManage(operator, channel)
    await addMember(operator, marinaFixture)
    await addMember(operator, rafaelFixture)
    await setDisplayName(localpart(marinaUser), 'Marina Alves')
    await setDisplayName(localpart(rafaelUser), 'Rafael Souza')
    await operator.getByRole('button', { name: MANAGE.close }).click()

    await openAdmin(operator)
    await operator.getByRole('button', { name: AGENTS.add }).click()
    const create = operator.getByRole('dialog', { name: AGENTS.createTitle })
    await create.getByLabel(AGENTS.fieldName).fill(name)
    await create.getByRole('button', { name: AGENTS.create }).click()
    const created = operator.getByRole('dialog', { name: AGENTS.createdTitle })
    await expect(created.getByText(AGENTS.credentialOnce)).toBeVisible({ timeout: SEEN })
    const credential = (await created.locator('[data-agent-credential]').textContent())?.trim() ?? ''
    expect(credential.length).toBeGreaterThan(20)
    await created.getByRole('button', { name: AGENTS.done }).click()
    await expect(async () => {
      if (await operator.getByRole('dialog').count()) await operator.keyboard.press('Escape')
      await expect(operator.getByRole('dialog')).toHaveCount(0, { timeout: 1_000 })
    }).toPass({ timeout: 15_000 })
    await expect(operator.locator('[data-agent-credential]')).toHaveCount(0)
    await closeAdmin(operator)
    await openManage(operator, channel)
    const choice = operator.getByRole('dialog', { name: MANAGE.addMember }).getByRole('button', { name: new RegExp(name) })
    await operator.getByRole('button', { name: MANAGE.addMember }).click()
    await choice.click({ timeout: SEEN })
    await closePicker(operator, choice)
    let room = ''
    await expect.poll(async () => {
      const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit: 1 } },
        account_data: { not_types: [`nonce.${Math.random().toString(36).slice(2)}`] } }))
      const sync = await Agent.call<{ rooms?: { invite?: Record<string, { invite_state?: {
        events?: Array<{ type: string; content?: { name?: string } }>
      } }> } }>(credential, `v3/sync?timeout=0&filter=${filter}`)
      room = Object.entries(sync.rooms?.invite ?? {}).find(([, candidate]) =>
        candidate.invite_state?.events?.some((event) => event.type === 'm.room.name' && event.content?.name === channel),
      )?.[0] ?? ''
      return Boolean(room)
    }, { message: 'the invite reaches the agent', timeout: SEEN }).toBe(true)
    await Agent.call(credential, `v3/join/${encodeURIComponent(room)}`, 'POST', {})
    const roster = operator.getByRole('region', { name: MANAGE.members }).getByRole('listitem').filter({ hasText: name })
    await expect(roster).toBeVisible({ timeout: SEEN })
    await expect(roster.getByText(MANAGE.awaiting)).toHaveCount(0, { timeout: SEEN })
    await operator.getByRole('button', { name: MANAGE.close }).click()
    const members = { operator: '', marina: '', rafael: '' }
    await expect.poll(async () => {
      const data = await Agent.call<{ joined: Record<string, unknown> }>(credential,
        `v3/rooms/${encodeURIComponent(room)}/joined_members`)
      const ids = Object.keys(data.joined)
      for (const [index, key] of (['operator', 'marina', 'rafael'] as const).entries()) {
        members[key] = ids.find((id) => id.startsWith(`@${localpart(users[index]!)}:`)) ?? ''
      }
      return Object.values(members).every(Boolean)
    }, { message: 'the participants joined the channel', timeout: SEEN }).toBe(true)
    for (const page of [operator, marina]) await channelRow(page, channel).click({ timeout: SEEN })
    await run({ agent: new Agent(credential, room, suffix), channel, name, operator, marina, members })
  } finally {
    await Promise.all(contexts.map((ctx) => ctx.close()))
    await deleteChannelsNamed(prefix)
  }
}

export async function arrivalBarrier(agent: Agent, page: Page, text: string): Promise<void> {
  await agent.text(text)
  await expect(row(page, text)).toBeVisible({ timeout: SEEN })
  await expect(messages(page).getByText(TIMELINE.unsupported, { exact: true })).toHaveCount(0)
}
