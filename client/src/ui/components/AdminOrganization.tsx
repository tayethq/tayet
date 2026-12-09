import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { OrgLogoChange, OrgProfile, OrgProfileDraft } from '@tayet/client'
import { LogoFormatError, LogoTooLargeError, OrgAccessDeniedError, OrgNameError } from '@tayet/client'
import { Button } from '../primitives'
import { BrandTile } from './BrandTile'
import type { Theme } from '../theme'
import { t } from '../i18n'

// "Informações básicas" (organization-admin.md §2.4 and §4; PLANO-ADMIN §8.27). The name and the logo only count on
// save (§2.4 item 6). The file is checked by the ACL on save (F2): a refused file shows its error under the actions and
// is dropped, and while an error shows only "Descartar" counts. A failure of the service keeps the form open with the
// changes (E3). "Salvo." stays until the next change in the form (F6): with no change, the page follows the profile
// (orgProfile.changed); with a change, the draft stays, and saving writes it (the last to save wins).

// What the form starts from: the profile as last known, or what this page just saved until the profile catches up.
type Base = { name: string; logoUrl: string | null }
// The logo in the draft; a chosen file carries its local address (revoked when it leaves).
type Logo = { kind: 'keep' } | { kind: 'remove' } | { kind: 'replace'; file: Blob; url: string }
type Status = 'idle' | 'saving' | 'saved' | 'failed'

// The preview in both appearances (§2.4 item 7), each card carrying its own (the tokens have a scoped light block).
const PREVIEWS = { light: 'admin.previewLight', dark: 'admin.previewDark' } as const satisfies Record<Theme, string>
const MAX_NAME_CODEPOINTS = 40

const baseOf = (p: OrgProfile): Base => ({ name: p.name ?? '', logoUrl: p.logoUrl })

export function AdminOrganization({
  profile,
  onSave,
}: {
  profile: OrgProfile
  onSave: (profile: OrgProfileDraft) => Promise<void>
}) {
  const [base, setBase] = useState<Base>(() => baseOf(profile))
  const [name, setName] = useState(base.name)
  const [logo, setLogo] = useState<Logo>({ kind: 'keep' })
  const [fileError, setFileError] = useState<'format' | 'size' | null>(null)
  const [nameRefused, setNameRefused] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const input = useRef<HTMLInputElement>(null)

  // Every local address this page made, so each one is revoked once nothing shows it, and all of them on unmount.
  const urls = useRef(new Set<string>())
  const shown = [logo.kind === 'replace' ? logo.url : null, base.logoUrl]
  useEffect(() => {
    for (const url of urls.current) {
      if (!shown.includes(url)) {
        URL.revokeObjectURL(url)
        urls.current.delete(url)
      }
    }
  })
  useEffect(() => {
    const own = urls.current
    return () => {
      for (const url of own) URL.revokeObjectURL(url)
      own.clear()
    }
  }, [])

  const dirty = name !== base.name || logo.kind !== 'keep' || fileError !== null || nameRefused
  const trimmedName = name.trim()
  const nameEmpty = trimmedName === ''
  const nameTooLong = [...trimmedName].length > MAX_NAME_CODEPOINTS
  const nameError = (dirty && nameEmpty) || nameTooLong || nameRefused
  const busy = status === 'saving'
  const canSave = dirty && !busy && !nameError && fileError === null

  // F6: with no change, the page follows the profile; a change keeps the draft.
  useEffect(() => {
    if (dirty || busy) return
    setBase(baseOf(profile))
    setName(profile.name ?? '')
    // Only a new profile moves the base, never the form itself.
  }, [profile])

  // Any change in the form takes "Salvo." and the save failure away.
  const changed = (): void => {
    if (status === 'saved' || status === 'failed') setStatus('idle')
  }

  const choose = (file: File | undefined): void => {
    if (file === undefined) return
    const url = URL.createObjectURL(file)
    urls.current.add(url)
    setLogo({ kind: 'replace', file, url })
    setFileError(null)
    changed()
  }

  const discard = (): void => {
    if (busy) return
    setName(base.name)
    setLogo({ kind: 'keep' })
    setFileError(null)
    setNameRefused(false)
    setStatus('idle')
  }

  const save = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!canSave) return
    const change: OrgLogoChange = logo.kind === 'replace' ? { kind: 'replace', file: logo.file } : logo
    setStatus('saving')
    try {
      await onSave({ name, logo: change })
    } catch (err) {
      if (err instanceof OrgAccessDeniedError) return
      if (err instanceof LogoFormatError || err instanceof LogoTooLargeError) {
        setFileError(err instanceof LogoFormatError ? 'format' : 'size')
        if (logo.kind === 'replace') setLogo({ kind: 'keep' })
        setStatus('idle')
      } else if (err instanceof OrgNameError) {
        setNameRefused(true)
        setStatus('idle')
      } else {
        setStatus('failed')
      }
      return
    }
    // Until the profile catches up (orgProfile.changed), the form shows what was saved.
    const saved: Base = {
      name: trimmedName,
      logoUrl: logo.kind === 'replace' ? logo.url : logo.kind === 'remove' ? null : base.logoUrl,
    }
    setBase(saved)
    setName(saved.name)
    setLogo({ kind: 'keep' })
    setStatus('saved')
  }

  const logoUrl = logo.kind === 'replace' ? logo.url : logo.kind === 'remove' ? null : base.logoUrl
  // The draft as the tiles show it: the logo, or the initial of the name being typed. While the name is empty, the
  // form's tile keeps the initial of the name as it was and the preview shows "?" (the artboard's erroNome).
  const draft: OrgProfile = { name: trimmedName, logoUrl }
  const formTile: OrgProfile = { name: draft.name || base.name, logoUrl }
  const previewTile: OrgProfile = { name: draft.name || '?', logoUrl }
  const hasLogo = logoUrl !== null

  return (
    <section className="admin-org" aria-labelledby="admin-org-title">
      <div className="admin-org__head">
        <h2 id="admin-org-title" className="admin-org__title">
          {t('admin.basicInfo')}
        </h2>
        <p className="admin-org__subtitle">{t('admin.basicInfoSubtitle')}</p>
      </div>
      <div className="admin-org__grid">
        <form className="admin-org__form" aria-label={t('admin.basicInfo')} onSubmit={(e) => void save(e)}>
          <div className="admin-org__field">
            <label htmlFor="admin-org-name" className="admin-org__label">
              {t('admin.orgName')}
            </label>
            <input
              id="admin-org-name"
              className="admin-org__input"
              value={name}
              aria-invalid={nameError || undefined}
              aria-describedby="admin-org-name-hint"
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value)
                setNameRefused(false)
                changed()
              }}
            />
            {nameError && (
              <p className="admin-org__error" role="alert">
                {t(nameEmpty ? 'admin.orgNameEmpty' : 'admin.orgNameTooLong')}
              </p>
            )}
            <p id="admin-org-name-hint" className="admin-org__meta">
              {t('admin.orgNameHint')}
            </p>
          </div>

          <div className="admin-org__field">
            <span className="admin-org__label">{t('admin.logo')}</span>
            <div className="admin-org__logo">
              <BrandTile profile={formTile} large />
              <div className="admin-org__logo-side">
                <div className="admin-org__logo-actions">
                  <Button variant="secondary" aria-describedby="admin-org-logo-hint" disabled={busy} onClick={() => input.current?.click()}>
                    {hasLogo ? t('admin.logoReplace') : t('admin.logoUpload')}
                  </Button>
                  {hasLogo && (
                    <button
                      type="button"
                      className="admin-org__quiet"
                      disabled={busy}
                      onClick={() => {
                        setLogo({ kind: 'remove' })
                        setFileError(null)
                        changed()
                      }}
                    >
                      {t('admin.logoRemove')}
                    </button>
                  )}
                  <input
                    ref={input}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => {
                      choose(e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                </div>
                {fileError !== null && (
                  <p className="admin-org__error" role="alert">
                    {t(fileError === 'format' ? 'admin.logoFormat' : 'admin.logoTooLarge')}
                  </p>
                )}
                <p id="admin-org-logo-hint" className="admin-org__meta">
                  {t('admin.logoHint')}
                </p>
              </div>
            </div>
          </div>

          <div className="admin-org__actions">
            {status === 'saved' ? (
              <p className="admin-org__status" role="status">
                {t('admin.saved')}
              </p>
            ) : status === 'failed' ? (
              <p className="admin-org__error admin-org__status" role="alert">
                {t('admin.saveFailed')}
              </p>
            ) : (
              <span className="admin-org__status" />
            )}
            <Button variant="secondary" disabled={!dirty || busy} onClick={discard}>
              {t('admin.discard')}
            </Button>
            <Button type="submit" variant="fill" disabled={!canSave} aria-busy={busy || undefined}>
              {busy ? t('admin.saving') : t('admin.save')}
            </Button>
          </div>
        </form>

        <section className="admin-org__preview" aria-labelledby="admin-org-preview">
          <h3 id="admin-org-preview" className="admin-org__label">
            {t('admin.preview')}
          </h3>
          <div className="admin-org__previews">
            {(Object.keys(PREVIEWS) as Theme[]).map((theme) => (
              <div key={theme} className="admin-org__preview-card" data-theme={theme} role="img" aria-label={t(PREVIEWS[theme])}>
                <div className="sidebar__brand admin-org__preview-brand">
                  <BrandTile profile={previewTile} />
                  <span className="sidebar__brand-name">{draft.name}</span>
                </div>
              </div>
            ))}
          </div>
          <p className="admin-org__meta">{t('admin.previewTitle', { name: trimmedName })}</p>
        </section>
      </div>
    </section>
  )
}
