import { describe, it, expect } from 'vitest'
import { AGENT_POLICY_EVENT, agentPolicyOf } from '../src/internal'

// ADR-120 (Proposto) dec. 2 (PLANO-ADMIN 2b-2, N10): the policy's type name and its reading rule, the same as the
// `org` service's (org/src/policy.ts): no event, members; any key besides `agents`, empty, or an unknown value,
// admins (fail closed).

describe('agentPolicyOf', () => {
  it('names the product state type', () => {
    expect(AGENT_POLICY_EVENT).toBe('io.tayet.policy')
  })

  it.each([
    [undefined, 'members'],
    [{ agents: 'members' }, 'members'],
    [{ agents: 'admins' }, 'admins'],
    [{ agents: 'Members' }, 'admins'],
    [{ agents: 'everyone' }, 'admins'],
    [{ agents: null }, 'admins'],
    [{ agents: ['members'] }, 'admins'],
    [{}, 'admins'],
    [{ agents: 'members', extra: true }, 'admins'],
    [{ policy: 'members' }, 'admins'],
  ])('%j → %s', (content, expected) => {
    expect(agentPolicyOf(content as Record<string, unknown> | undefined)).toBe(expected)
  })
})
