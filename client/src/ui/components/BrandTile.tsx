import { useState } from 'react'
import type { OrgProfile } from '@tayet/client'
import { APP_NAME, getLocale } from '../i18n'

// workspace.md §38 items 2–3 (ADR-118 Proposto dec. 7): the organization's tile. With a logo, the image on a neutral
// tile, cropped to its central square by CSS alone; without one, the one-letter monogram, the initial of the
// organization's name in the current language; without a profile (K2), the product's "T". A logo that does not load
// falls back to the monogram. Decorative: the name next to it is the text (F1, PLANO-ADMIN §8.27: the sidebar, the top
// of the Admin's navigation and the preview of Informações básicas; `large` is the 64px tile of that page's form).
export function BrandTile({ profile, large = false }: { profile: OrgProfile | undefined; large?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null)
  const name = profile?.name ?? null
  const logo = profile?.logoUrl ?? null
  const size = large ? ' brand-tile--large' : ''
  if (name !== null && logo !== null && failed !== logo) {
    return (
      <span className={`sidebar__brand-tile sidebar__brand-tile--logo${size}`} aria-hidden="true">
        <img className="sidebar__brand-logo" src={logo} alt="" onError={() => setFailed(logo)} />
      </span>
    )
  }
  const letter = name !== null ? ([...name][0] ?? '').toLocaleUpperCase(getLocale()) : APP_NAME[0]
  return (
    <span className={`sidebar__brand-tile${size}`} aria-hidden="true">
      {letter}
    </span>
  )
}
