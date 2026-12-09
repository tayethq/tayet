// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { applyTitle, titleFor } from '../../src/ui/document-title'
import type { Channel, ChannelId } from '../../src/acl'

// ADR-073 dec. 7: the tab title counts what notifies.

const ch = (kind: Channel['kind'], count: number, mentions: number, archived?: boolean, muted?: true): Channel => ({
  id: `!${kind}${count}${mentions}:tayet.local` as unknown as ChannelId,
  name: kind === 'dm' ? 'alice' : '#all',
  kind,
  memberCount: 2,
  unread: { count, mentions },
  ...(archived ? { archived } : {}),
  ...(muted ? { muted } : {}),
})

describe('titleFor (ADR-073 dec. 7)', () => {
  it('nothing that notifies → plain app name', () => {
    expect(titleFor([])).toBe('Tayet')
    expect(titleFor([ch('public', 5, 0), ch('private', 3, 0)])).toBe('Tayet')
  })

  it('a DM counts every unread; a channel counts only its mentions', () => {
    expect(titleFor([ch('dm', 2, 0), ch('public', 7, 1), ch('private', 4, 2)])).toBe('(5) Tayet')
  })

  it('archived channels never count', () => {
    expect(titleFor([ch('dm', 2, 0, true), ch('public', 3, 3, true), ch('dm', 1, 0)])).toBe('(1) Tayet')
  })

  it('the organization name takes the product name\'s place, keeping the count (N1; K2 without one)', () => {
    expect(titleFor([ch('dm', 3, 0)], 'Estúdio Vega')).toBe('(3) Estúdio Vega')
    expect(titleFor([], 'Estúdio Vega')).toBe('Estúdio Vega')
    expect(titleFor([ch('dm', 3, 0)], null)).toBe('(3) Tayet')
    applyTitle([ch('dm', 1, 0)], 'Estúdio Vega')
    expect(document.title).toBe('(1) Estúdio Vega')
  })

  it('applyTitle writes document.title', () => {
    applyTitle([ch('dm', 3, 0)])
    expect(document.title).toBe('(3) Tayet')
    applyTitle([])
    expect(document.title).toBe('Tayet')
  })
})

describe('titleFor: a muted conversation', () => {
  it('a muted direct conversation and a muted group count their mentions, not every unread', () => {
    expect(titleFor([ch('dm', 4, 0, false, true), ch('group', 5, 1, false, true)])).toBe('(1) Tayet')
  })

  it('a muted channel counts its mentions as any channel; unmuted conversations as before', () => {
    expect(titleFor([ch('public', 6, 2, false, true), ch('dm', 3, 0), ch('group', 2, 0)])).toBe('(7) Tayet')
  })
})
