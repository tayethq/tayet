// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'
import { useChat } from '../../src/ui/useChat'
import type { Acl, DomainEvent, Person, UserId } from '../../src/acl'
import { OrgAccessDeniedError } from '../../src/acl'

// ADR-083: a lista de Pessoas no useChat. isOrgAdmin é lido uma vez; people.changed relê listPeople,
// e uma rajada vira uma releitura (PLANO-PESSOAS §8.3: o evento dispara por evento de estado).

const person = (name: string): Person => ({
  user: { id: name as unknown as UserId, displayName: name, kind: 'member' },
  pending: false,
  self: false,
})

// Built once per spec: an unstable fake in the renderHook callback would loop the effects.
function fakeAcl(admin: boolean | Error, listPeople: () => Promise<Person[]>) {
  const handlers = new Set<(e: DomainEvent) => void>()
  const isOrgAdmin = vi.fn(async () => {
    if (admin instanceof Error) throw admin
    return admin
  })
  const acl = {
    isOrgAdmin,
    listPeople,
    getAgentPolicy: () => 'members' as const,
    listMentionGroups: () => [],
    getOrgProfile: () => ({ name: null, logoUrl: null }),
    saveOrgProfile: async () => {},
    getChannels: async () => [],
    getArchivedChannels: async () => [],
    getDevices: async () => [],
    currentUser: async () => ({ id: 'me', displayName: 'Me', kind: 'member' }),
    getConnectionState: () => 'connecting' as const,
    getSections: () => ({ sections: [], placement: {}, collapsed: [] }),
    getChannelAbilities: () => ({ rename: false, editTopic: false, addPeople: false, removePeople: false, setRoles: false, setPosting: false, archive: false }),
    subscribe: (handler: (e: DomainEvent) => void) => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    subscribeChannel: () => () => {},
  } as unknown as Acl
  return { acl, isOrgAdmin, emit: (e: DomainEvent) => handlers.forEach((h) => h(e)) }
}

afterEach(cleanup)

describe('useChat — pessoas (ADR-083)', () => {
  it('admin: lê a lista, e 100 people.changed em sequência disparam uma releitura', async () => {
    let list = [person('Ana')]
    const listPeople = vi.fn(async () => list)
    const { acl, isOrgAdmin, emit } = fakeAcl(true, listPeople)
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.people).toHaveLength(1))
    expect(result.current.orgAdmin).toBe(true)
    expect(listPeople).toHaveBeenCalledTimes(1)

    list = [person('Ana'), person('Bia')]
    await act(async () => {
      for (let i = 0; i < 100; i++) emit({ t: 'people.changed' })
    })
    await waitFor(() => expect(result.current.people).toHaveLength(2))
    expect(listPeople).toHaveBeenCalledTimes(2)
    expect(isOrgAdmin).toHaveBeenCalledTimes(1)
  })

  it('quem não é admin não lê a lista nem a relê no people.changed', async () => {
    const listPeople = vi.fn(async () => [person('Ana')])
    const { acl, isOrgAdmin, emit } = fakeAcl(false, listPeople)
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(isOrgAdmin).toHaveBeenCalled())
    await act(async () => emit({ t: 'people.changed' }))
    expect(result.current.orgAdmin).toBe(false)
    expect(listPeople).not.toHaveBeenCalled()
  })

  it('falha do serviço deixa a seção ausente', async () => {
    const listPeople = vi.fn(async () => [])
    const { acl, isOrgAdmin } = fakeAcl(new Error('down'), listPeople)
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(isOrgAdmin).toHaveBeenCalled())
    await act(async () => {})
    expect(result.current.orgAdmin).toBe(false)
  })
})

// ADR-118 dec. 6 (R6, C2, C6; fatia 1c): o orgAdmin cai sem recarregar num 403 de leitura ou de verbo de
// organização, e depois de rebaixar a si mesmo; a ACL já derrubou o memo, o estado segue.
describe('useChat — a política de agentes (ADR-120 dec. 2, PLANO-ADMIN §8.16)', () => {
  it('admin: lê a política do estado e segue o agentPolicy.changed; createAgent leva o operador', async () => {
    const { acl, emit } = fakeAcl(true, async () => [person('Ana')])
    const createAgent = vi.fn(async () => ({ userId: '@a:t' }))
    Object.assign(acl, { getAgentPolicy: () => 'admins', createAgent })
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    expect(result.current.agentPolicy).toBe('admins')
    await act(async () => emit({ t: 'agentPolicy.changed', policy: 'members' }))
    expect(result.current.agentPolicy).toBe('members')
    await act(async () => {
      await result.current.createAgent('R', 'areia', '@b:t' as never)
    })
    expect(createAgent).toHaveBeenCalledWith('R', 'areia', '@b:t')
  })

  // S2 (PLANO-ADMIN §8.17): every session reads the policy and follows it, not only the admin's.
  it('quem não é admin: lê a política na montagem, antes de saber o papel, e segue o agentPolicy.changed', async () => {
    const listPeople = vi.fn(async () => [person('Ana')])
    const { acl, isOrgAdmin, emit } = fakeAcl(false, listPeople)
    const getAgentPolicy = vi.fn(() => 'members' as const)
    Object.assign(acl, { getAgentPolicy })
    const { result } = renderHook(() => useChat(acl))
    expect(result.current.agentPolicy).toBe('members')
    expect(getAgentPolicy).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(isOrgAdmin).toHaveBeenCalled())
    expect(result.current.orgAdmin).toBe(false)
    await act(async () => emit({ t: 'agentPolicy.changed', policy: 'admins' }))
    expect(result.current.agentPolicy).toBe('admins')
    await act(async () => emit({ t: 'agentPolicy.changed', policy: 'members' }))
    expect(result.current.agentPolicy).toBe('members')
    expect(listPeople).not.toHaveBeenCalled()
  })

  // ADR-118 (Proposto) dec. 7 (E4, N1; PLANO-ADMIN 4a-2a): the organization's profile on mount, then
  // orgProfile.changed; the tab title takes the name, and goes back to the product's without one (K2).
  it('lê o perfil da organização na montagem, segue o orgProfile.changed, e o título da aba leva o nome', async () => {
    const { acl, isOrgAdmin, emit } = fakeAcl(false, async () => [])
    Object.assign(acl, { getOrgProfile: () => ({ name: 'Estúdio Vega', logoUrl: null }) })
    const { result } = renderHook(() => useChat(acl))
    expect(result.current.orgProfile).toEqual({ name: 'Estúdio Vega', logoUrl: null })
    await waitFor(() => expect(document.title).toBe('Estúdio Vega'))
    await waitFor(() => expect(isOrgAdmin).toHaveBeenCalled())
    const next = { name: 'Vega', logoUrl: 'blob:logo-1' }
    await act(async () => emit({ t: 'orgProfile.changed', profile: next }))
    expect(result.current.orgProfile).toEqual(next)
    expect(document.title).toBe('Vega')
    await act(async () => emit({ t: 'orgProfile.changed', profile: { name: null, logoUrl: null } }))
    expect(document.title).toBe('Tayet')
  })

  it('a leitura do papel que falha não impede a política', async () => {
    const { acl, isOrgAdmin, emit } = fakeAcl(new Error('down'), async () => [])
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(isOrgAdmin).toHaveBeenCalled())
    await act(async () => emit({ t: 'agentPolicy.changed', policy: 'admins' }))
    expect(result.current.agentPolicy).toBe('admins')
  })
})

describe('useChat — R6', () => {
  function roleAcl(over: Partial<Acl>) {
    let admin = true
    const { acl } = fakeAcl(true, async () => [person('Ana')])
    const full = Object.assign(acl, {
      isOrgAdmin: vi.fn(async () => admin),
      ...over,
    }) as Acl
    return { acl: full, drop: () => (admin = false) }
  }
  const denied = (drop: () => void) => () => {
    drop()
    return Promise.reject(new OrgAccessDeniedError())
  }

  it('403 na leitura do papel: orgAdmin cai e o erro chega a quem chamou', async () => {
    const box: { drop?: () => void } = {}
    const { acl, drop } = roleAcl({ getOrgAccess: () => denied(box.drop!)() })
    box.drop = drop
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    await act(async () => {
      await expect(result.current.getOrgAccess()).rejects.toBeInstanceOf(OrgAccessDeniedError)
    })
    expect(result.current.orgAdmin).toBe(false)
  })

  it.each(['setOrgAdmin', 'invitePerson', 'removePerson', 'createAgent', 'removeAgent', 'setAgentPolicy'] as const)(
    '403 no verbo %s: orgAdmin cai',
    async (verb) => {
      const box: { drop?: () => void } = {}
      const { acl, drop } = roleAcl({ [verb]: () => denied(box.drop!)() } as Partial<Acl>)
      box.drop = drop
      const { result } = renderHook(() => useChat(acl))
      await waitFor(() => expect(result.current.orgAdmin).toBe(true))
      const call = (result.current[verb] as (...a: unknown[]) => Promise<unknown>)('@x:t', true)
      await act(async () => {
        await expect(call).rejects.toBeInstanceOf(OrgAccessDeniedError)
      })
      expect(result.current.orgAdmin).toBe(false)
    },
  )

  it('outros erros não derrubam', async () => {
    const { acl } = roleAcl({ getOrgAccess: () => Promise.reject(new Error('down')) })
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    await act(async () => {
      await expect(result.current.getOrgAccess()).rejects.toThrow('down')
    })
    expect(result.current.orgAdmin).toBe(true)
  })

  it('C6: rebaixar a si mesmo derruba no 200 (a ACL respondeu isOrgAdmin false)', async () => {
    const box: { drop?: () => void } = {}
    const { acl, drop } = roleAcl({
      setOrgAdmin: async () => {
        box.drop!()
      },
    })
    box.drop = drop
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    await act(async () => {
      await result.current.setOrgAdmin('@me:t' as unknown as UserId, false)
    })
    expect(result.current.orgAdmin).toBe(false)
  })

  it('promover ou rebaixar outra pessoa não mexe no orgAdmin', async () => {
    const { acl } = roleAcl({ setOrgAdmin: async () => {} })
    const { result } = renderHook(() => useChat(acl))
    await waitFor(() => expect(result.current.orgAdmin).toBe(true))
    await act(async () => {
      await result.current.setOrgAdmin('@ana:t' as unknown as UserId, false)
    })
    expect(result.current.orgAdmin).toBe(true)
  })
})
