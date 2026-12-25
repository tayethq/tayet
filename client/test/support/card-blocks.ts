import type { CardBlock, MessageBody } from '../../src/acl'

const blocks: CardBlock[] = [
  { kind: 'header', text: 'Relatório de publicação' },
  { kind: 'header', text: 'Dados da publicação' },
  { kind: 'section', text: { text: 'A versão está no ar' }, fields: [{ text: 'Produção' }] },
  { kind: 'context', items: [{ kind: 'text', text: 'Relatório automático' }, { kind: 'image', alt: 'Gráfico' }] },
  { kind: 'alert', text: 'Confira o resumo', level: 'info' },
  { kind: 'container', title: 'Detalhes da publicação', collapsible: true, collapsed: false,
    blocks: [{ kind: 'section', text: { text: 'Publicação concluída' } }] },
  // C3b: a plan with an open step and loose tasks, so the scans cover the new tags (EX11).
  { kind: 'plan', title: 'Etapas da publicação', tasks: [
    { id: 'pacote', title: 'Gerar o pacote', status: 'done' },
    { id: 'testes', title: 'Rodar os testes', status: 'running', details: { text: 'Conferindo as cópias' },
      output: { text: 'tentativa 1 de 3' } },
    { id: 'todos', title: 'Publicar para todos', status: 'pending' },
  ] },
  { kind: 'task', task: { id: 'aviso', title: 'Avisar os membros', status: 'error', output: { text: 'Canal sem resposta' } } },
  { kind: 'task', task: { id: 'registro', title: 'Registrar a publicação', status: 'pending' } },
]

export const structuredBodies: MessageBody[] = [
  { kind: 'card', text: 'Resumo da publicação', blocks },
  { kind: 'approval', text: 'Pedido alternativo', blocks: [{ kind: 'header', text: 'Prosseguir com a publicação?' }, ...blocks],
    options: [{ id: 'ok', label: 'Prosseguir' }], state: { kind: 'open' } },
]
