import { describe, it, expect } from 'vitest'
import { normalizeName } from '../src/internal'

// The collision rule's vector table. The org service runs the same table against its copy
// (org/test/unit/names.test.ts): a change here without the same change there is a drift.
const VECTORS: Array<[string, string, string]> = [
  ['accent', 'Relatórios', 'relatorios'],
  ['upper case', 'VENDAS Sul', 'vendas sul'],
  ['hyphen', 'time-de-vendas', 'time de vendas'],
  ['repeated white space', 'time   de\t\nvendas', 'time de vendas'],
  ['ends', '  vendas  ', 'vendas'],
  ['NFC', 'José', 'jose'],
  ['NFD', 'José', 'jose'],
  ['hyphen next to spaces', 'a - b', 'a b'],
  ['only marks', '́̀', ''],
  ['only hyphens and spaces', ' - -- ', ''],
]

describe('normalizeName', () => {
  it.each(VECTORS)('%s', (_label, input, expected) => {
    expect(normalizeName(input)).toBe(expected)
  })

  it('makes the variants of one name collide and keeps different names apart', () => {
    expect(normalizeName('Time-De  Vendas')).toBe(normalizeName('time de vendas'))
    expect(normalizeName('José')).toBe(normalizeName('José'))
    expect(normalizeName('Ana Souza')).not.toBe(normalizeName('Ana Souzas'))
  })
})
