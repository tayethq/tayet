# Decisions

This decision log is kept in Portuguese, the original language of the project.
Este log de decisões é mantido em português, a língua original do projeto.

Generated at release time; do not edit.
This is the index of the architecture decisions and plans cited in this tree.
The documents themselves live in the private development repository.

## Architecture decision records

- ADR-007 — Camada de tradução protocolo→produto (ACL) (Aceito)
- ADR-008 — Representação do identificador opaco de domínio (Aceito)
- ADR-009 — Estratégia de media autenticada e forma do media no contrato de domínio (Aceito)
- ADR-010 — Identidade de mensagem estável sob local echo (optimistic send) (Aceito)
- ADR-011 — Representação de relação no contrato outbound (Aceito)
- ADR-012 — Representação de conteúdo rico e fronteira de sanitização (Aceito)
- ADR-013 — Modelo de recuperação de chave: escrow custodiado atado à identidade OIDC (Aceito)
- ADR-014 — Bootstrap de confiança via IdP e política de verificação sob P1 (Aceito)
- ADR-015 — Fronteira da cripto no barrel: decrypt-fail transitório e vocabulário (Aceito)
- ADR-016 — Media cifrada: decrypt por blob atrás do MediaRef; SW deferido (Aceito)
- ADR-017 — Contrato do serviço de escrow: API mínima, introspecção MAS e write-once (Aceito)
- ADR-018 — Notificação passiva de novo acesso: DomainEvent `account.newAccess` e estado "reconhecido" em account data (Aceito)
- ADR-019 — Fluxo de reset sob custódia: device.attention acionável, verbo de reset no barrel e perda honesta de histórico (Aceito)
- ADR-020 — Token de admin do Synapse headless via mas-cli para o gate de convergência do reset (Aceito)
- ADR-021 — Provisionamento de escrow no dev-stack: serviço de porta fixa distinto do harness, org key gerada-uma-vez gitignored, bind configurável e browser via proxy de dev (Aceito)
- ADR-023 — server_name de produção: apex tayet.app com delegação .well-known (Aceito)
- ADR-026 — Extensão de contrato para ciclo de vida de canal: `channel.added`/`channel.removed` no `DomainEvent` e `archived?` na entidade `Channel` (Aceito)
- ADR-027 — Direção visual do Tayet: "calor contido", acento índigo semântico, chão greige/verde-petróleo, densidade agrupada-por-superfície (Aceito)
- ADR-028 — Arquitetura do design system: DTCG como fonte única, plataformas como saídas geradas, dois tiers (primitivo→semântico), temas light/dark autorados (Aceito)
- ADR-029 — Arquitetura das superfícies de gestão (Track U): container híbrido, mutações await-and-close, fronteira de seleção de pessoas (Aceito)
- ADR-030 — Persistência de sessão client-side e gate de boot com estado de erro (Aceito)
- ADR-031 — Login e onboarding: superfície, estados e vocabulário visual (Aceito)
- ADR-032 — Mecanismo de login OIDC: client estático, sessão renovável, callback no boot (Aceito)
- ADR-033 — Evolução do design system a partir de superfícies reais: off-grid como proposta de token, C6 restrito a hex, lint de ritmo como gate irmão (Aceito)
- ADR-034 — Mecanismo da Trilha 2b: logout com wipe, erros acionáveis, warm via reload; narrowing da ADR-031 (Aceito; D2 superada por ADR-062)
- ADR-035 — Auth-morto mid-session: teardown via falha terminal do refresher (onSessionLost), sinal idempotente; estende a tela revoked da ADR-034 a um gatilho de runtime (Aceito)
- ADR-036 — Tier de componente do design system: terceiro tier (primitivo→semântico→componente), convenção variant×size, consome só semânticos, P1/barrel no componente compartilhado; primeira onda dos seis primitivos puxados (Aceito)
- ADR-037 — Modelo de menção: `Message.mentionsMe` espelha `mine` (booleano derivado na ACL, mxid nunca cruza o barrel); inbound = highlight por push-rule do SDK (coerente com o badge de menção); outbound = intentional mentions (`m.mentions.user_ids`, UI passa UserId de domínio, ACL mapeia mxid) (Aceito)
- ADR-038 — Superfície de gestão como modal, não coluna: thread é a única coluna persistente, o resto consolida no primitivo `Dialog` (ADR-036); confirm/picker viram view-states de um único `Dialog` (um scrim/trap/Esc), encerrando o colapso do `main` na grid de 4 colunas (Aceito)
- ADR-039 — Superfície de auto-identidade: `currentUser(): Promise<User>` derivado na ACL do whoami, retorna `User` opaco (UserId ADR-008 + displayName + avatar?); espelha o padrão `mine` (ADR-007), mxid/whoami confinados à ACL; consumido pelo account shell (footer + modal de conta) (Aceito)
- ADR-040 — Perfil editável: apelido auto-autorado sobre o `displayName`, com `fullName` da org por snapshot. `MyProfile = { fullName; nickname? }`, lido por `getMyProfile()` e escrito por `setNickname()` (`''` limpa); apelido é global (escreve o `displayName`, efetivo = `nickname || fullName`); `fullName` capturado por snapshot no 1º write em `io.tayet.profile` (account-data confinada à ACL); emenda o ADR-039 (one-shot→reativo) (Aceito)
- ADR-041 — Foto de perfil: avatar editável via upload cleartext + `setAvatarUrl`, `MediaRef` opaco. `MyProfile += avatar?: MediaRef`; verbos de mídia dedicados `setAvatar(file)`/`removeAvatar()` (NÃO o patch); upload reusa o `uploadContent` cleartext da Fase-1 (perfil não é E2E), zero touch em crypto/escrow; File/`MediaRef` cruzam o barrel, mxc confinado à ACL (P1). PR-1 de 3 (contrato+ACL; PR-2 render, PR-3 editor) (Aceito)
- ADR-042 — Pronomes via perfil estendido (MSC4133): sink novo, globalmente legível, distinto do account-data; `setNickname` generaliza a `updateMyProfile(patch)` (patch por presença de chave, fan-out interno: nickname→`displayName`, pronouns→`io.tayet.pronouns`); leitura fail-soft; Slice 1 setável+self-visível, Slice 2 (perfil-de-outro in-room) deferida (Aceito)
- ADR-043 — Perfil-de-outro (Slice 2): 1ª superfície de leitura de perfil de outro usuário. `UserProfile extends User { pronouns? }` lido por `getUserProfile(userId)` — uma volta via `getExtendedProfile` (MSC4133: displayname+avatar_url+`io.tayet.pronouns`), fail-soft pro cache in-room; Dialog read-only; dois entry points (autor na Timeline + membro no roster); escopo in-room (não pressupõe `#all`); política de visibilidade deferida (Aceito)
- ADR-044 — Auto-join de convite sem aceitação explícita + convergência de DM nos dois lados: ramo `invite` no `onMyMembership` auto-junta (`joinRoom`) qualquer convite recebido (DM **e** canal); num convite `is_direct`, marca o `m.direct` do convidado (`addDirectRoom(inviter, roomId)`), fechando a divergência em que cada lado via só a própria sala. Comportamento ACL-interno puro — não toca o barrel (`channel.added` já é emitido pela transição `invite→join`). Leitura de `is_direct`+inviter antes do join; guard in-flight; swallow silencioso do erro de join (sem canal em `AclTelemetry`). Glare de criação simultânea (DM-5) deferido (Aceito)
- ADR-045 — Cifragem por visibilidade (`public` → claro; `private`/DM → Megolm); canal da organização com posse de sistema e join idempotente de sessão (Aceito)
- ADR-046 — Topologia de deploy de produção sob `tayet.app`: Synapse em `matrix.`, MAS em `auth.`, SPA em `app.` com escrow same-origin no path `/escrow`; `.well-known` como JSON estático no apex; Caddy como reverse proxy com TLS automático; Dex ausente de produção (Google único upstream); todos os secrets throwaway do dev-stack são dev-only (Aceito)
- ADR-047 — Forma operacional do escrow (fecha o deferido de ADR-013/017/021 destravado pela ❓2): processo per-tenant co-locado no stack Modelo B, org key gerada no provisionamento e nunca commitada, introspecção contra o MAS do próprio tenant via rede interna, same-origin sem CORS; sem HSM nesta fase, com gatilho de re-endurecimento registrado (Aceito)
- ADR-048 — Agnosticismo de IdP como tese de produto: o seam canônico é o `upstream_oauth2` do MAS; Dex entra no stack de produção como stand-in OIDC do dogfood em `login.tayet.app` (host neutro, usuários estáticos); revisa a cláusula "Google único upstream / Dex ausente" do ADR-046; cauda Google rebaixada a opção plugável com gatilho próprio (Aceito)
- ADR-050 — Site institucional em monorepo (`site/` na raiz), artefato estático servido no apex por Caddy `file_server`; fora do Knowledge via `.claudeignore`; gates de produto (P1, render-scan, C6/zero-raw-hex) escopados a `client/` NÃO alcançam `site/`, que é visualmente autocontido (valores crus do design, sem remap pra tokens) (Aceito)
- ADR-051 — Composer WYSIWYG schema-driven (TipTap/ProseMirror) (Aceito)
- ADR-052 — Postura de visibilidade do perfil estendido: leitura autenticada e gateada por sala compartilhada; estreita a cláusula "global-legível por construção" do ADR-042 (Aceito)
- ADR-053 — Redesign do perfil-de-outro: recado auto-autorado no sink dos pronomes, canais em comum por derivação client-side, ação de DM; presença fora por sequenciamento. `UserProfile += note?`, patch ganha 3ª chave, Dialog segue read-only puro (Aceito)
- ADR-054 — Camada organizacional do perfil: sync de diretório out-of-band como autoridade, sink MSC4133 (classe (c)), writer admin efêmero pela client-API; `UserProfile += org?: OrgFields` fora do `updateMyProfile`; migra o `fullName` do snapshot em account-data (revisa ADR-040 dec. 3) (Aceito)
- ADR-055 — Protótipo ratificado como artefato de fidelidade (emenda ADR-033): export verbatim do Claude Design + manifesto de ratificação em `design/prototypes/<superficie>/`, fora do Knowledge e dos gates de `client/`; três espécies de variação (fork de desenho / estado de runtime / andaime); normativo em estrutura, ritmo e tratamento de superfície — cor e escala seguem do sistema; auditoria de px por superfície alimenta o token-delta, PR de token antes do PR de UI quando a escala cresce (Aceito)
- ADR-056 — Presença: semântica de domínio, seam e política de envio (Aceito)
- ADR-057 — Cobertura de chaves por usuário: destinatário estrutural ao nascimento da sessão, custódia de sessão no escrow, discriminador de indisponibilidade graduado (Aceito)
- ADR-058 — Envio exige canal conhecido da sessão e do qual ela é membro (fail-closed): `sendMessage` rejeita canal desconhecido ou sem membership antes de qualquer efeito; revisa o contrato de envio do ADR-010, complementa ADR-015/016 (Aceito)
- ADR-059 — Sinal de sessão perdida = evento canônico do SDK (`SessionLoggedOut`), com a falha de refresh como segundo emissor; teardown de sessão perdida sem rede e com wipe limitado no tempo; boot renova token expirado e só a revogação encerra; revisa ADR-035 D1 (Aceito)
- ADR-060 — Tier de E2E em browser real: Playwright contra o dev-stack, regra de admissão (só o que exige browser real), usuários do tier nascidos pelo Dex via `upstream_oauth2`, seletores por role/texto e fato de protocolo pelo servidor, importa só `test/support`, sem trace no CI (Aceito)
- ADR-061 — Consulta à custódia independente do backup (revisa ADR-057 dec. 6: incondicional em cold, claim e vencedor; warm sob demanda no evento `stalled`); terceira janela de claim — 4S presente e backup ausente provado por `CLAIM_AFTER_ATTEMPTS` tentativas → backup novo sem UIA (Aceito)
- ADR-062 — Ciclo de vida da sessão: sair revoga no emissor (RFC 7009, best-effort com bound; supersede ADR-034 D2), identidade de device = conta Olm (checagem no boot, divergente → device novo; revisa ADR-059 D3), reaper de devices no servidor (Synapse `delete_stale_devices_after` + MAS `inactive_session_expiration`, 30 dias) (Aceito)
- ADR-063 — Reconhecimento de acesso propaga: DomainEvent `account.accessRecognized` (decorre de ADR-018 §4); a ACL ouve o conjunto reconhecido em account data e, no boot, confere a cópia do servidor antes de anunciar, não o cache do sync (Aceito (adendo 2: Aceito))
- ADR-064 — Trace do Playwright permitido no soak noturno (`soak`, só `schedule`/`workflow_dispatch`, só em falha, retenção 3 dias): exceção estreita à ADR-060 D5, que segue valendo no resto do CI (Aceito)
- ADR-065 — Uma aba ativa por origem: lock `navigator.locks` (`tayet.session-owner`) no app, adquirido antes do primeiro uso de token; a aba sem lock é neutra ("Usar aqui"); o requisitante enfileira e o dono cede por reload, sem `steal`; bound nos `clearStores` do boot (decorre de ADR-059/062) (Aceito)
- ADR-066 — Resumo de thread na mensagem raiz: `Message.threadSummary?: { replyCount; latestReplyAt }` derivado na ACL (Thread do SDK, senão a aggregation do servidor na raiz); atualização por `message.edited` da raiz, sem verbo nem evento novo; não-lido por thread segue `getThreadUnread` (decorre de ADR-007/011) (Aceito)
- ADR-067 — Não-lido por thread como sinal booleano derivado de recibos na ACL (`getThreadUnread` → `ThreadUnread = { unread }`), mesma regra em sala cifrada e em claro; sem verbo nem evento novo; contagem do canal fora de escopo (decorre de ADR-066; revisa PLANO-FASE-1-THREADS §2.3) (Aceito)
- ADR-068 — Contagem do canal pela contagem do servidor (sala + Σ threads), uniforme entre sala cifrada e em claro: subclasse de `MemoryStore` na opção pública `store` captura o `/sync` em `setSyncData`; `channel.changed` emitido depois da captura; menção cifrada derivada dos eventos decifrados em memória; recibo no próprio envio; sem request novo nem mudança no barrel (decorre de ADR-067) (Aceito)
- ADR-069 — Forma operacional do agente de custódia (decorre de ADR-057, par do ADR-047): processo co-locado; cofre como conta de serviço sem login (ADR-048 dec. 4); token cunhado pelo `up` com o ramo M2 e sujeito ao reaper do ADR-062; `AGENT_STORAGE_KEY` em `secrets/agent.env`; `agentdata` fora do backup; backups de `secrets/` e `escrowdata` em destinos separados; F8 via `kill-sessions`, nunca `DELETE` de admin; root no VPS estendido ao agente; retrieve negado à identidade de custódia; transparência ao usuário; rollback por opt-out (Aceito)
- ADR-070 — Regime de design dentro do Claude (emenda ADR-055): Design System gerado do repo por target do Style Dictionary, só semânticos, nomes públicos preservados; publicação só pelo owner com diff antes de publicar, sem `editing: off`; 1 canvas por superfície com DS fixado por versão; export por leitura para `design/canvases/<sup>/project/` conferido por sha256; manifesto aponta URL, versão, path, sha e versão do DS; `design/prototypes/` legado congelado; retro-prototipagem da superfície portada; componentes no DS deferidos com gatilho (Aceito)
- ADR-071 — CI no runner self-hosted do owner (decorre da issue #7, par do ADR-064): jobs sem stack (`client`, `escrow`, `agent`) no runner com detecção de stack desviada por env e skip de integração provado por step; jobs com stack só em projeto `spike-ci` com portas em offset e `down -v` com guard literal (fase 2), até lá hospedados atrás de `vars.CI_STACK_HOSTED`; soak semanal só no runner na fase 2; self-hosted nunca roda PR de fork; runner indisponível = gate pendente; chancela interina = 3 jobs verdes + A2 local com saída literal no PR (Aceito)
- ADR-072 — CI fase 2 (decorre do ADR-071, promove as dec. 2 e 3 dele e encerra a dec. 6): `integration-stack` e `soak` no runner self-hosted no projeto `spike-ci` (portas +10000) ao lado da `spike`, com `assert-stack-namespace` antes do bring-up e snapshot/compare do `spike-agent-1`; efemeridade por `ci-reset` antes do `up` e em `if: always()`; leves só em PR e dispatch, `integration-stack` em push de `main` e dispatch, soak semanal; `concurrency` por job no grupo `spike-ci` com `queue: max`; timeouts 30/90 e disco ≥ 20 GiB; chancela = leves verdes + dispatch verde para PR que toca a stack; pré-requisitos do runner (sem sleep, Docker no login, exclusões do antivírus); cache do Playwright persiste no runner (Aceito)
- ADR-073 — Sinais de atenção fora da aba (decorre de ADR-030/065; toca ADR-016/037/068): notificação web emitida pela aba viva por regra do app (`!mine && (dm || mentionsMe)`), sem push-rule nem campo novo no barrel; UTD espera o `message.edited` do mesmo id com teto de 10 s (DM expirada → "Nova mensagem", canal não notifica); supressão no canal selecionado com aba visível e em foco; título/corpo sem id (P1), autor best-effort por `getMembers`; permissão só por gesto, aviso dispensável em `tayet.notifications`; título da aba `(n) Tayet` com n = DMs não lidas + menções; fora: som, silenciar, PWA, Web Push, rajada (Aceito)
- ADR-074 — Busca de mensagens por índice local na ACL (decorre de PLANO-RELEASE-PUBLICA dec. 9; toca ADR-010/015/059/062/065): entradas com ids crus internos e snapshot re-cunhado na leitura; fontes = stream (`received`/`edited`/`removed`) + toda página do `translateAll`; backfill em idle, 10 páginas de 30 por canal por boot, cursor persistido, pausa sob interação; `search.state { preparing; partial; persisting; degraded }` no stream global; `searchMessages` (substring sem caixa/acento, AND, recência) e `getMessage` no barrel; IndexedDB `tayet-search-<hash>` ou memória; wipe nos 4 caminhos de `clearStores` (Aceito)
- ADR-075 — Apagar a própria mensagem (decorre de PLANO-RELEASE-PUBLICA dec. 9 e §8.52; toca ADR-010/073/074): só `mine` com status `sent` (ou sem status); some sem tombstone (`message.removed` → filtro, tradutor → `null`); raiz de thread com respostas não se apaga; confirmação inline em dois passos na barra de ações, sem Dialog; `deleteMessage(messageId)` no `Acl`, não otimista (`redactEvent` e depois `message.removed` com o id estável), sem `reason`; `onLocalEcho` ignora o eco da redação; página com evento redigido tira a entrada do índice; copy em PT; E2E com par sol/tom (Aceito)
- ADR-076 — Desarquivar canal (decorre de PLANO-RELEASE-PUBLICA dec. 9 e §8.53; toca ADR-026/029/055/070): `unarchiveChannel` = `io.tayet.archived {active:false}`, não otimista; `channel.added` só na transição, com `archived` omitido; `getArchivedChannels()` novo, `getChannels` segue só-ativos; consumidor roteia `channel.added` por `archived`; `channel.removed` tira das duas listas e re-snapshota arquivados; omissão real de `archived` no tradutor; seção "Arquivados" na sidebar (manifesto §9), colapso por origem, "Restaurar" para todo membro com falha honesta; E2E par una/vic (Aceito)
- ADR-077 — Re-consulta à custódia por sessão Megolm desconhecida (decorre da #241 e §8.56; revisa ADR-061 D1 e ADR-057 dec. 7): gatilho em `awaited` e `stalled`, backoff 2/4/8/16 s, teto 4 por sessão, mesmo após cold; re-decifragem na mesma volta; `lost` só para `stalled`, após o teto; `awaited` nunca; warm limpo segue zero GET (Aceito)
- ADR-078 — `state_after` (MSC4222) no `/sync` é contrato do homeserver (decorre da #244 e §8.59; toca ADR-026/076 e §8.57): `msc4222_enabled: true` em dev-stack e deploy (CI herda da base); o E2E prova que o homeserver responde `state_after` e o canal readicionado volta com o nome novo; rejeitados remover o `Room` no `leave`, patch no SDK e ler o nome da timeline no tradutor (Aceito)
- ADR-079 — Sessão de sala inacessível é pulada com sinal (decorre da #254 e §8.61; toca ADR-057 dec. 2, ADR-069 e o A6 `room-dead`): `/context` 404/403 → `session-skipped` `reason: 'room-gone'` via `RoomGoneError`; sessão sem primeiro evento com sala fora do alcance do SDK (sem `join`/`invite`) após o sync `PREPARED`/`SYNCING` → mesmo pulo, antes disso `needsBackfill`; retry com backoff segue para rede/5xx/escrow; `skipped` em memória, restart re-emite o sinal uma vez (Aceito)
- ADR-080 — Copy de UI vive num catálogo tipado; locale resolvido por dispositivo (decorre do §0 de idioma e §8.68; toca ADR-055/060/040/007): catálogo próprio em `src/ui/i18n/`, chave tipada, plural `{one, other}`, interpolação `{x}`; locale `tayet.locale` > `navigator.language` > `pt-BR`, aplicado no `lang` antes do render, nunca por conta; toda formatação usa o locale do catálogo; gate não-silenciável (lint + teste) contra literal fora do catálogo; testes assertam o valor do catálogo e o `labels.ts` do E2E o espelha, fixado por teste unit (ADR-060 D4); copy de artboard ratificado é spec (addendum ADR-055 na D2); `v0.1.0` só `pt-BR`, `en` no `v0.1.1` (Aceito)
- ADR-081 — Entrada do roster carrega `self` (decorre do manifesto `channel-management` §2; toca ADR-029/039/007): `boolean` resolvido na ACL, usado pela UI para "· você" e para suprimir ações sobre si; sem `me()` (Aceito)
- ADR-082 — Reset de acesso: aprovação antes do rotate, convergência do half-state, revogação dos outros acessos (decorre da #279 e do §0 de 31/Out; supera em parte o ADR-019 §3; toca ADR-057/061/062/007/060): janela do MAS aberta no gesto, sondagem da aprovação sem consumi-la; half-state (master do 4S ≠ servidor, ou ilegível) vira `resume` de qualquer device + `device.attention` no boot; escrow encerra os outros acessos via `adminapi` no listener interno, antes do rotate + varredura final; origem entra de novo (ADR-062 D1); descritor de 4S novo e `historyPreserved` honesto (Aceito)
- ADR-083 — Pertencimento à organização: conta pré-criada pelo escrow com vínculo por `subject = email`, `#all` por convite, `kind` como state event `io.tayet.member` escrito por `system`, Role `guest` por `kind`, admin da org = flag `admin` do MAS, remoção por deactivate + link removido (supersede ADR-048 no gate; revisa ADR-054/082; toca ADR-045/052/029/026) (Aceito)
- ADR-084 — Templates próprios do MAS (decorre do §0 da P4, PLANO-PESSOAS §0.4; toca ADR-031/028/033): árvore stock 1.27.0 vendored em `infra/mas/templates/` com sha por arquivo, montada por `templates.path`; possuídos `base.html`/`pages/login.html`/`components/idp_brand.html` com copy literal pt-BR; tokens do client embutidos inline pelo render (`_generated/tokens.html`), fonte pelo Caddy de `auth.tayet.app`; G oficial colorido verbatim por `brand_name`; grep-gate de hex no diretório + `mas-cli templates check` na CI (Aceito)
- ADR-085 — Ícone do Google: G do snippet oficial do GSI, sem recorte (supersede ADR-084 dec. 4; toca ADR-031 D1): `<svg>` do "Generate HTML Button Element" verbatim (G de 4 cores sólidas, sem fundo) no slot de 20 px; o zip só tem botões, o tema Dark dele dispensa a caixa branca; conflito snippet × "super G" do texto do guia decidido pelo que o GSI renderiza; gatilho: GSI servir o super G ou o guia publicar G avulso (Aceito)
- ADR-086 — Modelo de agente: identidade por localpart reservado `a-`, `kind: 'agent'` derivado abaixo do barrel, credencial por personal session com device cunhada pelo escrow, agente fora de `#all`, imutabilidade do `kind`, nunca admin, fila de envio no sidecar (estende ADR-083; revisa ADR-083 addendum "nunca cunha para outra conta" e dec. 8; toca ADR-040/054/069/082) (Aceito)
- ADR-087 — Sidecar `tayet-agent`: processo do operador com store cifrado, ids opacos na borda, três superfícies (API nativa, compatibilidade Slack por Socket Mode emulado, MCP) sobre um núcleo, descoberta pelo produto, revogação terminal, lock de instância (estende ADR-086; toca ADR-008/069) (Aceito)
- ADR-088 — Pacote `shared/` (`@tayet/shared`): opção (c) do ADR-007 com o segundo consumidor — `file:../shared` + `resolve.dedupe` do SDK/wasm + `preserveSymlinks`; `exports` `.`/`./internal`/`./leak-scan`; lint de fronteira por nome de pacote com testes negativos; `postbuild` com exatamente 1 SDK e 1 wasm; `errors.ts` e leak-scan no `shared`; cross-import de 5 diretórios; builders de envio em `internal/outbound.ts` (estende ADR-007; toca ADR-060/087) (Aceito)
- ADR-089 — Leak-scan na borda do sidecar: escopo por campo (estruturais com o conjunto completo; conteúdo do usuário só com formas de id e chaves de envelope; acusou → `500 internal` + `leak-blocked` sem valor), padrão de id de evento global com `replyTo` opaco, `mentions?: UserId[]` opcional com opacidade herdada por elemento de array (toca ADR-018/026/087) (Aceito)
- ADR-090 — O agente é do operador: só o operador adiciona o agente a conversas e abre DM com ele — imposto no sidecar (ADR-087 dec. 12), oferecido só a ele no client, com backstop na ACL; operador lido do escrow; remoção como a de gente; sem módulo do Synapse; itens (i)–(iii) depois do app mobile (estende ADR-086; revisa ADR-029 dec. 3; toca ADR-087) (Aceito)
- ADR-091 — Cartão de aprovação e painel fixado: mensagens de tipo próprio; a resposta é de pessoa (membro ou convidado; agente, custódia e `system` nunca), relacionada ao cartão por um tipo de relação próprio e agregada pelo produto — a primeira válida na ordem do servidor (relações do cartão, direção explícita para frente), por uma função pura comum a client e sidecar; fecho por edição do autor e selo do sidecar; regras de notificação tiram resposta e painel das não lidas; painel ancorado no evento de criação, nunca state event, com orçamento de escrita por agente; responder pelo client é um verbo do barrel, com o eco dobrado no cartão; ler o painel também, com a lista filtrada e ordenada pela ACL (estende ADR-086/088; toca ADR-089/090) (Aceito)
- ADR-092 — Nenhum material criptográfico no tree: as chaves do MAS do dev-stack são geradas no primeiro `up` pela imagem fixada, ao lado da config num diretório ignorado pelo git, e a config versionada só aponta os arquivos; trocar as chaves de uma stack existente não pede `reset`; secret scan com gitleaks fixado por versão e sha256 sobre o tree público montado (no `assemble`, no CI público e num job leve do CI privado), sem `.gitleaks.toml`, sem config por variável e com `--ignore-gitleaks-allow`; falso positivo sai na fonte; o histórico privado não é reescrito (relaciona ADR-021/046/071) (Aceito)
- ADR-093 — Comandos `/` de agente: manifesto cifrado ancorado na conversa, marcador de comando e `SendOpts.command` — manifesto de tipo próprio relacionado ao evento de criação, uma mensagem por agente e conversa, atualizada por edição, fora da timeline e das não lidas; leitura tolerante com limites; agregador ancorado comum a painel e comandos; `listCommands`/`commands.changed` com a lista plana ordenada pela ACL; o comando implica a menção e viaja num marcador cifrado; `Message.command` derivado do conteúdo original e do texto mostrado, só de remetente pessoa; o sidecar registra o conjunto declarado e o distribui por hash em `commands.json`, com um agendador comum ao painel e a reedição na entrada; entrega ao agente `command: { name, args }` só para nome declarado e nunca em mensagem editada, e a edição de tipo dobrado nunca vira `message.edited` (decorre de ADR-011/037/086/088/091) (Aceito)
- ADR-094 — Conversa em grupo: `kind: 'group'` marcado pelo state event `io.tayet.conversation` (`{ kind: 'group' }`; só o valor exato classifica), classificado em `roomToChannel` depois do mapa de DMs e antes da visibilidade; `participants?: UserId[]` só no grupo; nome e participantes derivados das pessoas em `join`/`invite`, sem a sessão, a custódia e `system`, nunca o nome da sala; dois gatilhos novos de `channel.changed`; nascimento em preset privado com participantes em PL 50; membros fixos, até 9 participantes, agente só o próprio e só na criação (só no produto); abrir o mesmo conjunto foca a sala existente; conversão em canal privado na mesma sala, irreversível no produto; atenção como DM; `openGroupConversation`/`convertToChannel`; `mpim` no sidecar com token de canal (estende ADR-026/044; toca ADR-029/045/056/057/073/087/090) (Aceito)
- ADR-095 — Deploy parametrizado por domínio: um domínio base por deployment, cinco hosts derivados, valor persistido e imutável (Aceito)
- ADR-096 — Export de dados: formato aberto em pasta e export por pessoa no app (Aceito)
- ADR-097 — Mobile começa por web instalável: o mesmo client com layout estreito em pilha, instalado na tela inicial; service worker só para push; nativo com gatilho (Aceito)
- ADR-098 — Push por Web Push a partir do servidor da organização: gateway de push no compose, chaves por instalação, conteúdo só do que o servidor já lê em claro (Aceito)
- ADR-099 — Leitura dos cartões de aprovação abertos de todas as conversas, atrás do barrel (Aceito)
- ADR-100 — A conversa aberta é lida conforme as mensagens chegam: recibo na chegada com a conversa à vista, na thread aberta e na volta da aba (Aceito)
- ADR-101 — Cartão de aprovação com até 25 opções e edição com botões pela camada Slack (Aceito)
- ADR-103 — Formulários do agente: o agente abre um formulário para a pessoa que clicou ou mandou o comando (Aceito)
- ADR-104 — Cartão de aprovação com vários aprovadores: o cartão declara quantas respostas pede (Aceito)
- ADR-106 — Shell estreito: o login sobrevive à ida ao provedor, a pilha vale por largura e vive no histórico do navegador, e o projeto de teste de celular roda só os specs do estreito (Aceito)
- ADR-109 — Páginas de login em duas línguas, pelo idioma do navegador (Aceito)
- ADR-110 — Cadeia de suprimento do CI: actions por SHA, Dependabot só de actions, scan da imagem do agente no `Publish` e base `node` nova (Aceito)
- ADR-111 — GitHub Release do agente com SBOM CycloneDX e atestado de proveniência (Aceito)
- ADR-112 — Custódia: convite independente do mapa de conversas diretas e reparo ao abrir a conversa (Aceito)
- ADR-114 — Leitura síncrona do estado da conexão no barrel e o sinal de rede do navegador (Aceito)
- ADR-115 — A tela de gestão do canal oferece o que o servidor aceita (Aceito)
- ADR-116 — Conversa direta: marcador de nascimento `{ kind: 'direct' }` e leitura além do mapa (Aceito)
- ADR-117 — Serviço de push próprio no compose: a regra do app chega ao servidor por uma marca na regra de push (Aceito)
- ADR-118 — Serviço de organização: o serviço `org` recebe pessoas e agentes do escrow, que volta a ser só custódia, com as mesmas URLs atrás de `/escrow`; papel de admin e "sem acesso válido" numa leitura, promover e rebaixar com trava do último admin em processo; nome e logo com leitura pública (decorre do `PLANO-ADMIN.md` §0.8; revisa ADR-083/086/087/090/082/047; toca ADR-017/054/057/088/117) (Aceito)
- ADR-120 — Agentes na administração: membro cria os próprios agentes por política, admin transfere e remove com destino, órfão detectável, saídas com motivo em segundo plano pelo próprio agente, operador tira o agente de qualquer conversa (decorre do `PLANO-ADMIN.md` §0.9 e §0.10; revisa ADR-086/090; cumpre ADR-090 dec. 8; toca ADR-118) (Aceito)
- ADR-121 — Cartão de aprovação com quem pode responder: o cartão declara a lista de pessoas (decorre da issue pública `tayethq/tayet#6`; altera ADR-091 dec. 3 e ADR-104 dec. 5 para o cartão com lista) (Aceito)
- ADR-126 — Grupos de menção: um state da organização em #all, escrito pelo org e lido só do system (decorre do `PLANO-LOTE-BASICO.md` §1; forks do owner de 08/Dez/2026) (Aceito)
- ADR-127 — Grupos de menção no conteúdo: a marca do grupo e o nó de menção no rich (decorre do F11, GM4, GM5 e DC4 a DC6 do `PLANO-LOTE-BASICO.md` §1 e dos forks CM1 a CM18 do owner de 08/Dez/2026; relaciona ADR-126, ADR-093, ADR-012, ADR-037 e ADR-117 dec. 3 e dec. 10) (Aceito)
- ADR-130 — Pílula de menção a pessoa: cada chip ancorado num `span` com o índice da entrada na marca `io.tayet.mentions`, pessoa e grupo (decorre do PM-S, de PM-S1 a PM-S5, de A1 a A7 e do que o PM-S mantém de PM1 a PM24 do owner, 13/Dez/2026, e do abandono da lane `slack-person-token-with-group`; revê ADR-127 dec. 1, 3, 7 e 9 e, para mensagens com a chave nova, a dec. 2 no envio e a dec. 6; a checagem da dec. 5 ganha o handle do chip; o client só vai à produção depois do `tayet-agent` novo) (Aceito)

## Plans

- PLANO-ADMIN
- PLANO-AGENTES
- PLANO-BOOT-STORE-ORFAO
- PLANO-CAPACIDADE
- PLANO-CARTAO
- PLANO-CI-INTEGRACAO
- PLANO-COMPOSER
- PLANO-CONVERSAS
- PLANO-CRIPTO-COBERTURA
- PLANO-DEPLOY-DOMINIO
- PLANO-DESIGN-MIGRACAO
- PLANO-DESIGN-SYSTEM
- PLANO-EXPORT-DADOS
- PLANO-FASE-1
- PLANO-FASE-1-EDICAO-RICA
- PLANO-FASE-1-REPLY
- PLANO-FASE-1-THREADS
- PLANO-FASE-1-TRADUTORES
- PLANO-FASE-1-UPLOAD
- PLANO-FASE-2
- PLANO-FASE-2-D2
- PLANO-FASE-2-D3
- PLANO-FASE-2-D3-ADMIN-GATE
- PLANO-FASE-2-ESCROW-C1
- PLANO-FASE-2-ESCROW-C2
- PLANO-FASE-2-ESCROW-D1
- PLANO-FASE-2-MEDIA
- PLANO-FIDELIDADE-DESIGN
- PLANO-GATES
- PLANO-MEMBERSHIP-CANAIS
- PLANO-MENCAO
- PLANO-MOBILE
- PLANO-PERFIL
- PLANO-PERFIL-ORG
- PLANO-PESSOAS
- PLANO-PRESENCA
- PLANO-RELEASE-PUBLICA
- PLANO-TRILHA-A

---

108 architecture decision records, 38 plans, tree 572b458127379ac708beb50909bc6592a375c9fe.
