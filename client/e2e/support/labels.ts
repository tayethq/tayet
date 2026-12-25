// Accessible names the browser E2E tier locates the app by (ADR-060 D3: role + name as the user
// sees them), in one place, grouped by surface. Derivado do catálogo (ADR-080 D5): each value mirrors
// a key of src/ui/i18n/pt-BR.ts. The E2E never imports src/ (ADR-060 D4), so the values stay literal
// here and test/e2e-labels-catalog.test.ts pins every one to its catalog value — a copy change lands
// in the catalog and here in the same PR, or that unit test is red. The `<component:line>` sources
// below are as of when each entry was written. One language per name: never a PT|EN alternation — a
// name that changes is a red test, not a tolerant one.
//
// Scope: support/ and every spec (the older ones migrated in PLANO-RELEASE-PUBLICA §8.69). What stays
// inline is third-party copy (the IdP's pages) and the SSO button, whose name carries the provider's.

// The app shell. Fonte: Workspace.tsx:299 (h1), Workspace.tsx:354.
export const APP = {
  title: 'Tayet',
  account: 'Sua conta',
} as const

// The connection state, in the strip (narrow) and in the sidebar's line (wide). Fonte: Workspace.tsx:70-74.
export const CONNECTION = {
  connecting: 'Conectando…',
  reconnecting: 'Reconectando…',
  offline: 'Sem conexão',
} as const

// The sidebar. Fonte: ChannelList.tsx:33-37 (sections, add buttons), :73 (nav), :192 (archived),
// :275 (dot, pill); ChannelLabel.tsx:13 (private mark — the list's and the channel header's).
export const LIST = {
  unread: (n: number) => (n === 1 ? '1 não lida' : `${n} não lidas`),
  unreadSuffix: /\s(\d+) não lidas?$/, // the dot's label at the end of a row's accessible name
  mentions: (n: number) => (n === 1 ? '1 menção' : `${n} menções`),
  mentionsSuffix: /\s(\d+) menç(?:ão|ões)$/, // the pill's label, in the same place
  nav: 'Conversas',
  channels: 'Canais',
  dms: 'Mensagens diretas',
  archived: 'Arquivados',
  newChannel: 'Novo canal',
  newDm: 'Nova mensagem direta',
  restore: 'Restaurar',
  restoreFailed: 'Não foi possível restaurar',
  enableNotifications: 'Ativar notificações',
  privateMark: 'Canal privado',
  orgChannel: '#all',
  // The row's options (ChannelList.tsx Row, ConversationMenu.tsx) and the muted mark of the row and the header.
  options: (name: string) => `Opções de ${name}`,
  mute: 'Silenciar',
  unmute: 'Reativar avisos',
  muted: 'Avisos silenciados',
  muteFailed: 'Não foi possível silenciar. Tente de novo.',
  unmuteFailed: 'Não foi possível reativar os avisos. Tente de novo.',
  empty: 'Nenhuma conversa ainda',
  unreadSome: 'Não lidas',
  sectionSaveFailed: 'Não foi possível salvar. Tente de novo.',
  moveTo: 'Mover para…',
  moveToMenu: 'Mover para',
  defaultSection: 'Seção padrão',
  newSection: 'Nova seção…',
  sectionName: 'Nome da seção',
  sectionNameTaken: 'Já existe uma seção com esse nome',
  sectionNameTooLong: 'Use no máximo 40 caracteres.',
  back: 'Voltar',
  sectionOptions: (name: string) => `Opções da seção ${name}`,
  renameSection: 'Renomear',
  moveSectionUp: 'Mover para cima',
  moveSectionDown: 'Mover para baixo',
  deleteSection: 'Apagar',
  deleteSectionTitle: (name: string) => `Apagar a seção ${name}?`,
  deleteSectionEmpty: 'Esta seção não tem conversas.',
  deleteSectionBody: (n: number) => n === 1
    ? 'A conversa volta para a seção padrão.'
    : `As ${n} conversas voltam para Canais e Mensagens diretas.`,
} as const

// The new-conversation dialog. Fonte: NewConversationDialog.tsx:128-134 (submits, title), :153
// (Name), :172-173 (Public/Private), :240 (Cancel).
export const NEW_CONVERSATION = {
  dialog: 'Nova conversa',
  name: 'Nome do canal',
  public: 'Público',
  private: 'Privado',
  createChannel: 'Criar canal',
  startConversation: 'Abrir conversa',
  failed: 'Não foi possível concluir. Tente de novo.',
  cancel: 'Cancelar',
  // The ✕ of the narrow screen's header (new-conversation.md §11.1 item 1).
  close: 'Fechar nova conversa',
  dm: 'Mensagem direta',
  // The ✕ of a picked person's chip (NewConversationDialog PersonChip; ADR-094, PR-4).
  remove: (name: string) => `Remover ${name}`,
} as const

// The group conversation (ADR-094). Fonte: GroupBlock.tsx (block's accessible name, group.blockLabel
// `other`), Workspace.tsx (header count line, group.people `other`). Plural forms only: a group the
// tier opens has three people (two once one leaves). The details panel (GroupDetailsPanel.tsx, PR-5):
// the header button and the panel's title (group.details), close button (channel.close), two verbs, and convert field; the
// leave confirm's action is MANAGE.confirmLeave (channel.leave).
export const GROUP = {
  block: (n: number) => `Conversa em grupo, ${n} participantes`,
  people: (n: number) => `${n} pessoas`,
  details: 'Detalhes da conversa',
  close: 'Fechar',
  convert: 'Converter em canal',
  convertName: 'Nome do canal',
  leave: 'Sair da conversa',
} as const

// The system notification's text, as the tier's stub receives it (support/notifications.ts). Fonte:
// notifier.ts (notifications.titleInGroup, ADR-073 addendum of 12/Nov/2026).
export const NOTIFICATIONS = {
  titleInGroup: (author: string) => `${author} em conversa em grupo`,
} as const

// Channel management. Fonte: ChannelLabel.tsx:57 (manageLabel — `Manage #name`, `Manage Canal privado name`;
// used at Workspace.tsx:369 and ChannelManagementPanel.tsx:277), ChannelManagementPanel.tsx:266-267
// (Add member, close), :372 (Members roster); :320/:334 (Name/Topic), :352 (save), :359 (saved), :43-44
// (role labels), :481 and :57 (leave and its confirmation), :68 (remove confirmation), :565 (role
// control), :578 (remove), :585 (role refused).
export const MANAGE = {
  open: (channelName: string) => `Gerenciar ${channelName}`,
  addMember: 'Adicionar pessoa',
  members: 'Pessoas',
  close: 'Fechar gerenciamento do canal',
  closePicker: 'Fechar', // the picker's ✕ and its footer (§9 item 4)
  name: 'Nome',
  topic: 'Tópico',
  saved: 'Salvo',
  you: '· você',
  role: (memberName: string) => `Papel de ${memberName}`,
  admin: 'Admin',
  member: 'Membro',
  guest: 'Convidado',
  roleRefused: 'Não foi possível mudar o papel. Tente de novo.',
  awaiting: 'Aguardando a primeira conexão', // the roster chip of an invited member (ChannelManagementPanel.tsx)
  remove: (memberName: string) => `Remover ${memberName}`,
  confirmRemove: 'Remover',
  leave: 'Sair do canal',
  confirmLeave: 'Sair',
  archive: 'Arquivar canal',
  confirmArchive: 'Arquivar',
  // The narrow window (channel-management.md §13.2) and the picker's filter (§9 item 6).
  details: 'Detalhes do canal',
  openProfile: 'Ver perfil',
  roleLabel: 'Papel',
  filter: 'Filtrar por nome',
  clearFilter: 'Limpar',
  noResults: (term: string) => `Ninguém encontrado para “${term}”.`,
  noCandidates: 'Nenhuma pessoa disponível para adicionar',
  removeTitle: 'Remover pessoa',
  cancel: 'Cancelar',
  failed: 'Não foi possível concluir. Tente de novo.', // a confirm whose verb the server refused
} as const

export const POSTING = {
  label: 'Quem pode postar',
  everyone: 'Todos',
  admins: 'Só admins',
  help: 'Vale também para respostas em thread. Todos podem reagir.',
  failed: 'Não foi possível mudar quem pode postar. Tente de novo.',
  closed: 'Só admins do canal postam aqui.',
  closedLabel: 'Postagem restrita',
} as const

// The timeline and a message row. Fonte: Timeline.tsx:676 (log), :304 (quote), :338 (edited), :341
// (edit), :352 (delete), :364 (pending), :386 (reply), :393 (thread), :408 (summary), :411 (unread
// dot), :125 (file link prefix), dayLabelOf (day divider); Reactions.tsx (quick react).
export const TIMELINE = {
  log: 'Mensagens',
  unsupported: 'Conteúdo não exibível',
  dayToday: 'hoje',
  sending: 'Enviando…',
  edit: 'Editar mensagem',
  edited: '(editado)',
  delete: 'Apagar mensagem',
  deleteQuestion: 'Apagar mensagem?',
  confirmDelete: 'Apagar',
  reply: 'Responder',
  replyInThread: 'Responder na thread',
  repliedMessage: 'Mensagem respondida',
  replies: (n: number) => (n === 1 ? '1 resposta' : `${n} respostas`),
  unreadReplies: 'Respostas não lidas',
  react: (emoji: string) => `Reagir com ${emoji}`,
  reactOpen: 'Reagir',
  mentionsYou: 'menção a você', // the mention block under a row that mentions the viewer (Timeline.tsx:442)
  fileLink: (name: string) => `Baixar ${name}`,
  loadOlder: 'Carregar mensagens anteriores',
  failed: 'Não enviado',
  retry: 'Tentar de novo',
  copyText: 'Copiar texto',
  copied: 'Copiado',
  actionsSheet: 'Ações da mensagem',
  moreActions: 'Mais ações',
  cancel: 'Cancelar',
} as const

export const VOICE = {
  play: 'Tocar',
  pause: 'Pausar',
  group: (duration: string) => `Mensagem de voz, ${duration}`,
  position: 'Posição do áudio',
  speed: (value: string) => `Velocidade: ${value}`,
  failed: 'Não foi possível tocar o áudio.',
  stop: 'Parar gravação',
  discard: 'Descartar',
  timer: (time: string) => `Gravando, ${time}`,
  short: 'Gravação muito curta.',
  denied: 'Não foi possível usar o microfone. Libere o acesso nas configurações do navegador.',
  filename: (extension: string) => `Mensagem de voz.${extension}`,
} as const

// The image viewer and the file states (workspace.md §25.2, §23.3 items 12 and 13; PLANO-MOBILE §0.14). Fonte:
// ImageViewer.tsx (dialog, header, toggle, states), Timeline.tsx ImageBody (thumbnail) and FileBody (states).
export const VIEWER = {
  open: (name: string) => `Abrir imagem ${name}`,
  dialog: (name: string) => `Imagem ${name}`,
  actualSize: 'Ver no tamanho real',
  fit: 'Ajustar à janela',
  loading: 'Carregando…',
  failed: 'Não foi possível carregar a imagem',
  download: 'Baixar',
  close: 'Fechar',
  downloading: 'Baixando…',
  downloadFailed: 'Não foi possível baixar',
} as const

// The approval card (ADR-091, Proposto). Fonte: Timeline.tsx ApprovalCard (group name, footer lines);
// "Você" is the timeline's key.
export const CARD = {
  noticeFrom: (agent: string) => `Aviso de ${agent}`,
  // C3b: the plan's count, its button and the hidden names of the step states (workspace.md §58.6).
  planCount: (done: number, total: number) => `${done} de ${total}`,
  planCountSpoken: (done: number, total: number) => `${done} de ${total} concluídas`,
  planAll: (n: number) => `Ver as ${n} etapas`,
  planLess: 'Ver menos',
  stepDone: 'Concluída:',
  stepRunning: 'Em andamento:',
  stepError: 'Com erro:',
  stepPending: 'Pendente:',
} as const

export const APPROVAL = {
  title: 'Pedido de aprovação',
  titled: (title: string) => `Pedido de aprovação: ${title}`,
  answered: (name: string, time: string) => `${name} às ${time}`,
  changed: (time: string) => `Pedido alterado às ${time}`,
  closed: 'Pedido encerrado',
  you: 'Você',
  // A card that asks for several answers: the counter while it still takes answers.
  needs: (n: number) => `Pede ${n} respostas`,
  progress: (k: number, n: number) => `${k} de ${n} respostas`,
  // ADR-121 dec. 9: the line of who may answer a card that names them (Timeline.tsx answerersLine).
  whoOne: (name: string) => `Só ${name} pode responder`,
  whoMany: (names: string) => `Só ${names} podem responder`,
  whoSelf: 'Só você pode responder',
} as const

// "Aguardando você" on the narrow window (workspace.md §23.2 item 5, §23.4). Fonte: AwaitingScreen.tsx.
export const AWAITING = {
  title: 'Aguardando você',
  summary: (n: number, agents: string) => (n === 1 ? `1 pedido de ${agents}` : `${n} pedidos de ${agents}`),
  inChannel: (channel: string) => `em ${channel}`,
} as const

// The pinned panel (ADR-091, Proposto, dec. 12). Fonte: PinnedPanel.tsx:103 (section name), Timeline.tsx
// updatedOf ("atualizado às" on the same day).
export const PANEL = {
  section: (agent: string) => `Painel de ${agent}`,
  updatedAt: (time: string) => `atualizado às ${time}`,
} as const

// `/` commands (ADR-093, Proposto; A4-4). Fonte: RichComposer.tsx (the popup's name in commands mode, the
// placeholder after the pick), Timeline.tsx (the line under a command message). "Mencionar" is COMPOSER's.
export const COMMANDS = {
  popup: 'Comandos',
  placeholderFor: (agent: string) => `para ${agent}`,
  placeholderHintFor: (hint: string, agent: string) => `${hint} · para ${agent}`,
  lineFor: (agent: string) => `comando para ${agent}`,
} as const

// The agent's form (ADR-103, Proposto; Formulários 1b). Fonte: AgentFormDialog.tsx (footer, status, the
// checkbox list's ceiling, the copy of the validation codes), Field.tsx ("(opcional)"), Timeline.tsx
// formReplyLine. "Enviando…", "Não enviado", "Tentar de novo", "Você" and "Fechar" are other surfaces' keys.
export const FORMS = {
  cancel: 'Cancelar',
  close: 'Fechar',
  optional: '(opcional)',
  failed: 'Não enviado',
  retry: 'Tentar de novo',
  sending: 'Enviando…',
  noAnswer: (agent: string) => `${agent} não respondeu`,
  upTo: (n: number) => `Até ${n}`,
  replied: (name: string, time: string) => `${name} respondeu às ${time}`,
  you: 'Você',
  required: 'Campo obrigatório',
  minLength: (min: number) => `Use pelo menos ${min} caracteres`,
  between: (min: string, max: string) => `Use um valor entre ${min} e ${max}`,
  integer: 'Use um número inteiro',
} as const

// What a row shows while a message is not decrypted yet / could not be. Fonte: Timeline.tsx:178.
export const PLACEHOLDER_TEXTS = ['Aguardando a mensagem…', 'Mensagem indisponível'] as const

// The composer (main and thread) and its link dialog. Fonte: RichComposer.tsx:240 (editor), :341
// (mention listbox), :372-427 (toolbar), :445 (attach), :465-467 (send), :481-483 (edit footer),
// :495-530 (link dialog), :553-563 (reply banner).
export const COMPOSER = {
  editor: 'Mensagem',
  placeholderFor: (name: string) => `Mensagem para ${name}`,
  send: 'Enviar',
  attach: 'Anexar',
  recordVoice: 'Gravar mensagem de voz',
  formatting: 'Formatação',
  bold: 'Negrito',
  italic: 'Itálico',
  bulletedList: 'Lista',
  link: 'Link',
  mention: 'Mencionar',
  save: 'Salvar',
  replyingTo: 'Respondendo a',
  cancelReply: 'Cancelar resposta',
  editing: 'Editando mensagem',
  cancelEdit: 'Cancelar edição',
  commands: 'Comandos',
} as const

export const LINK_DIALOG = {
  dialog: 'Inserir link',
  text: 'Texto',
  url: 'URL',
  insert: 'Inserir',
  cancel: 'Cancelar',
  invalid: 'URL inválida — use http, https ou mailto',
} as const

// The thread panel. Fonte: ThreadPanel.tsx:54 (aside), :58 (close), :81 (replies log).
export const THREAD = {
  panel: 'Thread',
  replies: 'Respostas da thread',
  close: 'Fechar thread',
} as const

// Search. Fonte: SearchField.tsx:57, SearchResults.tsx:68.
export const SEARCH = {
  field: 'Buscar mensagens',
  // The line under the focused, empty field on a wide window (SearchField.tsx, pt-BR search.hint).
  hint: 'Busque em todas as suas conversas',
  results: 'Resultados da busca',
  partial: 'Mostrando o que já foi carregado neste dispositivo',
  nothingFound: (query: string) => `Nada encontrado para “${query}”`,
} as const

// Session surfaces. Fonte: AccountSettings.tsx:204 (sign-out), BootMessage.tsx:120 (access ended),
// :127 (re-login), NewAccessBanner.tsx:36 (notices region), :29 (one new access), :47 (dismiss), the
// neutral screen of a tab without the lock (ADR-065 D3).
export const SESSION = {
  signOut: 'Sair deste navegador',
  ended: 'Seu acesso foi encerrado',
  signInAgain: 'Entrar de novo',
  notices: 'Avisos de segurança da conta',
  newAccess: 'Novo acesso à sua conta',
  dismiss: 'Fui eu, dispensar',
  elsewhere: 'O Tayet já está aberto em outra aba deste navegador',
  useHere: 'Usar aqui',
  takingOver: 'Trazendo o Tayet para esta aba…',
  takeoverStuck: 'A outra aba não respondeu. Feche-a ou volte a ela por um instante.',
} as const

// The account dialog and the profile editor. Fonte: AccountSettings.tsx:199 (dialog), :201 (Fechar,
// also the editor's — ProfileEditor.tsx:122), :215 (Editar);
// ProfileEditor.tsx:118 (dialog), :152/:167/:180 (fields), :133 (Salvar), :111 (saved);
// ProfilePhoto.tsx:98 (add/change), :102 (remove).
export const ACCOUNT = {
  dialog: 'Sua conta',
  close: 'Fechar',
  edit: 'Editar',
  accesses: 'Acessos à sua conta',
  resetEntry: 'Redefinir o acesso da conta',
  reset: 'Redefinir o acesso',
  resetPending: 'Confirme na janela que abriu. Esta tela segue sozinha depois.',
  resetDone: 'Acesso redefinido. Entre de novo para continuar.',
  resetSignInAgain: 'Entrar de novo',
  resetNotDone: 'O acesso não foi redefinido. Você pode tentar de novo.',
  resetTryAgain: 'Tentar de novo',
  resetBannerTitle: 'Esta sessão precisa de você',
} as const

// "Sua conta" on the narrow window and "Abrir no celular" (account-access.md §13). Fonte: AccountSettings.tsx,
// AccountScreen.tsx (back), ResetSheet.tsx (cancel), OpenOnPhoneDialog.tsx, InstallSheet.tsx.
export const ACCOUNT_PHONE = {
  back: 'Voltar',
  cancel: 'Cancelar',
  exportDesktopOnly: 'Disponível no computador',
  openOnPhone: 'Abrir no celular',
  code: 'Código para abrir o Tayet no celular',
  installSheet: 'Instalar o Tayet',
  installRow: 'Instalar na Tela de Início',
  continueInBrowser: 'Continuar no navegador',
  notNow: 'Agora não',
} as const

// "Notificações neste aparelho" in "Sua conta" (account-access.md §18.2; ADR-117, addendum of 26/Nov/2026): the switch
// is named by the row's title. Fonte: AccountSettings.tsx (NotificationsRow).
export const DEVICE_NOTIFICATIONS = {
  title: 'Notificações neste aparelho',
  off: 'Desativadas',
  on: 'Ativadas',
} as const

// "Seus dados" → "Exportar seus dados" (manifesto account-access.md §12). Fonte: AccountSettings.tsx (entry),
// DataExportDialog.tsx (dialog, actions, end titles). `readmeFirstLine` is the first line of the README.txt
// inside the zip (the catalog's dataExport.readme).
export const DATA_EXPORT = {
  entry: 'Exportar seus dados',
  dialog: 'Exportar seus dados',
  prepare: 'Preparar cópia',
  ready: 'Cópia pronta',
  readyWithGaps: 'Cópia pronta, com lacunas',
  download: 'Baixar arquivo',
  close: 'Fechar',
  readmeFirstLine: 'Esta pasta é uma cópia dos seus dados no Tayet.',
} as const

export const NAMES = {
  inUse: 'Esse nome já está em uso. Escolha outro.',
  nicknameTooSoon: /^Você acabou de trocar o apelido\. Tente de novo em (\d+) s\.$/,
} as const

export const PROFILE_EDITOR = {
  dialog: 'Editar perfil',
  nickname: 'Apelido',
  pronouns: 'Pronomes',
  note: 'Recado',
  save: 'Salvar',
  saved: '✓ Salvo',
  addPhoto: 'Adicionar foto',
  changePhoto: 'Trocar',
  removePhoto: 'Remover',
} as const

// Someone else's profile. Fonte: Timeline.tsx:498/:514 and ChannelManagementPanel.tsx:552 (open),
// UserProfileDialog.tsx:180 (dialog), :260 (note section), :294-304 (organization card), :43-46 (presence line),
// :277 (DM CTA).
export const PROFILE = {
  open: (name: string) => `Ver perfil de ${name}`,
  dialog: 'Perfil',
  // The narrow screen's name, once the profile loaded (view-profile.md §8).
  screen: (name: string) => `Perfil de ${name}`,
  sendMessage: 'Enviar mensagem',
  note: 'Recado',
  org: 'Da organização',
  orgName: 'Nome',
  orgJobTitle: 'Cargo',
  presenceOnline: 'Online',
  presenceOffline: 'Offline',
} as const

// "Pessoas" (manifesto account-access.md §9; on the wide window inside the Admin since slice 1c). Fonte:
// AdminPeople.tsx (rows), OrgAdmin.tsx (confirms), InvitePersonDialog.tsx (form, success).
export const PEOPLE = {
  title: 'Pessoas',
  filter: 'Filtrar por nome ou email',
  invite: 'Convidar pessoa',
  kindMember: 'Da organização',
  kindGuest: 'Convidado',
  pending: 'Aguardando a primeira conexão',
  remove: (name: string) => `Remover ${name}`,
  fieldName: 'Nome',
  fieldEmail: 'Email',
  fieldKind: 'Tipo',
  submit: 'Convidar',
  inviteReady: 'Convite pronto',
  copyInstructions: 'Copiar instruções',
  removeConfirm: 'Remover',
  cancelInvite: 'Cancelar convite',
  cancelInviteOf: (name: string) => `Cancelar convite de ${name}`,
} as const

// A Admin da organização (organization-admin.md §2.1, §2.3, §4; PLANO-ADMIN slice 1c). Fonte: OrgAdmin.tsx (shell,
// confirms) and AdminPeople.tsx (pills, table, ⋯ menu). "Pessoas" opens from "Administrar organização" in "Sua conta".
export const ADMIN = {
  entry: 'Administrar organização',
  nav: 'Organização',
  back: 'Voltar às conversas',
  show: 'Mostrar',
  pillAdmins: 'Admins',
  roleAdmin: 'Admin',
  withoutAccess: 'Sem acesso válido',
  actionsFor: (name: string) => `Ações para ${name}`,
  makeAdmin: 'Tornar admin',
  dropAdmin: 'Deixar de ser admin',
  removeFromOrg: 'Remover da organização',
  onlyAdmin: 'Você é o único admin. Torne outra pessoa admin antes.',
  promoteTitle: (name: string) => `Tornar ${name} admin?`,
  demoteSelfTitle: 'Deixar de ser admin?',
  cancel: 'Cancelar',
  self: (name: string) => `${name} (você)`,
  // Slice 1d: the Visão geral (organization-admin.md §2.2, §4; PLANO-ADMIN §8.8 V2–V6).
  overview: 'Visão geral',
  peopleAndAgents: 'Pessoas e agentes',
  admins: 'Administradores',
  manageInPeople: 'Gerenciar em Pessoas',
  onlyYou: 'Só você administra a organização. Se você perder o acesso, ninguém mais consegue convidar nem remover pessoas.',
  addAdmin: 'Adicionar admin',
  pillAll: 'Todas',
  pillOrganization: 'Da organização',
  pillGuests: 'Convidados',
  pillPending: 'Pendentes',
  pillAgents: 'Agentes',
  countOrganization: { one: 'Pessoa da organização', other: 'Pessoas da organização' },
  countGuests: { one: 'Convidado', other: 'Convidados' },
  countPending: { one: 'Convite pendente', other: 'Convites pendentes' },
  countAgents: { one: 'Agente', other: 'Agentes' },
  // "{n} {label}, ver na lista": the card's accessible name.
  countSeeListSuffix: ', ver na lista',
} as const

// Informações básicas (organization-admin.md §2.4, §4; PLANO-ADMIN §8.27). Fonte: AdminOrganization.tsx and the shell's
// signature in OrgAdmin.tsx.
export const ADMIN_ORG = {
  page: 'Informações básicas',
  name: 'Nome da organização',
  nameEmpty: 'Dê um nome à organização.',
  upload: 'Enviar logo',
  replace: 'Trocar logo',
  remove: 'Remover logo',
  format: 'Esse formato não é aceito. Use PNG, JPEG ou WebP.',
  tooLarge: 'O arquivo passa de 1 MB. Escolha uma imagem menor.',
  discard: 'Descartar',
  save: 'Salvar',
  saved: 'Salvo.',
  previewLight: 'Prévia no claro',
  previewDark: 'Prévia no escuro',
  signature: 'Tayet',
} as const

export const ADMIN_GROUPS = {
  nav: 'Grupos',
  subtitle: 'Um @ que avisa um time inteiro de uma vez. Só pessoas da organização entram em grupos.',
  create: 'Criar grupo',
  inactive: 'Desativado',
  members: (n: number) => n === 1 ? '1 pessoa' : `${n} pessoas`,
  empty: 'Nenhum grupo ainda.',
  actionsFor: (handle: string) => `Ações para @${handle}`,
  edit: 'Editar',
  deactivate: 'Desativar',
  reactivate: 'Reativar',
  editTitle: (handle: string) => `Editar @${handle}`,
  name: 'Nome',
  handle: 'Handle',
  description: 'Descrição',
  membersLabel: 'Membros',
  peoplePlaceholder: 'Adicionar pessoa da organização',
  people: 'Pessoas da organização',
  chosen: (n: number) => n === 1 ? '1 membro escolhido' : `${n} membros escolhidos`,
  removeMember: (name: string) => `Remover ${name}`,
  handleTaken: 'Esse @ já está em uso.',
  nameTooLong: 'Use no máximo 40 caracteres.',
  saveFailed: 'Não foi possível salvar. Tente de novo.',
  save: 'Salvar',
  saving: 'Salvando…',
  cancel: 'Cancelar',
  deactivateTitle: (handle: string) => `Desativar @${handle}?`,
  actionFailed: 'Não foi possível concluir. Tente de novo.',
} as const

// Agents in the Admin (organization-admin.md §8.3; ADR-120 Proposto; PLANO-ADMIN 2a-2). Fonte: OrgAdmin.tsx (the
// confirm's agents block, the transfer dialog), OperatorPicker.tsx and AdminPeople.tsx (the ⋯ item).
export const ADMIN_AGENTS = {
  transfer: 'Transferir',
  transferTitle: (name: string) => `Transferir ${name}`,
  transferTo: 'Para quem',
  transferPeople: 'Pessoas da organização',
  countsOne: (n: number, name: string, m: number) => `O agente continua em ${n} conversas em que ${name} está e sai de ${m}.`,
  removeAlong: 'Remover junto',
  transferAlong: 'Transferir para outra pessoa',
  removeAndTransfer: 'Remover e transferir',
} as const

// The Admin's "Agentes" and the create's Operator field (organization-admin.md §8.3 items 5 and 6; account-access.md
// §18.4 item 4; ADR-120 Proposto; PLANO-ADMIN §8.16). Fonte: AdminAgents.tsx, AgentDialog.tsx.
export const ADMIN_AGENTS_PAGE = {
  nav: 'Agentes',
  policy: 'Membros podem criar agentes',
  policyOn: 'Quem faz parte da organização cria e opera os próprios agentes em Sua conta. Convidados não criam.',
  policyOff:
    'Só admins criam agentes. Os agentes que já existem continuam funcionando, e quem os opera continua cuidando deles em Sua conta.',
  inConversations: (n: number) => (n === 1 ? `em ${n} conversa` : `em ${n} conversas`),
  fieldOperator: 'Operador',
  operatorSelf: (name: string) => `Você (${name})`,
} as const

// "Seus agentes" and the agent's exit in the conversation (account-access.md §18; workspace.md §39; ADR-120 Proposto;
// PLANO-ADMIN 2a-3). Fonte: AccountSettings.tsx (the row, the sub-screen), AgentDialog.tsx (the `gerado` step),
// Timeline.tsx (AgentExitRow).
export const OWN_AGENTS = {
  entry: 'Seus agentes',
  create: '+ Criar agente',
  createOnComputer: 'Disponível no computador',
  creationOff: 'A organização desligou a criação de agentes. Você continua cuidando dos que já opera.',
  needsCredential: 'Precisa de credencial nova',
  generate: 'Gerar credencial',
  generateOnComputer: 'Gere a credencial no computador',
  generatedTitle: 'Credencial nova',
  generatedIntro:
    'Este agente está sem credencial. Rode este comando na máquina em que ele vai trabalhar: ele volta às conversas em que já estava.',
} as const
export const AGENT_EXIT = {
  transfer: (agent: string, person: string) => `${agent} saiu: foi transferido para ${person}, que não participa desta conversa.`,
  transferNoName: (agent: string) => `${agent} saiu: passou para outra pessoa, que não participa desta conversa.`,
  removal: (agent: string) => `${agent} saiu: foi removido da organização.`,
  operator: (agent: string, person: string) => `${agent} saiu: ${person}, que o opera, o tirou desta conversa.`,
  operatorByYou: (agent: string) => `${agent} saiu: você o tirou desta conversa.`,
} as const
// The operator's edit (account-access.md §18.4 items 1 and 2, §22; PLANO-ADMIN §8.19). Source: AgentDialog.tsx.
export const OWN_AGENT_EDIT = {
  conversations: 'Conversas',
  takeOut: 'Tirar desta conversa',
  takeOutTitle: (agent: string, conversation: string) => `Tirar ${agent} de ${conversation}?`,
  takeOutConfirm: 'Tirar',
  failed: 'Não deu para concluir agora. Tente de novo.',
  removeAgent: 'Remover agente',
  removeTitle: (agent: string) => `Remover ${agent}`,
  cancel: 'Cancelar',
  empty: 'Este agente não está em nenhuma conversa.',
  count: (n: number) => (n === 1 ? 'em 1 conversa' : `em ${n} conversas`),
  colorMalva: 'Malva',
} as const
// The `agente` screen of the narrow window (account-access.md §18.5 items 3 and 4; PLANO-ADMIN §8.21). Source:
// OwnAgentScreen.tsx.
export const OWN_AGENT_NARROW = {
  screen: 'Agente',
  youOperate: 'Você opera este agente',
  nameColorCredential: 'Nome, cor e credencial',
  desktopOnly: 'Disponível no computador',
  takeOut: 'Tirar',
  removeConfirm: 'Remover',
} as const

// Agentes (manifesto account-access.md §11; ADR-086 Proposto). Fonte: AgentAvatar.tsx (rótulo
// acessível), PeoplePanel.tsx (ações da linha) e AgentDialog.tsx (estados). A marca é o avatar
// (`[data-agent-avatar]` + `[data-agent-mark]`), nunca um selo de texto.
export const AGENTS = {
  mark: 'Agente',
  operatedBy: (name: string) => `operado por ${name}`,
  add: 'Adicionar agente',
  edit: (name: string) => `Editar ${name}`,
  remove: (name: string) => `Remover ${name}`,
  // The agent row's ⋯ items in the Admin (organization-admin.md §2.3 item 5).
  editItem: 'Editar',
  removeItem: 'Remover',
  createTitle: 'Adicionar agente',
  createdTitle: 'Agente criado',
  editTitle: 'Editar agente',
  reissuedTitle: 'Credencial reemitida',
  fieldName: 'Nome',
  fieldColor: 'Cor',
  create: 'Criar agente',
  save: 'Salvar',
  done: 'Concluir',
  reissueCredential: 'Reemitir credencial',
  reissue: 'Reemitir',
  removeConfirm: 'Remover',
  credentialOnce: 'A credencial não será mostrada de novo.',
  copyCredentialOnly: 'Copiar só a credencial',
  colors: {
    areia: 'Areia',
    petroleo: 'Petróleo',
    turquesa: 'Turquesa',
    salvia: 'Sálvia',
    ocre: 'Ocre',
    argila: 'Argila',
    barro: 'Barro',
    malva: 'Malva',
    ardosia: 'Ardósia',
    grafite: 'Grafite',
  },
} as const

// The language row of "Sua conta" (manifesto account-access.md §14), and the English names the language
// spec drives once the app is in English. Fonte: AccountSettings.tsx (row, select, subtitle),
// Workspace.tsx (account footer), BootMessage.tsx (sign-in and access-ended screens), SearchField.tsx
// (field, scope chip). `en` mirrors src/ui/i18n/en.ts the way the rest of this file mirrors pt-BR.ts.
export const LANGUAGE = {
  pt: {
    control: 'Idioma',
    auto: 'Automático',
    portuguese: 'Português',
    everywhere: 'Em todos os seus aparelhos',
  },
  en: {
    signInTitle: 'Sign in to Tayet',
    account: 'Your account',
    close: 'Close',
    control: 'Language',
    auto: 'Automatic',
    portuguese: 'Português',
    device: (language: string) => `This device's language: ${language}`,
    english: 'English',
    signOut: 'Sign out of this browser',
    ended: 'Your access has ended',
    signInAgain: 'Sign in again',
    searchField: 'Search messages',
    scoped: 'here',
  },
} as const

export const MENTION_GROUPS = {
  members: (n: number) => `${n} ${n === 1 ? 'pessoa' : 'pessoas'}`,
  outside: (n: number, handle: string) => n === 1
    ? `1 pessoa do @${handle} não está nesta conversa e não será avisada.`
    : `${n} pessoas do @${handle} não estão nesta conversa e não serão avisadas.`,
  detail: (handle: string) => `Grupo @${handle}`,
  more: (n: number) => `e mais ${n}`,
} as const
