import { describe, expect, it } from 'vitest'
import { mentionGroupOf } from '../src/internal/product-events'

const valid = { name: '😀'.repeat(40), handle: 'backend', description: '😀'.repeat(120), members: ['@bob:tayet.local'], active: false }

describe('mentionGroupOf', () => {
  it('reads the exact content and allows a null description', () => {
    expect(mentionGroupOf(valid)).toEqual(valid)
    expect(mentionGroupOf({ ...valid, description: null })).toEqual({ ...valid, description: null })
  })

  it('requires all five own keys and no extra keys', () => {
    for (const key of Object.keys(valid)) {
      expect(mentionGroupOf(Object.fromEntries(Object.entries(valid).filter(([k]) => k !== key)))).toBeNull()
    }
    expect(mentionGroupOf({ ...valid, extra: 1 })).toBeNull()
    expect(mentionGroupOf({ ...valid, [Symbol('extra')]: 1 })).toBeNull()
    expect(mentionGroupOf(Object.defineProperty({ ...valid }, 'extra', { value: 1 }))).toBeNull()
    expect(mentionGroupOf(Object.assign(new Date(), valid))).toBeNull()
  })

  it.each([
    null, [], 'group',
    { ...valid, name: 42 },
    { ...valid, name: ' Backend ' },
    { ...valid, name: '' },
    { ...valid, name: '😀'.repeat(41) },
    { ...valid, handle: 'Backend' },
    { ...valid, handle: 'a' },
    { ...valid, handle: 'a'.repeat(31) },
    { ...valid, description: ' desc ' },
    { ...valid, description: '' },
    { ...valid, description: '😀'.repeat(121) },
    { ...valid, description: false },
    { ...valid, members: '@bob:tayet.local' },
    { ...valid, members: [] },
    { ...valid, members: [3] },
    { ...valid, active: 'false' },
  ].map((content) => [content]))('refuses %j', (content) => {
    expect(mentionGroupOf(content)).toBeNull()
  })
})
