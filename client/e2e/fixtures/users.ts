// Usuários do tier E2E (ADR-060 D2). Nascem pelo Dex no 1º login, via `upstream_oauth2` do MAS —
// nunca `register-user`. Entradas espelhadas em infra/dev-stack/dex/config.yaml (allowlist) e
// infra/dev-stack/directory.tsv (atributos org). Senhas throwaway, commitadas como as de
// alice/bob em dev-stack.sh: só valem no dev-stack local/CI.
//
// Regra do tier: um usuário por spec — specs nunca compartilham conta (histórico de um contamina o
// console do outro). erin e frank são do conversation.spec.ts; gina é do login.spec.ts; hana é do new-access.spec.ts;
// ivo e jade são do device-list-staleness.spec.ts, kai e lia do tab-lock.spec.ts, mia e noa do
// timeline.spec.ts, oto e pia do notifications.spec.ts, quim e rita do search.spec.ts, sol e tom do
// delete.spec.ts, una e vic do archive.spec.ts, wal e xan do attachments.spec.ts, yan e zoe do
// compose.spec.ts, ari e bel do channel-lifecycle.spec.ts, cid e deb do account.spec.ts, eli e fay
// do new-device.spec.ts, gus e hal do presence.spec.ts, ian e jon do access-reset.spec.ts, kim e lua do
// org-membership.spec.ts, mel e nic do people.spec.ts, rae e sam do agents.spec.ts, tai e ugo do
// agent-sidecar.spec.ts (a regra vale por PAR: o cenário é entre dois), val, wes e xin do
// group-conversation.spec.ts (por TRIO: a conversa em grupo é entre três) e
// fal, ada e bea do mas-login.spec.ts (sondas, uma por página: fal nunca entra — email não verificado).
// Cada spec de agente tem o seu par, com as salas do par apagadas no início e no fim: jair e zeca do
// agent-approval.spec.ts, lais e malu do agent-approvers.spec.ts (com yuri, só dele, a terceira pessoa do cartão), olga
// só do agent-commands.spec.ts (no canal, só olga e o agente), paco e quel do agent-forms.spec.ts, raul e sara do
// agent-group.spec.ts e tina e vera do agent-panel.spec.ts; gabi, hele e ines do group-manage.spec.ts (por TRIO,
// como val, wes e xin; PLANO-CI-INTEGRACAO §8.R18); zak belongs only to
// login.narrow.spec.ts; lin only to language.spec.ts; nel and oli only to timeline.narrow.spec.ts; pat and ros
// only to copy-text.spec.ts; ted and ula only to actions.narrow.spec.ts; ivy and joe only to composer.narrow.spec.ts; kit and lou only to
// search.narrow.spec.ts; max and ned only to compose.narrow.spec.ts; gael, iris and noe only to
// group-profile.narrow.spec.ts; bia and caio only to agent-form.narrow.spec.ts; luz and rui only to
// awaiting.narrow.spec.ts; edu and flo only to notifications.narrow.spec.ts; tito, vani and yara only to
// channel-details.narrow.spec.ts; cris and duda only to connection.narrow.spec.ts; beto, ciro and enzo only to
// channel-abilities.spec.ts; rafa and sofi only to service-worker.push.spec.ts; nina and omar only to
// notifications-row.push.spec.ts; iara, davi and mila only to org-admin.spec.ts; dora and egon only to
// own-agent-edit.narrow.spec.ts; leo, lena and cora only to org-brand.spec.ts.
// alba and nuno belong only to voice.narrow.spec.ts.
// mara and joel only to announcement.narrow.spec.ts.
// dalva, ester and fabio only to org-groups.spec.ts.
// sueli, tales and ursula only to names.narrow.spec.ts.
export interface E2eUser {
  /** Login no form do Dex (password DB: o campo é o email). */
  email: string
  password: string
}

export const ERIN: E2eUser = { email: 'erin@tayet.local', password: 'erinpass123' }
export const FRANK: E2eUser = { email: 'frank@tayet.local', password: 'frankpass123' }
export const GINA: E2eUser = { email: 'gina@tayet.local', password: 'ginapass123' }
export const HANA: E2eUser = { email: 'hana@tayet.local', password: 'hanapass123' }
export const IVO: E2eUser = { email: 'ivo@tayet.local', password: 'ivopass123' }
export const JADE: E2eUser = { email: 'jade@tayet.local', password: 'jadepass123' }
export const KAI: E2eUser = { email: 'kai@tayet.local', password: 'kaipass123' }
export const LIA: E2eUser = { email: 'lia@tayet.local', password: 'liapass123' }
export const MIA: E2eUser = { email: 'mia@tayet.local', password: 'miapass123' }
export const NOA: E2eUser = { email: 'noa@tayet.local', password: 'noapass123' }
export const OTO: E2eUser = { email: 'oto@tayet.local', password: 'otopass123' }
export const PIA: E2eUser = { email: 'pia@tayet.local', password: 'piapass123' }
export const QUIM: E2eUser = { email: 'quim@tayet.local', password: 'quimpass123' }
export const RITA: E2eUser = { email: 'rita@tayet.local', password: 'ritapass123' }
export const SOL: E2eUser = { email: 'sol@tayet.local', password: 'solpass123' }
export const TOM: E2eUser = { email: 'tom@tayet.local', password: 'tompass123' }
export const UNA: E2eUser = { email: 'una@tayet.local', password: 'unapass123' }
export const VIC: E2eUser = { email: 'vic@tayet.local', password: 'vicpass123' }
export const WAL: E2eUser = { email: 'wal@tayet.local', password: 'walpass123' }
export const XAN: E2eUser = { email: 'xan@tayet.local', password: 'xanpass123' }
export const YAN: E2eUser = { email: 'yan@tayet.local', password: 'yanpass123' }
export const ZOE: E2eUser = { email: 'zoe@tayet.local', password: 'zoepass123' }
export const ARI: E2eUser = { email: 'ari@tayet.local', password: 'aripass123' }
export const BEL: E2eUser = { email: 'bel@tayet.local', password: 'belpass123' }
export const CID: E2eUser = { email: 'cid@tayet.local', password: 'cidpass123' }
export const DEB: E2eUser = { email: 'deb@tayet.local', password: 'debpass123' }
export const ELI: E2eUser = { email: 'eli@tayet.local', password: 'elipass123' }
export const FAY: E2eUser = { email: 'fay@tayet.local', password: 'faypass123' }
export const GUS: E2eUser = { email: 'gus@tayet.local', password: 'guspass123' }
export const HAL: E2eUser = { email: 'hal@tayet.local', password: 'halpass123' }
export const IAN: E2eUser = { email: 'ian@tayet.local', password: 'ianpass123' }
export const JON: E2eUser = { email: 'jon@tayet.local', password: 'jonpass123' }
export const KIM: E2eUser = { email: 'kim@tayet.local', password: 'kimpass123' }
export const LUA: E2eUser = { email: 'lua@tayet.local', password: 'luapass123' }
export const MEL: E2eUser = { email: 'mel@tayet.local', password: 'melpass123' }
export const NIC: E2eUser = { email: 'nic@tayet.local', password: 'nicpass123' }
// Sondas do mas-login.spec.ts (P4-2). fal: email não verificado no Dex, o guard do Google simulado a
// recusa (nunca entra). ada: o spec muda o displayname dela (consentimento comNome/semNome). bea: o
// spec mata as sessões dela (`logged_out`).
export const FAL: E2eUser = { email: 'fal@tayet.local', password: 'falpass123' }
export const ADA: E2eUser = { email: 'ada@tayet.local', password: 'adapass123' }
export const BEA: E2eUser = { email: 'bea@tayet.local', password: 'beapass123' }
// Par do agents.spec.ts (ADR-086, fatia 3). rae: admin da org, pré-criada pelo `up` para o flag (como
// mel); cria, edita, reemite e remove o agente pela UI. sam: a pessoa do par que vê o agente marcado.
export const RAE: E2eUser = { email: 'rae@tayet.local', password: 'raepass123' }
export const SAM: E2eUser = { email: 'sam@tayet.local', password: 'sampass123' }
// Par do agent-sidecar.spec.ts (S-e, PLANO-AGENTES §0.3.9). tai: admin da org, pré-criada pelo `up` para o
// flag (como rae); cria o agente pela UI e roda o comando mostrado. ugo: a pessoa do par que lê o agente.
export const TAI: E2eUser = { email: 'tai@tayet.local', password: 'taipass123' }
export const UGO: E2eUser = { email: 'ugo@tayet.local', password: 'ugopass123' }
// Trio do group-conversation.spec.ts (ADR-094, PR-4). val abre o grupo pela tela (A); wes o vê e lê (B); xin
// completa o conjunto (C) — loga para entrar no canal da organização e no conjunto conhecido dos outros.
export const VAL: E2eUser = { email: 'val@tayet.local', password: 'valpass123' }
export const WES: E2eUser = { email: 'wes@tayet.local', password: 'wespass123' }
export const XIN: E2eUser = { email: 'xin@tayet.local', password: 'xinpass123' }
// Terceira pessoa do agent-approvers.spec.ts (vários aprovadores), ao lado do par lais/malu.
export const YURI: E2eUser = { email: 'yuri@tayet.local', password: 'yuripass123' }
// Only for login.narrow.spec.ts (phone project): the login with the return from the provider in a new tab.
export const ZAK: E2eUser = { email: 'zak@tayet.local', password: 'zakpass123' }
// Pair of workspace.narrow.spec.ts only (phone project): lev uses the narrow shell, mae writes to lev.
export const LEV: E2eUser = { email: 'lev@tayet.local', password: 'levpass123' }
export const MAE: E2eUser = { email: 'mae@tayet.local', password: 'maepass123' }
// Only for language.spec.ts (desktop project): the device in English, the account's language changed and back.
export const LIN: E2eUser = { email: 'lin@tayet.local', password: 'linpass123' }
// Pair of timeline.narrow.spec.ts only (phone project): nel reads at 390×844 with touch, oli writes on a wide window.
export const NEL: E2eUser = { email: 'nel@tayet.local', password: 'nelpass123' }
export const OLI: E2eUser = { email: 'oli@tayet.local', password: 'olipass123' }
// Pair of copy-text.spec.ts only (desktop project): pat copies from the wide action bar, ros writes to pat.
export const PAT: E2eUser = { email: 'pat@tayet.local', password: 'patpass123' }
export const ROS: E2eUser = { email: 'ros@tayet.local', password: 'rospass123' }
// Pair of actions.narrow.spec.ts only (phone project): ted acts on messages by touch at 390×844, ula writes to ted.
export const TED: E2eUser = { email: 'ted@tayet.local', password: 'tedpass123' }
export const ULA: E2eUser = { email: 'ula@tayet.local', password: 'ulapass123' }
// Pair of viewer.spec.ts only (desktop project): gil opens the image viewer and downloads, hugo sends the media.
export const GIL: E2eUser = { email: 'gil@tayet.local', password: 'gilpass123' }
export const HUGO: E2eUser = { email: 'hugo@tayet.local', password: 'hugopass123' }
// Pair of media.narrow.spec.ts only (phone project): dan opens images and files by touch at 390×844, eva sends them.
export const DAN: E2eUser = { email: 'dan@tayet.local', password: 'danpass123' }
export const EVA: E2eUser = { email: 'eva@tayet.local', password: 'evapass123' }
// Pair of composer.narrow.spec.ts only (phone project): ivy writes from the narrow composer at 390×844, joe writes to ivy.
export const IVY: E2eUser = { email: 'ivy@tayet.local', password: 'ivypass123' }
export const JOE: E2eUser = { email: 'joe@tayet.local', password: 'joepass123' }
// Pair of search.narrow.spec.ts only (phone project): kit searches at 390×844, lou writes to kit.
export const KIT: E2eUser = { email: 'kit@tayet.local', password: 'kitpass123' }
export const LOU: E2eUser = { email: 'lou@tayet.local', password: 'loupass123' }
// Pair of compose.narrow.spec.ts only (phone project): max opens "Nova conversa" at 390×844, ned is the one max picks.
export const MAX: E2eUser = { email: 'max@tayet.local', password: 'maxpass123' }
export const NED: E2eUser = { email: 'ned@tayet.local', password: 'nedpass123' }
// Only for account.narrow.spec.ts (phone project): ira uses "Sua conta" at 390×844.
export const IRA: E2eUser = { email: 'ira@tayet.local', password: 'irapass123' }
// Trio of group-profile.narrow.spec.ts only (phone project): gael reads the details and profiles at 390×844 and
// leaves, iris opens the group on a wide window, noe completes the set.
export const GAEL: E2eUser = { email: 'gael@tayet.local', password: 'gaelpass123' }
export const IRIS: E2eUser = { email: 'iris@tayet.local', password: 'irispass123' }
export const NOE: E2eUser = { email: 'noe@tayet.local', password: 'noepass123' }
// Pair of agent-form.narrow.spec.ts only (phone project): bia (org admin) creates the agent on a wide window,
// caio fills its form at 390×844.
export const BIA: E2eUser = { email: 'bia@tayet.local', password: 'biapass123' }
export const CAIO: E2eUser = { email: 'caio@tayet.local', password: 'caiopass123' }
export const LUZ: E2eUser = { email: 'luz@tayet.local', password: 'luzpass123' }
export const RUI: E2eUser = { email: 'rui@tayet.local', password: 'ruipass123' }
// Pair of notifications.narrow.spec.ts only (phone project): edu is notified at 390×844 and taps a thread reply's
// notification, flo writes to edu on a wide window.
export const EDU: E2eUser = { email: 'edu@tayet.local', password: 'edupass123' }
export const FLO: E2eUser = { email: 'flo@tayet.local', password: 'flopass123' }
// channel-details.narrow.spec.ts (phone project): tito administers, vani is a member, yara is added and removed.
export const TITO: E2eUser = { email: 'tito@tayet.local', password: 'titopass123' }
export const VANI: E2eUser = { email: 'vani@tayet.local', password: 'vanipass123' }
export const YARA: E2eUser = { email: 'yara@tayet.local', password: 'yarapass123' }
// Pair of connection.narrow.spec.ts only (phone project): cris (org admin) creates the agent and watches the sidebar's
// connection line on a wide window, duda watches the connection strip at 390×844.
export const CRIS: E2eUser = { email: 'cris@tayet.local', password: 'crispass123' }
export const DUDA: E2eUser = { email: 'duda@tayet.local', password: 'dudapass123' }
// Trio of channel-abilities.spec.ts only (ADR-115): beto creates a private channel and adds ciro, a member who adds
// enzo; enzo, a guest (ORG_GUESTS in dev-stack.sh), creates his own channel, renames it and archives it.
export const BETO: E2eUser = { email: 'beto@tayet.local', password: 'betopass123' }
export const CIRO: E2eUser = { email: 'ciro@tayet.local', password: 'ciropass123' }
export const ENZO: E2eUser = { email: 'enzo@tayet.local', password: 'enzopass123' }
// The iPhone's Safari as it names itself (PLANO-MOBILE M7 I1), for the specs of the install sheet.
export const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

// Pair of service-worker.push.spec.ts only (the push project, ADR-117): sofi writes, rafa is notified.
export const RAFA: E2eUser = { email: 'rafa@tayet.local', password: 'rafapass123' }
export const SOFI: E2eUser = { email: 'sofi@tayet.local', password: 'sofipass123' }
export const NINA: E2eUser = { email: 'nina@tayet.local', password: 'ninapass123' }
export const OMAR: E2eUser = { email: 'omar@tayet.local', password: 'omarpass123' }
// Trio of org-admin.spec.ts only (PLANO-ADMIN slice 1c): iara is the admin (pre-created by `up` for the flag); davi
// and mila are members, pre-created so davi can be promoted before his first login.
export const IARA: E2eUser = { email: 'iara@tayet.local', password: 'iarapass123' }
export const DAVI: E2eUser = { email: 'davi@tayet.local', password: 'davipass123' }
export const MILA: E2eUser = { email: 'mila@tayet.local', password: 'milapass123' }
// org-admin-agents.spec.ts only (PLANO-ADMIN 2a-2, 2a-3): lara is the admin (pre-created by `up` for the flag); teo
// receives agents; rosa reads as a member and joao as a guest (ORG_GUESTS), in 2a-3.
export const LARA: E2eUser = { email: 'lara@tayet.local', password: 'larapass123' }
export const TEO: E2eUser = { email: 'teo@tayet.local', password: 'teopass123' }
export const ROSA: E2eUser = { email: 'rosa@tayet.local', password: 'rosapass123' }
export const JOAO: E2eUser = { email: 'joao@tayet.local', password: 'joaopass123' }
// Pair of agent-answerers.spec.ts only (chromium project, ADR-121 dec. 9): caue (org admin) creates the agent and is
// outside the card's list; dina is the person the card names.
export const CAUE: E2eUser = { email: 'caue@tayet.local', password: 'cauepass123' }
export const DINA: E2eUser = { email: 'dina@tayet.local', password: 'dinapass123' }
// Pair of agent-answerers.narrow.spec.ts only (phone project): elza (org admin) creates the agent on a wide window and
// is the person named; fabi, at 390×844, is outside the list.
export const ELZA: E2eUser = { email: 'elza@tayet.local', password: 'elzapass123' }
export const FABI: E2eUser = { email: 'fabi@tayet.local', password: 'fabipass123' }
// Trio of own-agent-edit.spec.ts only (PLANO-ADMIN 2c-2): nara creates and operates the agent; otto is the other member
// of the channel; ravi is a member who does not operate it (pre-created by `up`, his token minted for a raw 403).
export const NARA: E2eUser = { email: 'nara@tayet.local', password: 'narapass123' }
export const OTTO: E2eUser = { email: 'otto@tayet.local', password: 'ottopass123' }
export const RAVI: E2eUser = { email: 'ravi@tayet.local', password: 'ravipass123' }
// Pair of own-agent-edit.narrow.spec.ts only (PLANO-ADMIN 2c-3): dora creates and operates the agent, on a fine and on a
// coarse pointer; egon is the other member of the channel she takes it out of.
export const DORA: E2eUser = { email: 'dora@tayet.local', password: 'dorapass123' }
export const EGON: E2eUser = { email: 'egon@tayet.local', password: 'egonpass123' }
// Trio of group-manage.spec.ts only (ADR-094): gabi opens and manages the group (A), hele reads (B), ines completes the
// set (C).
export const GABI: E2eUser = { email: 'gabi@tayet.local', password: 'gabipass123' }
export const HELE: E2eUser = { email: 'hele@tayet.local', password: 'helepass123' }
export const INES: E2eUser = { email: 'ines@tayet.local', password: 'inespass123' }
// One pair per agent spec (PLANO-CI-INTEGRACAO §8.R18). The first of each pair is an org admin, pre-created by `up` for
// the flag (as tai), and creates the agent through the UI; the second is the pair's other person.
// agent-approval.spec.ts only: jair creates the agent, zeca answers its card.
export const JAIR: E2eUser = { email: 'jair@tayet.local', password: 'jairpass123' }
export const ZECA: E2eUser = { email: 'zeca@tayet.local', password: 'zecapass123' }
// agent-approvers.spec.ts only: lais creates the agent, malu answers beside yuri.
export const LAIS: E2eUser = { email: 'lais@tayet.local', password: 'laispass123' }
export const MALU: E2eUser = { email: 'malu@tayet.local', password: 'malupass123' }
// agent-commands.spec.ts only: olga creates the agent and types its commands; the channel holds only olga and the agent.
export const OLGA: E2eUser = { email: 'olga@tayet.local', password: 'olgapass123' }
// agent-forms.spec.ts only: paco creates the agent, quel fills its forms.
export const PACO: E2eUser = { email: 'paco@tayet.local', password: 'pacopass123' }
export const QUEL: E2eUser = { email: 'quel@tayet.local', password: 'quelpass123' }
// agent-group.spec.ts only: raul creates the agent, sara is the pair's other person.
export const RAUL: E2eUser = { email: 'raul@tayet.local', password: 'raulpass123' }
export const SARA: E2eUser = { email: 'sara@tayet.local', password: 'sarapass123' }
// agent-panel.spec.ts only: tina creates the agent, vera joins after its writes.
export const TINA: E2eUser = { email: 'tina@tayet.local', password: 'tinapass123' }
export const VERA: E2eUser = { email: 'vera@tayet.local', password: 'verapass123' }

// Pair of org-brand.spec.ts only (PLANO-ADMIN 4a-2a): leo is a member who watches the organization's mark change live,
// in both widths; lena is a guest (ORG_GUESTS) who reads it after a reload.
export const LEO: E2eUser = { email: 'leo@tayet.local', password: 'leopass123' }
export const LENA: E2eUser = { email: 'lena@tayet.local', password: 'lenapass123' }
// The admin of org-brand.spec.ts's page tests only (PLANO-ADMIN 4a-2b, F3): saves Informações básicas through the UI
// (pre-created by `up` for the flag, like lara).
export const CORA: E2eUser = { email: 'cora@tayet.local', password: 'corapass123' }

export const ALBA: E2eUser = { email: 'alba@tayet.local', password: 'albapass123' }
export const NUNO: E2eUser = { email: 'nuno@tayet.local', password: 'nunopass123' }

export const VITO: E2eUser = { email: 'vito@tayet.local', password: 'vitopass123' }
export const ZARA: E2eUser = { email: 'zara@tayet.local', password: 'zarapass123' }

// mute.narrow.spec.ts only: lino on the phone, rute on a wide window.
export const LINO: E2eUser = { email: 'lino@tayet.local', password: 'linopass123' }
export const RUTE: E2eUser = { email: 'rute@tayet.local', password: 'rutepass123' }

// sections.narrow.spec.ts only: telma on both devices, edna as her peer.
export const TELMA: E2eUser = { email: 'telma@tayet.local', password: 'telmapass123' }
export const EDNA: E2eUser = { email: 'edna@tayet.local', password: 'ednapass123' }

// announcement.narrow.spec.ts only: mara creates the channels, joel is a member.
export const MARA: E2eUser = { email: 'mara@tayet.local', password: 'marapass123' }
export const JOEL: E2eUser = { email: 'joel@tayet.local', password: 'joelpass123' }

// org-groups.spec.ts only: dalva is the admin, ester and fabio are the members of the groups.
export const DALVA: E2eUser = { email: 'dalva@tayet.local', password: 'dalvapass123' }
export const ESTER: E2eUser = { email: 'ester@tayet.local', password: 'esterpass123' }
export const FABIO: E2eUser = { email: 'fabio@tayet.local', password: 'fabiopass123' }

// mention-groups.spec.ts only: gilda is minted and manages the group, helio and nilo use the browser.
export const GILDA: E2eUser = { email: 'gilda@tayet.local', password: 'gildapass123' }
export const HELIO: E2eUser = { email: 'helio@tayet.local', password: 'heliopass123' }
export const NILO: E2eUser = { email: 'nilo@tayet.local', password: 'nilopass123' }


// names.narrow.spec.ts only: sueli is the admin and tales and ursula are members.
export const SUELI: E2eUser = { email: 'sueli@tayet.local', password: 'suelipass123' }
export const TALES: E2eUser = { email: 'tales@tayet.local', password: 'talespass123' }
export const URSULA: E2eUser = { email: 'ursula@tayet.local', password: 'ursulapass123' }

// agent-card (wide and phone): one operator and two named reviewers per spec.
export const LIVIA: E2eUser = { email: 'livia@tayet.local', password: 'liviapass123' }
export const SAMUEL: E2eUser = { email: 'samuel@tayet.local', password: 'samuelpass123' }
export const CARDRAFA: E2eUser = { email: 'cardrafa@tayet.local', password: 'cardrafapass123' }
export const CELINA: E2eUser = { email: 'celina@tayet.local', password: 'celinapass123' }
export const NATAN: E2eUser = { email: 'natan@tayet.local', password: 'natanpass123' }
export const CARDRAFAN: E2eUser = { email: 'cardrafan@tayet.local', password: 'cardrafanpass123' }
