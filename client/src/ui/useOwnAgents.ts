import { useCallback, useMemo, useRef, useState } from 'react'
import type { Acl, AgentConversation, AgentPatch, ChannelId, OwnAgent, User, UserId } from '@tayet/client'
import { coalesce } from './coalesce'

// ADR-120 (Proposto) dec. 7 and 11: "Seus agentes" (account-access.md §18.3 to §18.5; PLANO-ADMIN §8.13 L1, L2,
// P8, P9). Name and colour come from the organization channel (listOwnAgents); the number of conversations and
// "precisa de credencial nova" come from the organization service (getOwnAgents), read when "Sua conta" opens and
// on each people.changed while it is open. A read that fails leaves the agents with neither.
export interface OwnAgentLine {
  user: User
  conversations?: number
  needsCredential: boolean
}

export interface OwnAgentsRow {
  agents: OwnAgentLine[]
  // Reads now and on each people.changed until the returned function runs.
  watch: () => () => void
  // Reads again (after a new credential was shown).
  reload: () => void
  onReissue: (user: UserId) => Promise<{ token: string }>
  // The operator's edit (PLANO-ADMIN §8.19 X1, X5 to X7): rename and recolour, the agent's conversations and taking it out
  // of one, and the removal — the verbs the Admin uses, now from "Seus agentes".
  onUpdate: (user: UserId, patch: AgentPatch) => Promise<void>
  onRemove: (user: UserId) => Promise<void>
  onLoadConversations: (agent: UserId) => Promise<AgentConversation[]>
  onTakeOut: (agent: UserId, conversation: ChannelId) => Promise<void>
}

export function linesOf(names: User[], read: OwnAgent[] | undefined): OwnAgentLine[] {
  const byId = new Map((read ?? []).map((a) => [a.agent, a]))
  return names.map((user) => {
    const known = byId.get(user.id)
    return known
      ? { user, conversations: known.conversations, needsCredential: known.needsCredential }
      : { user, needsCredential: false }
  })
}

export function useOwnAgents(acl: Acl): OwnAgentsRow {
  const [names, setNames] = useState<User[]>([])
  const [read, setRead] = useState<OwnAgent[] | undefined>(undefined)
  // A later read wins over an earlier one still in flight.
  const seq = useRef(0)
  const reload = useCallback(() => {
    const mine = ++seq.current
    setNames(acl.listOwnAgents())
    acl.getOwnAgents().then(
      (list) => {
        if (mine === seq.current) setRead(list)
      },
      () => {
        if (mine === seq.current) setRead(undefined)
      },
    )
  }, [acl])
  const watch = useCallback(() => {
    const read = coalesce(reload)
    reload()
    const unsub = acl.subscribe((e) => {
      if (e.t === 'people.changed') read()
    })
    return () => {
      seq.current++
      unsub()
    }
  }, [acl, reload])
  const onReissue = useCallback((user: UserId) => acl.reissueAgent(user), [acl])
  const onUpdate = useCallback((user: UserId, patch: AgentPatch) => acl.updateAgent(user, patch), [acl])
  const onRemove = useCallback((user: UserId) => acl.removeAgent(user), [acl])
  const onLoadConversations = useCallback((agent: UserId) => acl.getAgentConversations(agent), [acl])
  const onTakeOut = useCallback(
    (agent: UserId, conversation: ChannelId) => acl.removeAgentFromConversation(agent, conversation),
    [acl],
  )
  const agents = useMemo(() => linesOf(names, read), [names, read])
  return useMemo(
    () => ({ agents, watch, reload, onReissue, onUpdate, onRemove, onLoadConversations, onTakeOut }),
    [agents, watch, reload, onReissue, onUpdate, onRemove, onLoadConversations, onTakeOut],
  )
}
