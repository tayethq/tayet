// The organization's agent-creation policy (ADR-120 dec. 2, Proposto): state `io.tayet.policy` in #all,
// empty state key, content `{ agents: 'members' | 'admins' }`, written only by `system` (PL 100). The
// type name lives here; `shared` receives it when the client starts reading it.
// Reading: no event → `members`; malformed content or an unknown value → `admins` (fail closed).

import type { AsSystem } from './people.ts'
import type { OrgHomeserver } from './synapse.ts'

export const POLICY_EVENT = 'io.tayet.policy'
export const POLICY_STATE_KEY = ''

export type AgentPolicy = 'members' | 'admins'

export const isAgentPolicy = (v: unknown): v is AgentPolicy => v === 'members' || v === 'admins'

// `null` is the absent event (getState answers 404).
export function policyOf(content: Record<string, unknown> | null): AgentPolicy {
  if (content === null) return 'members'
  return Object.keys(content).join(',') === 'agents' && content.agents === 'members' ? 'members' : 'admins'
}

// Throws when MAS or Synapse fails: the caller decides nothing without the policy.
export function readPolicy(deps: { synapse: OrgHomeserver; asSystem: AsSystem }): Promise<AgentPolicy> {
  return deps.asSystem(async (token, roomId) =>
    policyOf(await deps.synapse.getState(token, roomId, POLICY_EVENT, POLICY_STATE_KEY)),
  )
}

export function writePolicy(deps: { synapse: OrgHomeserver; asSystem: AsSystem }, agents: AgentPolicy): Promise<void> {
  return deps.asSystem((token, roomId) => deps.synapse.putState(token, roomId, POLICY_EVENT, POLICY_STATE_KEY, { agents }))
}
