import { vi } from 'vitest'
import { keyedMutex } from '../../src/agents.ts'
import { normalizeName, type NameClaims, type UniqueKind } from '../../src/names.ts'

export function fakeNameClaims() {
  const entries = new Map<string, { kind: UniqueKind; holder: string } | Set<string>>()
  const names = {
    entries,
    withPerson: keyedMutex(),
    claimUnique: vi.fn<NameClaims['claimUnique']>((kind, name, holder) => {
      const key = normalizeName(name)
      const held = entries.get(key)
      if (held !== undefined) return Promise.resolve(!(held instanceof Set) && held.holder === holder ? 'held' : 'in_use')
      entries.set(key, { kind, holder })
      return Promise.resolve('claimed')
    }),
    releaseOthers: vi.fn<NameClaims['releaseOthers']>((holder, keepName) => {
      for (const [key, entry] of entries) {
        if (key !== normalizeName(keepName) && !(entry instanceof Set) && entry.holder === holder) entries.delete(key)
      }
      return Promise.resolve()
    }),
    releaseName: vi.fn<NameClaims['releaseName']>((name, holder) => {
      const key = normalizeName(name)
      const held = entries.get(key)
      if (held !== undefined && !(held instanceof Set) && held.holder === holder) entries.delete(key)
      return Promise.resolve()
    }),
    joinPeople: vi.fn<NameClaims['joinPeople']>((name, holder) => {
      const key = normalizeName(name)
      const held = entries.get(key)
      if (held !== undefined && !(held instanceof Set)) return Promise.resolve('in_use')
      if (held?.has(holder)) return Promise.resolve('held')
      entries.set(key, new Set([...(held ?? []), holder]))
      return Promise.resolve('joined')
    }),
    leavePeople: vi.fn<NameClaims['leavePeople']>((holder, keepNames) => {
      const keep = keepNames.map(normalizeName)
      for (const [key, entry] of entries) {
        if (!(entry instanceof Set) || keep.includes(key)) continue
        entry.delete(holder)
        if (entry.size === 0) entries.delete(key)
      }
      return Promise.resolve()
    }),
  }
  return names
}
