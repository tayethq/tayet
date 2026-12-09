import type { Channel } from '@tayet/client'
import { APP_NAME } from './i18n'

// ADR-073 dec. 7: the tab title counts what notifies — unread DMs (every message notifies) and
// mentions in channels (only a mention notifies). Archived channels never count. A group conversation
// counts every unread, like a DM (ADR-094 dec. 10). ADR-118 (Proposto) dec. 7 (N1): the organization's name in
// place of the product's, when there is one (K2: without it, the product's).
export function titleFor(channels: Channel[], orgName: string | null = null): string {
  const name = orgName ?? APP_NAME
  let n = 0
  for (const c of channels) {
    if (c.archived) continue
    // A muted conversation counts only its mentions, like a channel.
    n += (c.kind === 'dm' || c.kind === 'group') && !c.muted ? c.unread.count : c.unread.mentions
  }
  return n > 0 ? `(${n}) ${name}` : name
}

export function applyTitle(channels: Channel[], orgName: string | null = null): void {
  document.title = titleFor(channels, orgName)
}
