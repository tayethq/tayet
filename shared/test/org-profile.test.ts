import { describe, it, expect } from 'vitest'
import { ORG_PROFILE_EVENT, orgProfileOf } from '../src/internal'

// ADR-118 (Proposto) dec. 7 (E1, I6; PLANO-ADMIN 4a-2a): the organization profile's type name and its reading
// rule, the same as the `org` service's `profileOf` (org/src/profile.ts): exactly `name` and `logo`; the name
// trimmed, 1 to 40 code points; the logo 64 lowercase hex or null. Anything else reads as no profile.

const HASH = 'a'.repeat(64)
const EMPTY = { name: null, logo: null }

describe('orgProfileOf', () => {
  it('names the product state type', () => {
    expect(ORG_PROFILE_EVENT).toBe('io.tayet.organization')
  })

  it.each([
    [{ name: 'Estúdio Vega', logo: HASH }, { name: 'Estúdio Vega', logo: HASH }],
    [{ name: 'Estúdio Vega', logo: null }, { name: 'Estúdio Vega', logo: null }],
    [{ name: 'x'.repeat(40), logo: null }, { name: 'x'.repeat(40), logo: null }],
    [{ name: '😀'.repeat(40), logo: null }, { name: '😀'.repeat(40), logo: null }],
  ])('%j → %j', (content, expected) => {
    expect(orgProfileOf(content)).toEqual(expected)
  })

  it.each([
    [undefined],
    [null],
    ['Vega'],
    [[]],
    [{}],
    [{ name: null, logo: null }],
    [{ name: 'Vega' }],
    [{ name: 'Vega', logo: null, extra: 1 }],
    [{ name: '', logo: null }],
    [{ name: ' Vega', logo: null }],
    [{ name: 'x'.repeat(41), logo: null }],
    [{ name: 'Vega', logo: 'A'.repeat(64) }],
    [{ name: 'Vega', logo: 'a'.repeat(63) }],
    [{ name: 'Vega', logo: 'mxc://x/y' }],
    [{ name: 7, logo: null }],
  ])('%j → no profile', (content) => {
    expect(orgProfileOf(content)).toEqual(EMPTY)
  })
})
