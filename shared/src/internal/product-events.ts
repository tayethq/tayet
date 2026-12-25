// ADR-091: the protocol names of the product's own message types — the approval card, the
// answer to it and the pinned panel. The ONE place they are spelled (PLANO-AGENTES §0.3.16, A3-1): the
// translator, the client's ACL and the sidecar read them from here. None of them crosses the barrel,
// reaches `src/ui`, a log line or a UI test.

// The structured card: a plain fallback body and a block carrying the full list of blocks.
export const CARD_MSGTYPE = 'io.tayet.card'
export const CARD_BLOCK = 'io.tayet.card'

// The card: a message of its own type, with the usual body/formatted body, and this block in the
// content carrying `options` (and, on the author's closing edit, `closed: true`).
export const APPROVAL_MSGTYPE = 'io.tayet.approval'
export const APPROVAL_BLOCK = 'io.tayet.approval'

// The answer: a message of its own type, a plain fallback body, this block carrying `{ option }`, and a
// relation of the type below to the card. The relation type travels in clear, like a thread's or an
// edit's.
export const APPROVAL_RESPONSE_MSGTYPE = 'io.tayet.approval.response'
export const APPROVAL_RESPONSE_BLOCK = 'io.tayet.approval.response'
export const RESPONSE_REL_TYPE = 'io.tayet.response'

// The panel: a message of its own type, related to the conversation's creation event by a relation of
// its own type, updated by edits — one message per agent and conversation. The body is the content (the
// usual fallback text and formatted body); this block carries the optional title and, on the clearing
// edit, `cleared: true` (PLANO-AGENTES §0.3.18 items 1–2). The timeline drops it (A3-1); the client
// reads it through the anchor's relations (A3-5, panel.ts and the ACL's panel aggregator).
export const PANEL_MSGTYPE = 'io.tayet.panel'
export const PANEL_BLOCK = 'io.tayet.panel'
export const PANEL_REL_TYPE = 'io.tayet.panel'

// ADR-093 (Proposto): the agent's `/` commands manifest — a message of its own type, related to the
// conversation's creation event by a relation of its own type, in the mould of the panel (PLANO-AGENTES
// §0.3.21 items 1–3). One per agent and conversation, updated by edits. The body is the fallback, one line
// per command ("/name — description"); this block carries `{ commands: [{ name, description, hint? }] }`
// and, on the clearing edit, `cleared: true`. Never carries mentions. Out of the timeline, the unread count
// and the notifications, like the panel.
export const COMMANDS_MSGTYPE = 'io.tayet.commands'
export const COMMANDS_BLOCK = 'io.tayet.commands'
export const COMMANDS_REL_TYPE = 'io.tayet.commands'

// ADR-093 (Proposto): the command marker of a person's message — an encrypted key of the content naming the
// command (without the slash) and the agent it is for, `{ name, to }` (PLANO-AGENTES §0.3.21 item 7). The
// agent is also in the message's mentions; the text starts with "/name".
export const COMMAND_MARKER = 'io.tayet.command'

// ADR-094 (Proposto) dec. 2: the conversation marker — a state event, empty state key, whose content
// `{ kind: 'group' }` makes the room a group conversation (and `{ kind: 'channel' }` after the conversion,
// dec. 9). Read tolerantly: only the exact value 'group' classifies; absent, malformed or any other value is
// a channel. The type never crosses the barrel (the Channel carries only `kind`).
export const CONVERSATION_EVENT = 'io.tayet.conversation'

// ADR-120 (Proposto) dec. 2: the organization's agent-creation policy — a state event in the organization
// channel, empty state key, content `{ agents: 'members' | 'admins' }`, written only by `system`. The `org`
// service keeps its own constant (org/src/policy.ts). `agentPolicyOf` is the same reading rule for the
// content as the service's: no event (`undefined`), `members`; content with any key besides `agents`, empty,
// or with an unknown value, `admins` (fail closed).
// The client accepts the event only from `system` (ADR-120 dec. 2, addendum of 08/Dez/2026), while the service reads
// the content by state key without seeing the sender.
export const AGENT_POLICY_EVENT = 'io.tayet.policy'

export function agentPolicyOf(content: Record<string, unknown> | undefined): 'members' | 'admins' {
  if (content === undefined) return 'members'
  return Object.keys(content).join(',') === 'agents' && content.agents === 'members' ? 'members' : 'admins'
}

// ADR-118 (Proposto) dec. 7 (E1, I6): the organization's name and logo — a state event in the organization
// channel, empty state key, content `{ name, logo }` (`logo` = sha256 hex of the file, or null), written only by
// `system`. The `org` service keeps its own constant (org/src/profile.ts). `orgProfileOf` is the same reading rule
// for the content as the service's `profileOf`, and the client applies it both to the state and to the public read's body:
// exactly the keys `name` and `logo`; the name already trimmed, 1 to 40 code points; the logo 64 lowercase hex or
// null. Anything else (and no event) reads as no profile, never half of one.
// The client accepts the event only from `system` (ADR-118 dec. 7, addendum of 08/Dez/2026), while the service reads
// the content by state key without seeing the sender.
export const ORG_PROFILE_EVENT = 'io.tayet.organization'

// A mention group in the organization channel uses an opaque id as the state key and content
// { name, handle, description, members, active }. Only system writes it through the org service,
// which keeps its own constant. The client accepts it only from system.
export const MENTION_GROUP_EVENT = 'io.tayet.group'
export const MENTION_GROUPS_MARKER = 'io.tayet.mention_groups'
export const MENTIONS_MARKER = 'io.tayet.mentions'
export const MENTIONS_MAX = 64
export const MENTION_GROUPS_MAX = 20
export const MENTION_GROUP_HANDLE = /^[a-z0-9-]{2,30}$/
export const MENTION_GROUP_NAME_MAX = 40
export const MENTION_GROUP_DESCRIPTION_MAX = 120

export function mentionGroupOf(content: unknown): {
  name: string
  handle: string
  description: string | null
  members: string[]
  active: boolean
} | null {
  if (content === null || typeof content !== 'object') return null
  const proto: unknown = Object.getPrototypeOf(content)
  if (proto !== Object.prototype && proto !== null) return null
  const keys = ['active', 'description', 'handle', 'members', 'name']
  if (Reflect.ownKeys(content).length !== keys.length || !keys.every((key) => Object.hasOwn(content, key))) return null
  const { name, handle, description, members, active } = content as Record<string, unknown>
  if (typeof name !== 'string' || !name || name !== name.trim() || [...name].length > MENTION_GROUP_NAME_MAX) return null
  if (typeof handle !== 'string' || !MENTION_GROUP_HANDLE.test(handle)) return null
  if (description !== null && (
    typeof description !== 'string' || !description || description !== description.trim() || [...description].length > MENTION_GROUP_DESCRIPTION_MAX
  )) return null
  if (!Array.isArray(members) || members.length === 0) return null
  const groupMembers = Array.from(members as unknown[])
  if (!groupMembers.every((member) => typeof member === 'string')) return null
  if (typeof active !== 'boolean') return null
  return { name, handle, description, members: groupMembers, active }
}

const ORG_PROFILE_HASH = /^[0-9a-f]{64}$/

// ADR-118 (Proposto) dec. 7 (I1; PLANO-ADMIN §8.27 F2): the logo's limit and formats, checked by the client before the
// upload. The same limit as the service's MAX_LOGO_BYTES (org/src/profile.ts), which stays the authority (413, 400).
export const ORG_LOGO_MAX_BYTES = 1024 * 1024
export const ORG_LOGO_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp']

export function orgProfileOf(content: unknown): { name: string | null; logo: string | null } {
  const empty = { name: null, logo: null }
  if (content === null || typeof content !== 'object' || Array.isArray(content)) return empty
  const c = content as Record<string, unknown>
  if (Object.keys(c).sort().join(',') !== 'logo,name') return empty
  if (typeof c.name !== 'string' || c.name !== c.name.trim()) return empty
  const length = [...c.name].length
  if (length < 1 || length > 40) return empty
  if (c.logo !== null && (typeof c.logo !== 'string' || !ORG_PROFILE_HASH.test(c.logo))) return empty
  return { name: c.name, logo: c.logo }
}

// ADR-075 addendum: carried (`true`) by the redaction of one's own edit, never by that of the message itself.
export const EDIT_REDACTION_FIELD = 'io.tayet.edit_redaction'

// An agent's form: three messages of their own type, each with a block of the same name, all related to
// the anchor (the approval card that was clicked, or the person's own command message) by the relation
// type below, in clear. The definition (from the agent) names its `trigger` (the answer to the card, or
// the command message); the submission (from the person) names its `form`; the result (from the agent)
// names its `submission`. The submission's plain body is the form's title, never a value.
export const FORM_MSGTYPE = 'io.tayet.form'
export const FORM_BLOCK = 'io.tayet.form'
export const FORM_SUBMISSION_MSGTYPE = 'io.tayet.form.submission'
export const FORM_SUBMISSION_BLOCK = 'io.tayet.form.submission'
export const FORM_RESULT_MSGTYPE = 'io.tayet.form.result'
export const FORM_RESULT_BLOCK = 'io.tayet.form.result'
export const FORM_REL_TYPE = 'io.tayet.form'
