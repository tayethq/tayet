import type { Messages } from './catalog'

// Copy pt-BR da UI — a fonte (ADR-080 D1). Agrupada pelas famílias do §0 de idioma (29/Out). Copy
// fixada por manifesto (login-onboarding §7, workspace §8–§9, view-profile §7) é spec: muda no
// manifesto primeiro. Copy de artboard é verbatim (addendum ao ADR-055); o que a tela tem e o artboard
// não vai marcado `// sem artboard — fidelidade pendente`: a fatia de fidelidade da superfície resolve.
export const ptBR = {
  boot: {
    connecting: 'Conectando…',
    redirectTitle: 'Levando você ao {provider}…',
    providerFallback: 'provedor',
    redirectDetail: 'Você volta para o Tayet automaticamente.',
    preparingTitle: 'Preparando seu acesso seguro',
    preparingDetail: 'Deixando tudo pronto para você. Leva só um instante.',
    otherTabTitle: 'O Tayet já está aberto em outra aba deste navegador',
    otherTabDetail: 'Continue por lá ou traga o Tayet para esta aba.',
    useHere: 'Usar aqui',
    takeoverStuck: 'A outra aba não respondeu. Feche-a ou volte a ela por um instante.',
    takingOver: 'Trazendo o Tayet para esta aba…',
    signInTitle: 'Entre no Tayet',
    signInDetail: 'Converse com sua equipe, com segurança.',
    continueWith: 'Continuar com {provider}',
    // O provedor quando VITE_SSO_LABEL não vem (main.tsx).
    accountFallback: 'sua conta',
    endedTitle: 'Seu acesso foi encerrado',
    endedDetail: 'Este acesso não está mais ativo. Entre de novo para voltar às suas conversas.',
    signInAgain: 'Entrar de novo',
    signInFailedTitle: 'Não foi possível entrar',
    signInFailedDetail: 'O acesso com {provider} não foi concluído. Tente de novo.',
    tryAgain: 'Tentar de novo',
    startFailedTitle: 'Não foi possível iniciar',
    startFailedDetail: 'Tente novamente. Se o problema continuar, entre de novo neste navegador.',
    retry: 'Tentar novamente',
    connectFailedTitle: 'Não foi possível conectar',
    connectFailedDetail: 'Confira sua conexão e tente novamente.',
  },
  account: {
    title: 'Sua conta',
    edit: 'Editar',
    signOut: 'Sair deste navegador',
    appearance: 'Aparência',
    appearanceFlavor: 'Mesmo cômodo, outro horário',
    themeLight: 'Claro',
    themeDark: 'Escuro',
    language: 'Idioma',
    languageAuto: 'Automático',
    languagePt: 'Português',
    languageEn: 'English',
    languageDevice: 'Idioma deste aparelho: {language}',
    languageEverywhere: 'Em todos os seus aparelhos',
    languageFailed: 'Não foi possível mudar o idioma',
    // Direção B (account-access.md §18.1): os rótulos de seção. O da lista é o `title`.
    preferences: 'Preferências',
    // ADR-117, addendum of 26/Nov/2026; account-access.md §18.2: a linha do interruptor.
    notificationsTitle: 'Notificações neste aparelho',
    notificationsOff: 'Desativadas',
    notificationsOn: 'Ativadas',
    notificationsEnabling: 'Ativando…',
    notificationsFailed: 'Não foi possível ativar. Tente de novo.',
    notificationsBlocked: 'Bloqueadas no sistema',
    notificationsHelp:
      'Com o Tayet fechado, menções e pedidos de aprovação em canais privados não geram aviso. Eles aparecem quando você abre o Tayet.',
    notificationsHelpBlocked: 'Para ativar, permita as notificações do Tayet nas configurações do navegador ou do sistema.',
    accessTitle: 'Acessos à sua conta',
    accessSubtitle: 'Onde sua conta está sendo acessada.',
    accessUnknown: 'Acesso desconhecido',
    thisBrowser: 'Este navegador',
    now: 'agora',
    activeSince: 'Ativo {when}',
    accessCount: { one: '{n} acesso', other: '{n} acessos' },
    accessesOnlyThis: 'Só este navegador',
    openOnPhone: 'Abrir no celular',
    openOnPhoneHint: 'Aponte a câmera para o código',
    openOnPhoneBody: 'Aponte a câmera do celular para o código e entre com a sua conta.',
    openOnPhoneCode: 'Código para abrir o Tayet no celular',
    openOnPhoneHelp: 'O Tayet abre no navegador do celular. No iPhone, você pode instalar na Tela de Início para receber avisos.',
    unknownCount: { one: '{n} desconhecido', other: '{n} desconhecidos' },
    // "Seus agentes" (account-access.md §18.3 a §18.5; PLANO-ADMIN §8.13 L1, L2, P8, P9).
    agents: 'Seus agentes',
    agentsCount: { one: '{n} agente', other: '{n} agentes' },
    agentsNeedCredential: { one: '{n} precisa de credencial nova', other: '{n} precisam de credencial nova' },
    agentConversations: { one: 'em {n} conversa', other: 'em {n} conversas' },
    agentNeedsCredential: 'Precisa de credencial nova',
    agentGenerate: 'Gerar credencial',
    agentGenerateOnComputer: 'Gere a credencial no computador',
    // §18.3 itens 5 a 7 e §18.5 item 2 (PLANO-ADMIN §8.17 S10).
    agentsInvite: 'Crie um agente para trabalhar com você',
    agentsInviteOnComputer: 'Crie um agente no computador',
    agentsEmpty: 'Um agente trabalha com você nas conversas em que você o coloca. Você fica registrado como quem o opera.',
    agentsCreate: '+ Criar agente',
    agentsCreationOff: 'A organização desligou a criação de agentes. Você continua cuidando dos que já opera.',
    resetTitle: 'Redefinir o acesso da conta',
    resetDesc: 'Recomeça do zero. Você entra de novo aqui e em qualquer outro acesso.',
    resetWarning:
      'Você vai precisar entrar de novo — aqui e em qualquer outro acesso à sua conta. Os acessos desta lista deixam de valer.',
    resetCaveat: 'Conteúdos antigos podem se perder.',
    reset: 'Redefinir o acesso',
    cancel: 'Cancelar',
    // sem artboard — fidelidade pendente
    resetPending: 'Confirme na janela que abriu. Esta tela segue sozinha depois.',
    // sem artboard — fidelidade pendente
    resetDone: 'Acesso redefinido. Entre de novo para continuar.',
    // sem artboard — fidelidade pendente
    resetSignInAgain: 'Entrar de novo',
    // sem artboard — fidelidade pendente
    resetNotDone: 'O acesso não foi redefinido. Você pode tentar de novo.',
    // sem artboard — fidelidade pendente
    resetTryAgain: 'Tentar de novo',
    newAccess: { one: 'Novo acesso à sua conta', other: '{n} novos acessos à sua conta' },
    wasItYou: 'Foi você?',
    accessedFrom: 'Sua conta foi acessada a partir de {device}. Foi você?',
    accessedRecently: 'Sua conta foi acessada recentemente. Foi você?',
    securityNotices: 'Avisos de segurança da conta',
    dismissMine: 'Fui eu, dispensar',
    resetBannerLabel: 'Ação necessária na conta',
    resetBannerTitle: 'Esta sessão precisa de você',
    resetBannerDetail: 'Para voltar a acessar o histórico desta conta, redefina o acesso.',
  },
  // A folha e a linha de instalação (login-onboarding.md §10.3 e §12, account-access.md §13.4 e §15). Os avisos
  // dos artboards voltam com o push (ADR-098).
  install: {
    sheetLabel: 'Instalar o Tayet',
    title: 'Instale o Tayet neste iPhone',
    body: 'Com o Tayet na Tela de Início, você recebe avisos de mensagens e de pedidos de aprovação.',
    step1: 'Toque em {share}, na barra do Safari',
    share: 'Compartilhar',
    step2: 'Escolha {add}',
    addToHome: 'Adicionar à Tela de Início',
    step3: 'Abra o Tayet pelo ícone novo e entre com a sua conta',
    continueInBrowser: 'Continuar no navegador',
    notNow: 'Agora não',
    row: 'Instalar na Tela de Início',
    rowHint: 'Para receber avisos de mensagens e de pedidos de aprovação',
  },
  names: {
    inUse: 'Esse nome já está em uso. Escolha outro.',
  },
  profile: {
    editTitle: 'Editar perfil',
    save: 'Salvar',
    saving: 'Salvando…',
    saved: '✓ Salvo',
    saveFailed: 'Não foi possível salvar',
    loading: 'Carregando…',
    loadOwnFailed: 'Não foi possível carregar seu perfil.',
    nickname: 'Apelido',
    nicknamePlaceholder: 'Como você quer ser chamado',
    nicknameTooSoon: 'Você acabou de trocar o apelido. Tente de novo em {n} s.',
    nicknameHint: 'É assim que as pessoas te veem nas conversas. Sem isto, mostramos seu nome.',
    pronouns: 'Pronomes',
    pronounsPlaceholder: 'ex.: ela/dela, ele/dele, elu/delu',
    note: 'Recado',
    notePlaceholder: 'ex.: em foco até quinta, respondo com calma',
    noteHint: 'No que você está. Visível para a sua organização.',
    yourOrg: 'Da sua organização',
    orgName: 'Nome',
    orgJobTitle: 'Cargo',
    orgWorkEmail: 'Email de trabalho',
    orgManaged: 'Gerenciado pela sua organização',
    photo: 'Foto de perfil',
    photoUploading: 'Enviando…',
    photoChange: 'Trocar',
    photoAdd: 'Adicionar foto',
    photoRemove: 'Remover',
    photoFailed: 'Não foi possível atualizar a foto.',
    viewTitle: 'Perfil',
    viewLabel: 'Perfil de {name}',
    loadFailed: 'Não foi possível carregar este perfil.',
    sendMessage: 'Enviar mensagem',
    openFailed: 'Não foi possível abrir a conversa. Tente de novo.',
    org: 'Da organização',
    commonChannels: 'Canais em comum',
    commonChannelsCount: 'Canais em comum · {n}',
    // Labels planos fixados pelo manifesto view-profile §4 item 5 (ADR-056 dec. 5.ii).
    presenceOnline: 'Online',
    presenceAway: 'Ausente',
    presenceOffline: 'Offline',
  },
  search: {
    field: 'Buscar mensagens',
    placeholder: 'buscar',
    scopeAll: 'Buscar em todas as conversas',
    scopeHere: 'Buscar só nesta conversa',
    scopedOn: 'nesta conversa ✓',
    scoped: 'nesta conversa',
    clear: 'Limpar busca',
    clearTitle: 'Limpar (Esc)',
    hint: 'Busque em todas as suas conversas',
    region: 'Resultados da busca',
    results: { one: '{n} resultado', other: '{n} resultados' },
    clearShort: 'limpar',
    preparing: 'Preparando a busca…',
    nothingFound: 'Nada encontrado para “{query}”',
    partial: 'Mostrando o que já foi carregado neste dispositivo',
    today: 'hoje {time}',
    // The date of an older hit: the order of day, month and year is the language's.
    dayMonth: '{day} {month}',
    dayMonthYear: '{day} {month} {year}',
    inThread: 'em thread',
    openFailed: 'Não foi possível abrir esta mensagem',
    unknownAuthor: 'Alguém',
  },
  timeline: {
    // A saída de agente (workspace.md §39 item 3; PLANO-ADMIN §0.9.2 C-a a C-f, §8.13 P10).
    agentExit: {
      transfer: '{agent} saiu: foi transferido para {person}, que não participa desta conversa.',
      transferNoName: '{agent} saiu: passou para outra pessoa, que não participa desta conversa.',
      removal: '{agent} saiu: foi removido da organização.',
      operator: '{agent} saiu: {person}, que o opera, o tirou desta conversa.',
      operatorByYou: '{agent} saiu: você o tirou desta conversa.',
      operatorNoName: '{agent} saiu: quem o opera o tirou desta conversa.',
    },
    messages: 'Mensagens',
    empty: 'Nenhuma mensagem ainda.',
    loadOlder: 'Carregar mensagens anteriores',
    opening: 'Abrindo a mensagem…',
    someone: 'Alguém',
    viewProfile: 'Ver perfil de {name}',
    image: 'Imagem',
    imageAlt: 'imagem',
    unsupported: 'Conteúdo não exibível',
    awaited: 'Aguardando a mensagem…',
    unavailable: 'Mensagem indisponível',
    retry: 'Tentar de novo',
    voicePlay: 'Tocar',
    voicePause: 'Pausar',
    voiceSpeed: 'Velocidade: {v}',
    voiceGroup: 'Mensagem de voz, {duration}',
    voicePosition: 'Posição do áudio',
    voiceFailed: 'Não foi possível tocar o áudio.',
    downloadFailed: 'Não foi possível baixar',
    downloading: 'Baixando…',
    fileDownload: 'Baixar {name}',
    fileFallback: 'Arquivo',
    repliedMessage: 'Mensagem respondida',
    earlierMessage: 'Mensagem anterior',
    edited: '(editado)',
    editMessage: 'Editar mensagem',
    deleteMessage: 'Apagar mensagem',
    deleteQuestion: 'Apagar mensagem?',
    delete: 'Apagar',
    cancel: 'Cancelar',
    sending: 'Enviando…',
    failed: 'Não enviado',
    dayToday: 'hoje',
    dayYesterday: 'ontem',
    reply: 'Responder',
    replyInThread: 'Responder na thread',
    copyText: 'Copiar texto',
    copied: 'Copiado',
    actionsSheet: 'Ações da mensagem',
    moreActions: 'Mais ações',
    replies: { one: '{n} resposta', other: '{n} respostas' },
    lastReplyAt: 'última às {time}',
    lastReplyOn: 'última em {date}',
    justNow: 'agora há pouco',
    unreadReplies: 'Respostas não lidas',
    react: 'Reagir com {emoji}',
    reactOpen: 'Reagir',
    mentionsYou: 'menção a você',
    groupLabel: 'Grupo @{handle}',
    groupMembers: { one: '{n} pessoa', other: '{n} pessoas' },
    groupMore: 'e mais {n}',
    // ADR-093 (Proposto), workspace.md §21.1 item 8: a linha sob a mensagem de comando.
    commandFor: 'comando para {agent}',
    you: 'Você',
  },
  // O visualizador de imagem (workspace.md §25.2, §25.8; PLANO-MOBILE §0.14). "Imagem", "Fechar", "Tentar de
  // novo" e o nome genérico do download ("imagem") são as chaves de `timeline` e de `dialog`.
  viewer: {
    open: 'Abrir imagem {name}',
    openUnnamed: 'Abrir imagem',
    label: 'Imagem {name}',
    actualSize: 'Ver no tamanho real',
    fit: 'Ajustar à janela',
    loading: 'Carregando…',
    failed: 'Não foi possível carregar a imagem',
    download: 'Baixar',
  },
  thread: {
    title: 'Thread',
    unreadReplies: 'Respostas não lidas',
    close: 'Fechar thread',
    replies: 'Respostas da thread',
    empty: 'Nenhuma resposta ainda.',
    someone: 'Alguém',
  },
  // ADR-091 (Proposto): o cartão de aprovação (workspace.md §17.4 e §18). "Enviando…", "Não enviado",
  // "Tentar de novo" e "Você" são as chaves de `timeline`.
  card: {
    noticeFrom: 'Aviso de {agent}',
    from: 'Cartão de {agent}',
    info: 'Informação:',
    success: 'Sucesso:',
    warning: 'Aviso:',
    error: 'Erro:',
    // C3b (workspace.md §58.6; PLANO-CARTAO.md §8.15 TP2, TP3 e TP7).
    stepDone: 'Concluída:',
    stepRunning: 'Em andamento:',
    stepError: 'Com erro:',
    stepPending: 'Pendente:',
    planCount: '{done} de {total}',
    planCountSpoken: '{done} de {total} concluídas',
    planAll: 'Ver as {n} etapas',
    planLess: 'Ver menos',
  },
  approval: {
    title: 'Pedido de aprovação',
    titled: 'Pedido de aprovação: {title}',
    answered: '{name} às {time}',
    answeredNoOption: '{name} respondeu às {time}',
    changed: 'Pedido alterado às {time}',
    closed: 'Pedido encerrado',
    // The counter of a card that asks for several answers, while it still takes answers.
    needs: 'Pede {n} respostas',
    progress: '{k} de {n} respostas',
    // ADR-121 dec. 9: a linha de quem pode responder (workspace.md §41.3 e a errata do §42). Os nomes saem
    // por uma lista só, na conjunção da língua: "você" primeiro, "mais {n}" como último item.
    whoOne: 'Só {name} pode responder',
    whoMany: 'Só {names} podem responder',
    whoSelf: 'Só você pode responder',
    whoNamed: 'Só quem foi nomeado pode responder',
    whoYou: 'você',
    whoMore: 'mais {n}',
  },
  // "Aguardando você" (workspace.md §23.2 item 5, §23.4, §23.11; PLANO-MOBILE §0.20 V5, V6 e V8).
  awaiting: {
    title: 'Aguardando você',
    summary: { one: '{n} pedido de {agents}', other: '{n} pedidos de {agents}' },
    inChannel: 'em {channel}',
    inConversationWith: 'em conversa com {agent}',
  },
  // ADR-103 (Proposto): o formulário do agente (workspace.md §25.5, §25.8, §26, §27). "Enviando…", "Não
  // enviado", "Tentar de novo" e "Você" são as chaves de `timeline`; "Fechar" é a de `dialog`. Título,
  // rótulos, dicas, opções, textos de contexto, erros do agente e o rótulo do envio são do agente.
  form: {
    cancel: 'Cancelar',
    noAnswer: '{agent} não respondeu',
    upTo: 'Até {n}',
    // workspace.md §26 item 8 (I5): no rodapé do cartão e sob a mensagem do comando; {name} é "Você" para
    // a própria pessoa.
    replied: '{name} respondeu às {time}',
    // Os códigos de validação do ACL (FormIssue), forks I1 de 17/Nov/2026.
    issue: {
      required: 'Campo obrigatório',
      minLength: 'Use pelo menos {min} caracteres',
      maxLength: 'Use no máximo {max} caracteres',
      email: 'Use um email válido',
      url: 'Use um endereço completo, como https://exemplo.com',
      number: 'Use um número',
      integer: 'Use um número inteiro',
      between: 'Use um valor entre {min} e {max}',
      atLeast: 'Use um valor de {min} ou mais',
      atMost: 'Use um valor de até {max}',
      date: 'Use uma data válida',
      option: 'Escolha uma das opções',
    },
  },
  // ADR-091 (Proposto) dec. 12 (A3-5): o painel fixado de um agente (manifesto workspace.md §17.4, §19.3).
  panel: {
    section: 'Painel de {agent}',
    updatedAt: 'atualizado às {time}',
    updatedOn: 'atualizado em {date}',
    more: 'mais {n}',
    others: 'Outros painéis',
  },
  composer: {
    postingClosed: 'Só admins do canal postam aqui.',
    postingClosedLabel: 'Postagem restrita',
    placeholder: 'Mensagem',
    placeholderFor: 'Mensagem para {name}',
    placeholderThread: 'Responder na thread',
    field: 'Mensagem',
    mention: 'Mencionar',
    // ADR-093 (Proposto), workspace.md §21.3: nome acessível do popup no modo comando e o placeholder
    // depois da escolha (com ou sem a dica do manifesto).
    commands: 'Comandos',
    commandFor: 'para {agent}',
    commandHintFor: '{hint} · para {agent}',
    formatting: 'Formatação',
    bold: 'Negrito',
    italic: 'Itálico',
    strike: 'Tachado',
    link: 'Link',
    bulletList: 'Lista',
    code: 'Código',
    attach: 'Anexar',
    voiceRecord: 'Gravar mensagem de voz',
    voiceStop: 'Parar gravação',
    voiceDiscard: 'Descartar',
    voiceTimer: 'Gravando, {time}',
    voiceMaximum: 'máx. 5:00',
    voiceLimit: 'Limite de 5 minutos atingido.',
    voiceMicError: 'Não foi possível usar o microfone. Libere o acesso nas configurações do navegador.',
    voiceInterrupted: 'A gravação parou. Tente de novo.',
    voiceShort: 'Gravação muito curta.',
    voiceFile: 'Mensagem de voz',
    groupMembers: { one: '{n} pessoa', other: '{n} pessoas' },
    groupOutside: { one: "{n} pessoa do @{handle} não está nesta conversa e não será avisada.", other: "{n} pessoas do @{handle} não estão nesta conversa e não serão avisadas." },
    send: 'Enviar',
    editCancel: 'Cancelar',
    editSave: 'Salvar',
    linkEdit: 'Editar link',
    linkInsert: 'Inserir link',
    linkRemove: 'Remover',
    linkCancel: 'Cancelar',
    linkSave: 'Salvar',
    linkInsertAction: 'Inserir',
    linkText: 'Texto',
    linkUrl: 'URL',
    linkInvalid: 'URL inválida — use http, https ou mailto',
    replyingTo: 'Respondendo a',
    cancelReply: 'Cancelar resposta',
    // workspace.md §23.11: a faixa de edição do composer estreito e o nome acessível do fechar dela.
    editing: 'Editando mensagem',
    cancelEdit: 'Cancelar edição',
  },
  channel: {
    posting: 'Quem pode postar',
    postingEveryone: 'Todos',
    postingAdmins: 'Só admins',
    postingHelp: 'Vale também para respostas em thread. Todos podem reagir.',
    postingFailed: 'Não foi possível mudar quem pode postar. Tente de novo.',
    privateMark: 'Canal privado',
    manageNamed: 'Gerenciar {name}', // sem artboard — fidelidade pendente
    // The whole phrase, so each language places the mark; the same text as privateMark.
    managePrivate: 'Gerenciar Canal privado {name}', // sem artboard — fidelidade pendente
    manage: 'Gerenciar canal', // sem artboard — fidelidade pendente
    closeManage: 'Fechar gerenciamento do canal', // sem artboard — fidelidade pendente
    details: 'Detalhes do canal',
    openProfile: 'Ver perfil',
    role: 'Papel',
    name: 'Nome',
    topic: 'Tópico',
    saving: 'Salvando…', // sem artboard — fidelidade pendente
    saved: 'Salvo', // sem artboard — fidelidade pendente
    saveFailed: 'Não foi possível salvar. Tente de novo.', // sem artboard — fidelidade pendente
    members: 'Pessoas',
    membersCount: 'Pessoas · {n}',
    add: '+ Adicionar',
    addMember: 'Adicionar pessoa',
    you: '· você',
    roleAdmin: 'Admin',
    roleMember: 'Membro',
    roleGuest: 'Convidado', // sem artboard — fidelidade pendente
    roleFor: 'Papel de {name}',
    roleFailed: 'Não foi possível mudar o papel. Tente de novo.', // sem artboard — fidelidade pendente
    awaiting: 'Aguardando a primeira conexão', // sem artboard — fidelidade pendente
    viewProfile: 'Ver perfil de {name}',
    removeNamed: 'Remover {name}', // sem artboard — fidelidade pendente
    remove: 'Remover',
    removeTitle: 'Remover pessoa',
    removeBody: '{name} vai sair deste canal. Você pode adicionar de novo depois.',
    archiveTitle: 'Arquivar canal',
    archiveBody: 'Este canal será arquivado e sairá da sua lista. Você pode restaurá-lo na seção Arquivados.',
    archive: 'Arquivar',
    leaveTitle: 'Sair do canal',
    leaveBody: 'Você vai sair deste canal e ele vai desaparecer da sua lista.',
    leave: 'Sair',
    cancel: 'Cancelar',
    working: 'Aguarde…',
    close: 'Fechar',
    failed: 'Não foi possível concluir. Tente de novo.',
    loading: 'Carregando…',
    noCandidates: 'Nenhuma pessoa disponível para adicionar',
    rateLimited: 'Você está adicionando pessoas rápido demais. Espere alguns segundos antes de adicionar mais.', // sem artboard — fidelidade pendente
  },
  newConversation: {
    title: 'Nova conversa',
    close: 'Fechar nova conversa', // sem artboard — fidelidade pendente
    type: 'Tipo de conversa', // sem artboard — fidelidade pendente
    channel: 'Canal',
    dm: 'Mensagem direta',
    name: 'Nome do canal',
    visibility: 'Visibilidade',
    visibilityLabel: 'Visibilidade do canal', // sem artboard — fidelidade pendente
    public: 'Público',
    private: 'Privado',
    topic: 'Descrição (opcional)',
    topicPlaceholder: 'Para quê é este canal?',
    addPeople: 'Adicionar pessoas',
    addPeopleHint: 'da sua equipe',
    // PLANO-CAPACIDADE §8.5 (BG2): o teto da criação de canal; o resto entra depois, em Gerenciar canal.
    channelLimit: 'Até {n} pessoas ao criar o canal. Adicione as demais depois, em Gerenciar canal.', // sem artboard — fidelidade pendente
    filterPeople: 'Filtrar por nome',
    removePerson: 'Remover {name}',
    suggestPerson: 'Adicionar {name}', // sem artboard — fidelidade pendente
    to: 'Sua equipe',
    loading: 'Carregando…', // sem artboard — fidelidade pendente
    contactsFailed: 'Não foi possível carregar as pessoas. Tente de novo.', // sem artboard — fidelidade pendente
    noContacts: 'Nenhuma pessoa disponível', // sem artboard — fidelidade pendente
    failed: 'Não foi possível concluir. Tente de novo.', // sem artboard — fidelidade pendente
    cancel: 'Cancelar',
    createChannel: 'Criar canal',
    creating: 'Criando…', // sem artboard — fidelidade pendente
    startConversation: 'Abrir conversa',
    opening: 'Abrindo…', // sem artboard — fidelidade pendente
  },
  list: {
    nav: 'Conversas',
    channels: 'Canais',
    newChannel: 'Novo canal',
    dms: 'Mensagens diretas',
    newDm: 'Nova mensagem direta',
    empty: 'Nenhuma conversa ainda',
    unread: { one: '{n} não lida', other: '{n} não lidas' },
    mentions: { one: '{n} menção', other: '{n} menções' },
    notifyPrompt: 'Receba avisos de mensagens diretas, menções e pedidos de aprovação',
    enableNotifications: 'Ativar notificações',
    dismiss: 'Dispensar',
    archived: 'Arquivados',
    archivedCount: 'Arquivados · {n}',
    restore: 'Restaurar',
    restoreNamed: 'Restaurar {name}',
    restoring: 'Restaurando…',
    restoreFailed: 'Não foi possível restaurar',
    mute: 'Silenciar',
    unmute: 'Reativar avisos',
    muted: 'Avisos silenciados',
    options: 'Opções de {name}',
    muteFailed: 'Não foi possível silenciar. Tente de novo.',
    unmuteFailed: 'Não foi possível reativar os avisos. Tente de novo.',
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
    sectionOptions: 'Opções da seção {name}',
    renameSection: 'Renomear',
    moveSectionUp: 'Mover para cima',
    moveSectionDown: 'Mover para baixo',
    deleteSection: 'Apagar',
    deleteSectionTitle: 'Apagar a seção {name}?',
    deleteSectionEmpty: 'Esta seção não tem conversas.',
    deleteSectionBody: {
      one: 'A conversa volta para a seção padrão.',
      other: 'As {n} conversas voltam para Canais e Mensagens diretas.',
    },
  },
  shell: {
    connecting: 'Conectando…',
    reconnecting: 'Reconectando…',
    offline: 'Sem conexão',
    account: 'Sua conta',
    someone: 'Alguém',
    selectChannel: 'Selecione um canal',
    privateHint: 'Só quem foi adicionado vê este canal',
  },
  notifications: {
    generic: 'Nova mensagem',
    image: 'Enviou uma imagem',
    file: 'Enviou um arquivo',
    unsupported: 'Enviou uma mensagem',
    titleIn: '{author} em {channel}',
    // ADR-086: a notificação do SO não tem avatar — a identificação de agente vai no texto (§15.3).
    titleInAgent: '{author} (agente) em {channel}',
    titleDmAgent: '{name} (agente)',
    // ADR-094 dec. 10 (PLANO-CONVERSAS §0.3.4 item 2): o nome do grupo inclui o autor, então não entra.
    titleInGroup: '{author} em conversa em grupo',
    titleInGroupAgent: '{author} (agente) em conversa em grupo',
    // ADR-091: o corpo da notificação de um cartão de aprovação, com a primeira linha do pedido
    // (workspace.md §18 item 6).
    approvalRequest: 'Pede aprovação: {text}',
  },
  // ADR-094: a conversa em grupo na lista e no cabeçalho (workspace.md §22.3), o limite da criação
  // (new-conversation.md §10.3) e o painel do grupo com converter e sair (channel-management.md §10.3).
  group: {
    alone: 'Só você',
    people: { one: '{n} pessoa', other: '{n} pessoas' },
    agents: { one: '{n} agente', other: '{n} agentes' },
    blockLabel: { one: 'Conversa em grupo, só você', other: 'Conversa em grupo, {n} participantes' },
    limit: 'Até 8 pessoas além de você. Para mais gente, crie um canal.',
    details: 'Detalhes da conversa',
    participants: 'Participantes',
    convert: 'Converter em canal',
    convertBody: 'Esta conversa vira um canal privado, com as mesmas pessoas e todo o histórico. Não dá para desfazer.',
    convertName: 'Nome do canal',
    leave: 'Sair da conversa',
    leaveBody:
      'Você deixa de receber as mensagens desta conversa. Não dá para voltar: ninguém pode adicionar pessoas a uma conversa em grupo.',
  },
  // ADR-086 (Proposto): a marca de agente (workspace.md §15, account-access.md §11). Sem selo de texto
  // visível: `label` é o nome acessível do avatar de agente (role="img").
  agent: {
    label: 'Agente',
    operatedBy: 'operado por {name}',
    // Pessoas + AgentDialog (account-access.md §11.2): copy ratificada verbatim onde há artboard.
    add: 'Adicionar agente',
    edit: 'Editar',
    editLabel: 'Editar {name}',
    remove: 'Remover',
    removeLabel: 'Remover {name}',
    createTitle: 'Adicionar agente',
    createdTitle: 'Agente criado',
    editTitle: 'Editar agente',
    reissuedTitle: 'Credencial reemitida',
    reissueTitle: 'Reemitir credencial de {name}',
    removeTitle: 'Remover {name}',
    intro: 'Um agente é identificado como agente em toda conversa. Você fica registrado como quem o opera.',

    // O campo Operador do criar da Admin (account-access.md §18.4 item 4; PLANO-ADMIN §8.16 N4, N5).
    fieldOperator: 'Operador',
    operatorSelf: 'Você ({name})',
    introOther:
      'Um agente é identificado como agente em toda conversa. {name} passa a responder por ele, encontra o agente em Sua conta e gera a credencial lá.',
    operatorNotMember: 'Esta pessoa não pode operar agentes. Escolha outra.',
    fieldName: 'Nome',
    fieldColor: 'Cor',
    nameInUse: 'Esse nome já está em uso. Escolha outro.',
    // PLANO-ADMIN §8.15 B2, §8.17 S4: a política desligou a criação com o diálogo aberto.
    policyOff: 'A organização desligou a criação de agentes.',
    // criado / reemitido: o comando inteiro (§11.5).
    command: 'Comando',
    copy: 'Copiar',
    copyCredentialOnly: 'Copiar só a credencial',
    nodeRequirement: 'Precisa do Node.js 24 ou mais recente.',
    createdIntro: 'Rode este comando na máquina em que o agente vai trabalhar. Depois, adicione-o às conversas em que ele deve atuar.',
    reissuedIntro: 'A credencial anterior já não funciona. Reinicie o agente com este comando.',
    // gerado (account-access.md §18.4 item 3), com a intro do L3 (PLANO-ADMIN §8.13).
    generatedTitle: 'Credencial nova',
    generatedIntro:
      'Este agente está sem credencial. Rode este comando na máquina em que ele vai trabalhar: ele volta às conversas em que já estava.',
    credentialOnce: 'A credencial não será mostrada de novo.',
    cancel: 'Cancelar',
    create: 'Criar agente',
    save: 'Salvar',
    done: 'Concluir',
    reissueCredential: 'Reemitir credencial',
    reissue: 'Reemitir',
    reissueBody: 'A credencial atual para de funcionar agora. O agente só volta a trabalhar com a nova credencial.',
    removeBody: '{name} sai de todas as conversas e a credencial para de funcionar. As mensagens que enviou continuam visíveis.',
    failed: 'Não deu para concluir agora. Tente de novo.', // sem artboard — fidelidade pendente
    // O editar do operador (account-access.md §18.4 itens 1 e 2, §22; PLANO-ADMIN §8.19 X2, X3, X5, X7). "Carregando…" é
    // `channel.loading`, "Tentar de novo" é `timeline.retry` e "Você" é `timeline.you`.
    conversations: 'Conversas',
    takeOut: 'Tirar desta conversa',
    conversationsEmpty: 'Este agente não está em nenhuma conversa.', // sem artboard (X3)
    conversationsFailed: 'Não foi possível carregar as conversas.', // sem artboard (X3)
    directWith: 'Mensagem direta com {name}', // sem artboard (X2)
    directWithYou: 'Mensagem direta com você',
    conversationMore: 'mais {n}', // sem artboard (X2)
    conversationAlone: 'Conversa sem outras pessoas', // sem artboard (X2)
    takeOutTitle: 'Tirar {agent} de {conversation}?',
    takeOutDirectTitle: 'Tirar {agent} da mensagem direta com {name}?', // sem artboard (X5)
    takeOutDirectYouTitle: 'Tirar {agent} da mensagem direta com você?', // sem artboard (X5)
    takeOutBody: 'O agente sai desta conversa, e quem está nela vê que quem o opera o tirou. Você pode colocá-lo de volta depois.',
    takeOutConfirm: 'Tirar',
    busy: 'O agente ainda está saindo de outras conversas. Tente de novo em instantes.', // sem artboard (X5)
    removeAgent: 'Remover agente',
    // A tela `agente` no estreito (account-access.md §18.5 item 3; PLANO-ADMIN §8.21 Z3).
    youOperate: 'Você opera este agente',
    nameColorCredential: 'Nome, cor e credencial',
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
  },
  // Manifesto account-access.md §9.5. Sem artboard: a ação do convite pendente (§9.2 g) e a falha parcial.
  people: {
    title: 'Pessoas',
    summaryPeople: { one: '{n} pessoa', other: '{n} pessoas' },
    summaryGuests: { one: '{n} convidado', other: '{n} convidados' },
    subtitle: 'Quem faz parte da organização, quem foi convidado de fora e os agentes que trabalham com vocês.', // §11.2
    filter: 'Filtrar por nome ou email',
    clearFilter: 'Limpar',
    invite: 'Convidar pessoa',
    onlyYou: 'Só você por enquanto.',
    noResults: 'Ninguém encontrado para “{term}”.',
    kindMember: 'Da organização',
    kindGuest: 'Convidado',
    pending: 'Aguardando a primeira conexão',
    remove: 'Remover',
    removeLabel: 'Remover {name}',
    fieldName: 'Nome',
    fieldEmail: 'Email',
    fieldKind: 'Tipo',
    fieldChannels: 'Canais',
    emailTaken: 'Esse email já está na organização.',
    helpMember: 'Entra em #all e vê todas as pessoas da organização.',
    helpGuest: 'Só vê os canais em que você colocar. Não entra em #all.',
    removeChannel: 'Tirar {channel}',
    inviteError: 'Não deu para convidar agora. Tente de novo.',
    submit: 'Convidar',
    submitting: 'Convidando…',
    inviteReady: 'Convite pronto',
    instructions: 'Peça para {name} entrar em {address} com a conta Google {email}.',
    copyInstructions: 'Copiar instruções',
    channelsFailed: 'Não deu para adicionar em: {channels}.', // sem artboard — fidelidade pendente
    removeTitle: 'Remover {name}',
    removeBody: '{name} perde o acesso a todos os canais e sai da organização. As mensagens que enviou continuam visíveis.',
    cancelInvite: 'Cancelar convite', // sem artboard — fidelidade pendente
    cancelInviteTitle: 'Cancelar convite de {name}', // sem artboard — fidelidade pendente
    cancelInviteBody: '{name} ainda não entrou. Você pode convidar de novo depois.', // sem artboard — fidelidade pendente
  },
  // Admin da organização (manifesto organization-admin.md §2.1, §2.3, §4; ADR-118; PLANO-ADMIN §8.6). Copy
  // verbatim do §4 onde há; o resto (rótulos acessíveis, vazio sem termo) sem artboard.
  admin: {
    entry: 'Administrar organização',
    title: 'Organização',
    back: 'Voltar às conversas',
    nav: 'Organização',
    show: 'Mostrar',
    pillAll: 'Todas',
    pillOrganization: 'Da organização',
    pillGuests: 'Convidados',
    pillPending: 'Pendentes',
    pillAgents: 'Agentes',
    pillAdmins: 'Admins',
    withoutAccess: 'Sem acesso válido',
    colName: 'Nome',
    colStatus: 'Situação',
    colRole: 'Papel',
    colActions: 'Ações',
    situationAgent: 'Agente',
    roleAdmin: 'Admin',
    noRole: 'Sem papel',
    self: '{name} (você)',
    actionsFor: 'Ações para {name}',
    makeAdmin: 'Tornar admin',
    dropAdmin: 'Deixar de ser admin',
    removeFromOrg: 'Remover da organização',
    onlyAdmin: 'Você é o único admin. Torne outra pessoa admin antes.',
    promoteTitle: 'Tornar {name} admin?',
    promoteBody: '{first} vai poder convidar e remover pessoas, criar agentes e ver a saúde da instalação.',
    demoteTitle: 'Tirar {name} da administração?',
    demoteBody: '{first} continua na organização e nas conversas, sem acesso a esta área.',
    demoteSelfTitle: 'Deixar de ser admin?',
    demoteSelfBody: 'Você perde o acesso a esta área na hora. Só outro admin pode devolver.',
    empty: 'Ninguém encontrado.', // sem artboard — C8 (vazio sem termo)
    // Visão geral (§2.2, §4; PLANO-ADMIN §8.8 V5, V6).
    overview: 'Visão geral',
    peopleAndAgents: 'Pessoas e agentes',
    countOrganization: { one: 'Pessoa da organização', other: 'Pessoas da organização' },
    countGuests: { one: 'Convidado', other: 'Convidados' },
    countPending: { one: 'Convite pendente', other: 'Convites pendentes' },
    countAgents: { one: 'Agente', other: 'Agentes' },
    countSeeList: '{n} {label}, ver na lista',
    admins: 'Administradores',
    manageInPeople: 'Gerenciar em Pessoas',
    onlyYou: 'Só você administra a organização. Se você perder o acesso, ninguém mais consegue convidar nem remover pessoas.',
    addAdmin: 'Adicionar admin',
    adminsFailed: 'Não foi possível carregar os admins. Tente de novo.', // sem artboard — V5
    // Agentes na Admin (organization-admin.md §8.3 itens 1 a 4; ADR-120, Proposto). Copy verbatim do manifesto;
    // a lista de agentes do confirm nomeia o grupo pelo rótulo do artboard.
    orphan: 'Sem operador',
    orphanMeta: 'Quem o operava saiu da organização.',
    transfer: 'Transferir',
    transferTitle: 'Transferir {name}',
    transferBody: 'Escolha quem passa a responder pelo agente. A credencial atual para de funcionar na hora.',
    transferOrphanBody:
      'Ninguém responde por este agente desde que quem o operava saiu da organização. Escolha quem passa a responder por ele.',
    transferTo: 'Para quem',
    transferPlaceholder: 'Escolha uma pessoa da organização',
    transferPeople: 'Pessoas da organização',
    transferCountsOne: 'O agente continua em {n} conversas em que {name} está e sai de {m}.',
    transferCountsMany: 'Os agentes continuam em {n} conversas em que {name} está e saem de {m}.',
    transferNoteOne: '{name} encontra o agente em Sua conta e gera a credencial nova lá.',
    transferNoteMany: '{name} encontra os agentes em Sua conta e gera as credenciais novas lá.',
    agentsQuestionOne: 'O que fazer com o agente de {first}?',
    agentsQuestionMany: 'O que fazer com os {n} agentes de {first}?',
    agentsOf: 'Agentes operados por {name}',
    andMore: 'e mais {n}',
    removeAlong: 'Remover junto',
    removeAlongHintOne: 'Ele deixa todas as conversas e a credencial para de funcionar.',
    removeAlongHintMany: 'Eles deixam todas as conversas e as credenciais param de funcionar.',
    transferAlong: 'Transferir para outra pessoa',
    transferAlongHintOne: 'A credencial atual para de funcionar. Quem receber gera outra.',
    transferAlongHintMany: 'As credenciais atuais param de funcionar. Quem receber gera outras.',
    removeAndTransfer: 'Remover e transferir',

    // A página "Agentes" (organization-admin.md §8.3 itens 5 e 6; ADR-120, Proposto). Copy verbatim do manifesto.
    agents: 'Agentes',
    agentsSubtitle: 'Os agentes que trabalham com vocês e quem responde por cada um.',
    policyLabel: 'Membros podem criar agentes',
    policyOn: 'Quem faz parte da organização cria e opera os próprios agentes em Sua conta. Convidados não criam.',
    policyOff:
      'Só admins criam agentes. Os agentes que já existem continuam funcionando, e quem os opera continua cuidando deles em Sua conta.',
    // PLANO-ADMIN §8.17 S9: a falha do interruptor da política, com chave própria.
    policyFailed: 'Não foi possível concluir. Tente de novo.',

    // "Informações básicas" (organization-admin.md §2.4 e §4; PLANO-ADMIN §8.27). Copy verbatim do manifesto; a
    // falha do salvar é a do E3 (ADR-118 dec. 7).
    basicInfo: 'Informações básicas',
    basicInfoSubtitle: 'O nome e o logo aparecem no topo da barra lateral, no título da aba e nesta área, para todas as pessoas da organização.',
    orgName: 'Nome da organização',
    orgNameHint: 'Até 40 caracteres.',
    orgNameEmpty: 'Dê um nome à organização.',
    orgNameTooLong: 'Use no máximo 40 caracteres.',
    logo: 'Logo',
    logoUpload: 'Enviar logo',
    logoReplace: 'Trocar logo',
    logoRemove: 'Remover logo',
    logoHint: 'PNG, JPEG ou WebP, até 1 MB. A imagem fica quadrada: o que sair do quadrado central é cortado. Sem logo, aparece a inicial do nome.',
    logoFormat: 'Esse formato não é aceito. Use PNG, JPEG ou WebP.',
    logoTooLarge: 'O arquivo passa de 1 MB. Escolha uma imagem menor.',
    discard: 'Descartar',
    save: 'Salvar',
    saving: 'Salvando…',
    saved: 'Salvo.',
    saveFailed: 'Não foi possível salvar. Tente de novo.',
    preview: 'Prévia',
    previewLight: 'Prévia no claro',
    previewDark: 'Prévia no escuro',
    previewTitle: 'Título da aba: “(3) {name}”',
    colAgent: 'Agente',
    colOperator: 'Operador',
    colConversations: 'Conversas',
    inConversations: { one: 'em {n} conversa', other: 'em {n} conversas' },
    agentsEmpty: 'Nenhum agente ainda.',
    agentsEmptyOn: 'Agentes criados por qualquer pessoa da organização aparecem aqui, com quem responde por cada um.',
    agentsEmptyOff: 'Os agentes que você adicionar aparecem aqui, com quem responde por cada um.',
    groups: 'Grupos',
    groupsSubtitle: 'Um @ que avisa um time inteiro de uma vez. Só pessoas da organização entram em grupos.',
    groupCreate: 'Criar grupo',
    colGroup: 'Grupo',
    colDescription: 'Descrição',
    colMembers: 'Membros',
    groupMembers: { one: '{n} pessoa', other: '{n} pessoas' },
    groupInactive: 'Desativado',
    groupNoDescription: '—',
    groupsEmpty: 'Nenhum grupo ainda.',
    groupsEmptyBody: 'Crie um grupo para avisar um time inteiro com um @, como @backend ou @financeiro.',
    groupActionsFor: 'Ações para @{handle}',
    groupEdit: 'Editar',
    groupDeactivate: 'Desativar',
    groupReactivate: 'Reativar',
    groupEditTitle: 'Editar @{handle}',
    groupName: 'Nome',
    groupHandle: 'Handle',
    groupHandleHint: 'Letras minúsculas, números e hífen.',
    groupDescription: 'Descrição',
    groupDescriptionPlaceholder: 'Opcional',
    groupMembersLabel: 'Membros',
    groupPeoplePlaceholder: 'Adicionar pessoa da organização',
    groupChosen: { one: '{n} membro escolhido', other: '{n} membros escolhidos' },
    groupRemoveMember: 'Remover',
    groupRemoveMemberLabel: 'Remover {name}',
    groupHandleTaken: 'Esse @ já está em uso.',
    groupNameTooLong: 'Use no máximo 40 caracteres.',
    groupDescriptionTooLong: 'Use no máximo 120 caracteres.',
    groupSaveFailed: 'Não foi possível salvar. Tente de novo.',
    groupDeactivateTitle: 'Desativar @{handle}?',
    groupDeactivateBody: 'O @{handle} sai do autocompletar. As mensagens antigas continuam mostrando @{handle}, sem avisar ninguém.',
    groupActionFailed: 'Não foi possível concluir. Tente de novo.',
  },
  // Manifesto account-access.md §12.2 (ADR-096): copy do artboard DataExport, verbatim; o estado `falha` é o
  // §12.1 item 7. Os plurais saem do artboard (que só desenha o N) pelo §0.3.6 item 7 do PLANO-EXPORT-DADOS.
  dataExport: {
    entry: 'Exportar seus dados',
    entrySummary: 'Uma cópia do que você enviou',
    desktopOnly: 'Disponível no computador',
    title: 'Exportar seus dados',
    intro: 'Uma cópia do que é seu, montada neste navegador e baixada em um arquivo .zip.',
    includesLabel: 'Entra na cópia',
    includes: {
      profile: 'Seu perfil',
      messages: 'As mensagens e os arquivos que você enviou',
      conversations: 'A lista das suas conversas',
      approvals: 'Suas respostas a pedidos de aprovação',
      accesses: 'Os acessos à sua conta',
      agents: 'Os agentes que você opera',
    },
    othersExcluded: 'Mensagens de outras pessoas não entram.',
    prepare: 'Preparar cópia',
    failed: 'Não deu para preparar a cópia. Tente de novo.',
    preparing: 'Preparando a cópia…',
    preparingLabel: 'Preparando a cópia',
    progress: { one: '{done} de {n} conversa', other: '{done} de {n} conversas' },
    keepOpen: 'Mantenha esta janela aberta até terminar.',
    ready: 'Cópia pronta',
    readyWithGaps: 'Cópia pronta, com lacunas',
    conversations: { one: '{n} conversa', other: '{n} conversas' },
    gapsIntro: {
      one: 'Não deu para ler algumas mensagens em {n} conversa. O arquivo marca onde elas ficariam.',
      other: 'Não deu para ler algumas mensagens em {n} conversas. O arquivo marca onde elas ficariam.',
    },
    gapMessages: { one: '{n} mensagem', other: '{n} mensagens' },
    warning: 'O arquivo traz mensagens de conversas privadas em texto legível. Guarde em um lugar seguro.',
    download: 'Baixar arquivo',
    // O README.txt do arquivo (PLANO-EXPORT-DADOS §0.3.3 "README", mais a linha do endereço de rede do
    // §0.3.6 item 4). Texto fixo: nome, data e contagens estão no manifest.json.
    readme: `Esta pasta é uma cópia dos seus dados no Tayet.

O QUE ESTÁ AQUI

- Seu perfil, os acessos à sua conta e os agentes que você opera: account.json
- A lista das suas conversas, com nome, tipo e a data em que você entrou: manifest.json
- As mensagens que você enviou, na versão final, suas respostas a pedidos
  de aprovação e os formulários que você enviou: um arquivo por conversa,
  na pasta conversations
- Os arquivos que você enviou e a sua foto de perfil: pasta attachments

O QUE NÃO ESTÁ AQUI

- Mensagens de outras pessoas, inclusive as que mencionam você
- Mensagens escritas pelos agentes que você opera
- Reações
- Conversas das quais você saiu
- O registro de auditoria do servidor
- O endereço de rede de cada acesso à sua conta

COMO LER

Os arquivos .json são texto e abrem em qualquer editor. Pessoas e conversas
aparecem pelo nome; os códigos como p1, c1 e m1 só valem dentro desta pasta
e servem para ligar uma coisa à outra.

Uma mensagem que você apagou aparece como "deleted": só a data, sem o
conteúdo. Uma mensagem que este dispositivo não conseguiu ler aparece como
"unreadable", e um arquivo que não pôde ser obtido aparece com
"missing": true. O manifest.json conta essas lacunas por conversa, no
campo "gaps".

CUIDADO

Esta pasta traz em texto legível mensagens de conversas privadas. Guarde em
um lugar seguro.

Esta cópia serve para leitura e para levar seus dados a outro lugar. Ela não
é um backup e não pode ser importada de volta.`,
  },
  dialog: {
    back: 'Voltar',
    close: 'Fechar',
  },
  // O primitivo Field (workspace.md §25.8, §26 item 4): depois do rótulo de um campo opcional.
  field: {
    optional: '(opcional)',
  },
} as const satisfies Messages
