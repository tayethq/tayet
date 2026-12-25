// ── The ONE public surface of the ACL (ADR-007). ───────────────────────────────────────
// Everything above the ACL imports from here and nowhere else. Deep-imports into
// acl/internal/** are forbidden by lint; matrix-js-sdk is importable only inside
// acl/internal/. Protocol ids (Mxid/RoomId/EventId) are intentionally NOT exported — they
// never cross this barrel.
// Vocabulary is neutral too (Leitura B, PR #6): exported NAMES carry no Matrix protocol
// terms — `serverUrl`, not `homeserverUrl`; bootstrap config is not an exception. Enforced
// by the barrel-vocabulary selector in eslint.config.js (conservative deny-list; catches
// top-level exported names, not fields inside exported types).

// Domain vocabulary (clean types — no protocol terminology).
export type {
  Brand,
  ChannelId,
  UserId,
  MentionGroupId,
  MessageId,
  DeviceId,
  AccessId,
  MediaRef,
  RichInline,
  RichBlock,
  CardBlock,
  CardInnerBlock,
  CardText,
  RichDoc,
  Timestamp,
  Role,
  MemberState,
  Presence, // ADR-056: presença global por-pessoa (online/away/offline), consumida pelo dialog no PR-2.
  User,
  UserKind,
  AgentColor, // ADR-086 (Proposto) dec. 1: a cor do avatar de agente, uma das 10.
  Person, // ADR-083: linha da lista de pessoas da organização, a forma de listPeople.
  MyProfile, // ADR-040: camada de perfil editável (fullName da org + nickname auto-autorado), consumida pela UI de "Editar perfil" no PR-2.
  UserProfile, // ADR-043: forma read-only de VER o perfil de OUTRO (User + pronomes), consumida pela sub-tela de perfil-de-outro na Slice 2 PR-2.
  OrgFields, // ADR-054: camada organizacional (nome/cargo/email afirmados pela org), read-only — o writer é o sync out-of-band, não o cliente.
  UnreadState,
  ThreadUnread, // ADR-067: não-lido por thread booleano, derivado de recibos na ACL (mesma regra cifrada/em claro).
  Channel,
  Reaction,
  UnsupportedShape,
  MessageBody,
  AgentPanel, // ADR-091 dec. 12: o painel fixado de um agente numa conversa, a forma de listPanels.
  AgentCommand, // ADR-093 (Proposto): um comando `/` de um agente numa conversa, a forma de listCommands.
  AgentForm, // An agent's form opened for this session, the shape of form.opened and form.changed.
  FormId,
  FormField,
  FormChoices,
  FormOption,
  FormOptionGroup,
  FormState,
  FormIssue,
  FormValues,
  ThreadSummary, // ADR-066: resumo de thread na raiz (contagem + horário da última resposta), derivado na ACL.
  Message,
  Device,
} from '@tayet/shared'

// ACL surface types.
export type {
  NewChannel, // criação de canal (Track U/U3): input do verbo createChannel, consumido pela UI.
  ChannelPatch, // gestão de canal (Track U/U1): input do verbo updateChannel, consumido pela UI.
  RosterEntry, // ADR-081: entrada do roster (pessoa, papel, estado, `self`), a forma de getMembers.
  NewPerson, // ADR-083: input do verbo invitePerson.
  PersonInvite, // ADR-083: resultado de invitePerson, com os canais que falharam.
  NewAgent, // ADR-086: resultado de createAgent (id + credencial exibida uma vez).
  AgentPatch, // ADR-086: input de updateAgent (nome, cor).
  OrgAccess, // ADR-118 dec. 4: resultado de getOrgAccess (admins e sem acesso válido).
  AgentPolicy, // ADR-120 (Proposto) dec. 2: quem cria agentes (membros ou só admins).
  OrgProfile, // ADR-118 (Proposto) dec. 7: nome e endereço do logo da organização (getOrgProfile).
  OrgProfileDraft, // ADR-118 (Proposto) dec. 7 (PLANO-ADMIN §8.27 F2): input de saveOrgProfile (nome e logo).
  OrgLogoChange, // ADR-118 (Proposto) dec. 7 (F2): manter, remover ou trocar o logo, no saveOrgProfile.
  MentionGroup,
  MentionGroupDraft,
  OrgAgent, // ADR-120 (Proposto) dec. 11: linha de getOrgAgents (operador, conversas, órfão).
  OwnAgent, // ADR-120 (Proposto) dec. 11: linha de getOwnAgents (conversas, precisa de credencial).
  AgentConversation, // ADR-120 (Proposto) dec. 10: uma conversa do agente, para quem o opera (getAgentConversations).
  AgentConversationKind, // ADR-120 (Proposto) dec. 10: o marcador da conversa (direta, grupo ou canal).
  AgentConversationMember, // ADR-120 (Proposto) dec. 10: um dos outros membros da conversa sem nome (`self` = esta pessoa).
  AgentTransferCounts, // ADR-120 (Proposto) dec. 3: os números da transferência (fica, sai).
  AgentsOnRemoval, // ADR-120 (Proposto) dec. 4: o destino dos agentes de quem é removido.
  AgentExit, // ADR-120 (Proposto) dec. 9: a saída de um agente, linha da conversa que não é mensagem.
  AgentExitCode, // ADR-120 (Proposto) dec. 8: o motivo da saída.
  SectionId,
  Sections,
  PageCursor,
  Page,
  AwaitingApproval, // ADR-099: one item of approvals.awaiting, for the "Aguardando você" screen (M9b).
  SearchHit, // ADR-074: resultado da busca local (Message + canal + trecho), consumido pela UI de busca no PR 2.
  Unsubscribe,
  ConnectionState,
  ChannelAbilities, // ADR-115: what the session may do in one channel, the shape of getChannelAbilities.
  ChannelPosting,
  DomainEvent,
  ResetOutcome,
  OutgoingBody,
  SendOpts,
  Resolve,
  MediaVariant,
  ResolvedMedia,
  DataExportOptions, // ADR-096: input of exportMyData; consumed by the export dialog (PLANO-EXPORT-DADOS §0.3.6).
  DataExportPart, // ADR-096: one part of exportMyData's output, synthetic identifiers only.
  AccountPreferences, // The account's interface preferences (language), the shape of getAccountPreferences.
  DeviceNotificationSubscription, // ADR-117 dec. 6: the input of enableDeviceNotifications.
  NotificationTarget, // ADR-117 dec. 5: the input of resolveNotificationTarget.
  AclMode,
  ConceptKind,
  AclTelemetry,
  AclOptions,
  Acl,
} from './types'
export type { OpaqueSession } from './session'

// D3 fail-closed.
export {
  UntranslatableConceptError,
  SessionExpiredError,
  RateLimitedError,
  ConnectionError,
  PersonExistsError,
  PeopleUnavailableError,
  LastAdminError, // ADR-118 dec. 5: rebaixar deixaria a organização sem admin.
  NotMemberError, // ADR-118 dec. 5: promover quem não é membro (convidado, removido).
  AgentPolicyError, // ADR-120 (Proposto) dec. 1: a política da organização é `admins`; não fecha a superfície.
  OperatesAgentsError, // ADR-120 (Proposto) dec. 4: remover quem opera agentes sem dizer o que fazer com eles.
  NotOperatorError, // ADR-120 (Proposto) dec. 10: as conversas do agente são só de quem o opera; não mexe no papel de admin.
  AgentBusyError, // ADR-120 (Proposto) dec. 10: o agente ainda está saindo de outras conversas; repetir depois funciona.
  OrgAccessDeniedError, // ADR-118 dec. 6: o serviço recusou o verbo de organização (a superfície fecha).
  OrgNameError, // ADR-118 (Proposto) dec. 7 (I3): nome da organização vazio ou acima de 40 caracteres.
  MentionGroupHandleTakenError,
  MentionGroupDraftError,
  LogoFormatError, // ADR-118 (Proposto) dec. 7 (I2): logo fora de PNG, JPEG e WebP.
  LogoTooLargeError, // ADR-118 (Proposto) dec. 7 (I1): logo acima de 1 MB.
  NameInUseError, // A name collision when saving a channel, agent or nickname, or inviting a person.
  NicknameTooSoonError,
  TooManyMembersError, // PLANO-CAPACIDADE §8.5 (BG7): canal criado com mais de CHANNEL_CREATE_MAX_MEMBERS pessoas.
} from '@tayet/shared'

// ADR-094 (Proposto) dec. 7: o máximo de outros participantes de uma conversa em grupo (quem abre não conta).
export { GROUP_MAX_OTHERS } from '@tayet/shared'

export { splitLinks } from '@tayet/shared'

// PLANO-CAPACIDADE §8.5 (BG2): o máximo de pessoas na criação de um canal (quem cria não conta).
export { CHANNEL_CREATE_MAX_MEMBERS } from '@tayet/shared'

// The factory — the only runtime entry point.
export { createAcl } from './create-acl'

// Web login (ADR-032): the OIDC machinery lives in acl/internal (matrix-js-sdk boundary), exposed
// here as NEUTRAL functions. `buildLoginUrl` returns the authorize URL (the app does the redirect);
// `completeLogin` exchanges the callback code and returns the renewable session already serialized as
// an OpaqueSession (the app never sees token structure). No protocol type or vocabulary crosses here.
export { buildLoginUrl, completeLogin } from './internal/oidc'