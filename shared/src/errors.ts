import type { ConceptKind } from './acl-types'
import type { UnsupportedShape } from './domain'

// D3 in `strict` mode (dev/test/CI): a concept with no translation throws — a red test
// before shipping, not a silent leak. In `lenient` mode (prod) the ACL degrades by nature
// instead of throwing. The error carries only the shape descriptor (never a payload/PII/
// protocol id) so it stays safe even if it surfaces in logs.
export class UntranslatableConceptError extends Error {
  readonly conceptKind: ConceptKind
  readonly shape: UnsupportedShape

  constructor(args: { conceptKind: ConceptKind; shape: UnsupportedShape }) {
    super(`Untranslatable concept: ${args.conceptKind} (${args.shape.eventType})`)
    this.name = 'UntranslatableConceptError'
    this.conceptKind = args.conceptKind
    this.shape = args.shape
  }
}

// The ACL's product-vocabulary error for "this session is no longer valid" (an expired/revoked
// access token surfaced by the SDK as M_UNKNOWN_TOKEN). Mirrors UntranslatableConceptError's rule:
// carries NO protocol id / errcode / payload — only a neutral product name — so it stays P1-safe
// even if it surfaces in logs, AND so it can cross the barrel (ui/ classifies on the TYPE, never on
// the SDK errcode — L19/ADR-007). The SDK errcode is detected and discarded in acl/internal/** (the
// only place allowed to see it). Consumer: Boot.connectWith → 'revoked' (§8.L29 / ADR-031 D8b).
export class SessionExpiredError extends Error {
  constructor() {
    super('Session expired')
    this.name = 'SessionExpiredError'
  }
}

// The ACL's product-vocabulary error for "the network didn't get us to the server" (the SDK's
// ConnectionError: fetch rejected — server down, DNS/CORS, timeout, client offline). Mirrors the
// siblings: NO protocol id / URL / cause / payload — only a neutral product name — so it stays
// P1-safe in logs AND can cross the barrel (ui/ classifies on the TYPE via instanceof — L19/
// ADR-007). Semântica ASSIMÉTRICA e deliberada: este tipo é SINAL POSITIVO de rede; a AUSÊNCIA
// dele NÃO implica "rede ok" — só implica "sem evidência de rede", que é falha local até prova
// em contrário. Consumidor: Boot.connectWith → 'error' (copy de conexão); todo o resto → 'failed'.
export class ConnectionError extends Error {
  constructor() {
    super('Connection failed')
    this.name = 'ConnectionError'
  }
}

// The ACL's product-vocabulary error for "you're doing that too fast" (the server's rate limit,
// surfaced by the SDK as M_LIMIT_EXCEEDED — e.g. rc_invites.per_user). Mirrors SessionExpiredError:
// carries NO protocol id / errcode / retry_after / payload — only a neutral product name — so it
// stays P1-safe even in logs AND can cross the barrel (ui/ classifies on the TYPE via instanceof,
// never on the SDK errcode — L19/ADR-007). The errcode is detected and discarded in acl/internal/**
// (MatrixGateway.addMember). Consumer: ChannelManagementPanel.addCandidate → dedicated copy.
export class RateLimitedError extends Error {
  constructor() {
    super('Rate limited')
    this.name = 'RateLimitedError'
  }
}

// ADR-083: the invite found the person complete, with nothing left to do. Carries no id or email.
// Consumer: the invite form (P3-2) classifies on the TYPE.
export class PersonExistsError extends Error {
  constructor() {
    super('Person already exists')
    this.name = 'PersonExistsError'
  }
}

// ADR-083: the provisioning service did not answer in time, or stopped halfway. Repeating the invite
// completes what is missing, so this is a retryable outcome, not a rejection.
export class PeopleUnavailableError extends Error {
  constructor() {
    super('People service unavailable')
    this.name = 'PeopleUnavailableError'
  }
}

// A name is already in use: an agent name, channel name (including conversion), nickname, or invitation name.
// Carries no name or identifier.
export class NameInUseError extends Error {
  constructor() {
    super('Name in use')
    this.name = 'NameInUseError'
  }
}

// The organization is rate-limiting nickname changes for this account.
export class NicknameTooSoonError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Nickname changed too recently')
    this.name = 'NicknameTooSoonError'
  }
}

// PLANO-CAPACIDADE §8.5 (BG2, BG7): a channel is created with at most CHANNEL_CREATE_MAX_MEMBERS people; the
// rest are added afterwards. Refused before anything is written. Carries no id.
export class TooManyMembersError extends Error {
  constructor() {
    super('Too many members')
    this.name = 'TooManyMembersError'
  }
}

// ADR-118 dec. 5: the change would leave the organization without an admin. Carries no id.
export class LastAdminError extends Error {
  constructor() {
    super('Last admin')
    this.name = 'LastAdminError'
  }
}

// ADR-118 dec. 5: the person is not a member of the organization (a guest, a removed or deactivated
// account), so the role cannot be given. Carries no id.
export class NotMemberError extends Error {
  constructor() {
    super('Not a member')
    this.name = 'NotMemberError'
  }
}

// ADR-118 dec. 6: the organization service refused this session an organization verb or read, because it
// is not (or no longer) an admin. The surface closes on it. Carries no id.
export class OrgAccessDeniedError extends Error {
  constructor() {
    super('Organization access denied')
    this.name = 'OrgAccessDeniedError'
  }
}

// ADR-120 (Proposto) dec. 4: the person operates live agents, and the removal did not say what to do with
// them (remove them too or transfer them). Carries no id or count.
export class OperatesAgentsError extends Error {
  constructor() {
    super('Operates agents')
    this.name = 'OperatesAgentsError'
  }
}

// ADR-120 (Proposto) dec. 1: the organization's policy is `admins`, so this session cannot create an agent.
// Unlike OrgAccessDeniedError, it does not close the surface. Carries no id.
export class AgentPolicyError extends Error {
  constructor() {
    super('Agent policy')
    this.name = 'AgentPolicyError'
  }
}

// ADR-120 (Proposto) dec. 10 (PLANO-ADMIN §8.19 X1): the agent's conversations — the read and taking it out of one —
// are only its current operator's, and this session is not (or is no longer) that. Unlike OrgAccessDeniedError, it
// says nothing about the organization role. Carries no id.
export class NotOperatorError extends Error {
  constructor() {
    super('Not the operator')
    this.name = 'NotOperatorError'
  }
}

// ADR-120 (Proposto) dec. 10 (PLANO-ADMIN §8.19 X1): the agent is still leaving other conversations in the background,
// so it cannot be taken out of one now; repeating later works. Carries no id.
export class AgentBusyError extends Error {
  constructor() {
    super('Agent busy')
    this.name = 'AgentBusyError'
  }
}

// ADR-118 (Proposto) dec. 7 (I3; PLANO-ADMIN §8.27 F2): the organization's name was refused (empty after trimming, or
// past 40 code points). Carries no value.
export class OrgNameError extends Error {
  constructor() {
    super('Organization name refused')
    this.name = 'OrgNameError'
  }
}

export class MentionGroupHandleTakenError extends Error {
  constructor() {
    super('Mention group handle already in use')
    this.name = 'MentionGroupHandleTakenError'
  }
}

export class MentionGroupDraftError extends Error {
  constructor(readonly field: 'name' | 'handle' | 'description' | 'members') {
    super('Mention group draft refused')
    this.name = 'MentionGroupDraftError'
  }
}

// ADR-118 (Proposto) dec. 7 (I1, I2; PLANO-ADMIN §8.27 F2): the logo is not PNG, JPEG or WebP (decided locally by the
// file's type; the service checks the bytes). Carries no value.
export class LogoFormatError extends Error {
  constructor() {
    super('Logo format refused')
    this.name = 'LogoFormatError'
  }
}

// ADR-118 (Proposto) dec. 7 (I1; PLANO-ADMIN §8.27 F2): the logo is past 1 MB. Carries no value.
export class LogoTooLargeError extends Error {
  constructor() {
    super('Logo too large')
    this.name = 'LogoTooLargeError'
  }
}
