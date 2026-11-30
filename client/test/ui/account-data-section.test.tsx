// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, fireEvent, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { AccountSettings } from '../../src/ui/components/AccountSettings'
import { ptBR } from '../../src/ui/i18n/pt-BR'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'

// "Seus dados" in "Sua conta" (manifesto account-access.md §12.1 item 1; ADR-096 dec. 9): every person
// sees it, member or guest. Since the direção B (§18.1) it is a row of the "Sua conta" list, after "Acessos à sua conta"
// and before "Abrir no celular" and, for the admin, "Administrar organização" (S7, B8). The entry opens the export dialog, whose ✕ goes back to "Sua conta" (PLANO-EXPORT-DADOS §0.3.6 item 1).

const copy = ptBR.dataExport

afterEach(cleanup)

describe('"Seus dados" in "Sua conta" (account-access.md §12.1 item 1)', () => {
  function account(props: Partial<ComponentProps<typeof AccountSettings>> = {}) {
    return render(
      <AccountSettings
        open
        accesses={[]}
        onLoadProfile={async () => ({ fullName: 'Marina' })}
        onSaveProfile={async () => {}}
        onSaveAvatar={async () => {}}
        onClearAvatar={async () => {}}
        onExportData={noExport}
        onReset={() => {}}
        onSignOut={() => {}}
        theme="light"
        onThemeChange={() => {}} language={idleLanguage}
        onClose={() => {}}
        {...props}
      />,
    )
  }
  const rows = (root: HTMLElement) =>
    [...root.querySelectorAll('.account-settings__group [role="list"] > [role="listitem"] .account-settings__access-entry-label')].map(
      (h) => h.textContent,
    )

  it('a member or a guest (no admin) sees it after "Acessos à sua conta"', () => {
    const view = account()
    expect(rows(view.container)).toEqual([ptBR.account.accessTitle, copy.entry, ptBR.account.openOnPhone])
    const entry = view.getByRole('button', { name: (n) => n.startsWith(copy.entry) && n.endsWith(copy.entrySummary) })
    expect(entry).toBeTruthy()
  })

  it('the admin sees it before "Administrar organização"', () => {
    const view = account({ orgAdmin: true, people: [], onOpenAdmin: () => {} })
    // The admin may always create (PLANO-ADMIN §8.17 S1): "Seus agentes" invites, after "Acessos à sua conta".
    expect(rows(view.container)).toEqual([
      ptBR.account.accessTitle,
      ptBR.account.agents,
      copy.entry,
      ptBR.account.openOnPhone,
      ptBR.admin.entry,
    ])
  })

  it('the entry opens the dialog; ✕ goes back to "Sua conta"', () => {
    const view = account()
    fireEvent.click(view.getByRole('button', { name: (n) => n.startsWith(copy.entry) && n.endsWith(copy.entrySummary) }))
    const dialog = view.getByRole('dialog', { name: copy.title })
    fireEvent.click(within(dialog).getByRole('button', { name: ptBR.dialog.close }))
    expect(view.getByRole('dialog', { name: ptBR.account.title })).toBeTruthy()
  })
})
