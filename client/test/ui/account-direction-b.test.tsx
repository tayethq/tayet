// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, render } from '@testing-library/react'
import { AccountSettings, type KnownAccess } from '../../src/ui/components/AccountSettings'
import type { DeviceId } from '../../src/acl'
import { applyLocale } from '../../src/ui/i18n'
import { en } from '../../src/ui/i18n/en'
import { copy, fill } from '../support/copy'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'

// "Sua conta" in the direção B (account-access.md §18.1; PLANO-ADMIN §8.17): identity → Preferências → the "Sua conta"
// list → Sair, in both widths, with a divider before and after the list and none inside Preferências. The section
// titles of before (Acesso, Seus dados, Neste iPhone, No celular, Organização, Notificações) are gone. The rows keep
// what they did (S7); the summary of "Acessos à sua conta" is S5.

const access = (id: string, friendlyName: string | undefined, current = false): KnownAccess => ({
  id: id as unknown as DeviceId,
  friendlyName,
  current,
})

function account(props: Partial<ComponentProps<typeof AccountSettings>> = {}) {
  return render(
    <AccountSettings
      open
      accesses={[access('a', 'Notebook do trabalho', true)]}
      onLoadProfile={async () => ({ fullName: 'Marina' })}
      onSaveProfile={async () => {}}
      onSaveAvatar={async () => {}}
      onClearAvatar={async () => {}}
      onExportData={noExport}
      onReset={() => {}}
      onSignOut={() => {}}
      theme="light"
      onThemeChange={() => {}}
      language={idleLanguage}
      onClose={() => {}}
      {...props}
    />,
  )
}

const body = (root: HTMLElement) => root.ownerDocument.querySelector<HTMLElement>('.account-settings')!
const blocks = (root: HTMLElement) =>
  [...body(root).children].map((el) => (el.tagName === 'HR' ? '—' : el.className.split(' ')[0]))
const titles = (root: HTMLElement) =>
  [...body(root).querySelectorAll('.account-settings__section-title')].map((el) => el.textContent)
const list = (root: HTMLElement) => body(root).querySelector<HTMLElement>('.account-settings__group [role="list"]')!
const rows = (root: HTMLElement) =>
  [...list(root).children].map((item) => item.querySelector('.account-settings__access-entry-label')!.textContent)
const summaryOf = (root: HTMLElement, label: string) =>
  [...list(root).children]
    .find((item) => item.querySelector('.account-settings__access-entry-label')!.textContent === label)!
    .querySelector('.account-settings__access-entry-summary')!.textContent

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
})

describe.each([
  ['wide', false],
  ['narrow', true],
] as const)('the order, %s', (_name, narrow) => {
  it('identity → Preferências → the list → Sair, a divider before and after the list', () => {
    const { container } = account({ narrow })
    expect(blocks(container)).toEqual(['account-settings__identity', 'account-settings__group', '—', 'account-settings__group', '—', 'ui-button'])
    expect(titles(container)).toEqual([copy.account.preferences, copy.account.title])
    const [preferences] = body(container).querySelectorAll('.account-settings__group')
    // Aparência and Idioma (and the notifications row, when it exists) with no divider between them.
    expect(preferences!.querySelector('hr')).toBeNull()
    expect(preferences!.querySelector('h3')!.className).toBe('account-settings__section-title')
    expect(list(container).getAttribute('role')).toBe('list')
    for (const item of list(container).children) expect(item.getAttribute('role')).toBe('listitem')
  })

  it('no section title of before is drawn', () => {
    const { container } = account({ narrow, orgAdmin: true, onOpenAdmin: () => {} })
    const text = body(container).textContent!
    for (const gone of ['Acesso', 'Seus dados', 'Neste iPhone', 'No celular', 'Organização', 'Notificações']) {
      expect(titles(container)).not.toContain(gone)
    }
    expect(text).not.toContain('Neste aparelho')
  })
})

describe('the rows of the list', () => {
  it('wide, member: Acessos, Exportar, Abrir no celular; each with its summary and the chevron', () => {
    const { container } = account()
    expect(rows(container)).toEqual([copy.account.accessTitle, copy.dataExport.entry, copy.account.openOnPhone])
    expect(summaryOf(container, copy.dataExport.entry)).toBe(copy.dataExport.entrySummary)
    expect(summaryOf(container, copy.account.openOnPhone)).toBe(copy.account.openOnPhoneHint)
    for (const item of list(container).children) {
      expect(item.querySelector('button.account-list__row')).not.toBeNull()
      expect(item.querySelector('.account-settings__access-entry-chevron')!.textContent).toBe('›')
    }
  })

  it('wide, admin: "Administrar organização" last, with the summary of today', () => {
    const { container } = account({ orgAdmin: true, onOpenAdmin: () => {} })
    expect(rows(container)).toEqual([
      copy.account.accessTitle,
      copy.account.agents,
      copy.dataExport.entry,
      copy.account.openOnPhone,
      copy.admin.entry,
    ])
    expect(summaryOf(container, copy.admin.entry)).toBe(
      `${fill(copy.people.summaryPeople.other, { n: 0 })} · ${fill(copy.people.summaryGuests.other, { n: 0 })}`,
    )
  })

  it('narrow: Acessos, Exportar; no phone, no organization, the chevron of the narrow screens', () => {
    const { container } = account({ narrow: true, orgAdmin: true, onOpenAdmin: () => {} })
    expect(rows(container)).toEqual([copy.account.accessTitle, copy.account.agents, copy.dataExport.entry])
    for (const item of list(container).querySelectorAll('button')) {
      expect(item.querySelector('.account-settings__access-entry-chevron svg')).not.toBeNull()
    }
  })
})

describe('S5: the summary of "Acessos à sua conta"', () => {
  it.each([
    ['one access', [access('a', 'Notebook', true)], copy.account.accessesOnlyThis],
    ['two known', [access('a', 'Notebook', true), access('b', 'Celular')], fill(copy.account.accessCount.other, { n: 2 })],
    [
      'four, one unknown',
      [access('a', 'Notebook', true), access('b', 'Celular'), access('c', undefined), access('d', 'iMac')],
      `${fill(copy.account.accessCount.other, { n: 4 })} · ${fill(copy.account.unknownCount.one, { n: 1 })}`,
    ],
    [
      'three, two unknown',
      [access('a', 'Notebook', true), access('b', ' '), access('c', undefined)],
      `${fill(copy.account.accessCount.other, { n: 3 })} · ${fill(copy.account.unknownCount.other, { n: 2 })}`,
    ],
  ])('%s', (_name, accesses, summary) => {
    for (const narrow of [false, true]) {
      const { container } = account({ accesses, narrow })
      expect(summaryOf(container, copy.account.accessTitle)).toBe(summary)
      cleanup()
    }
  })
})

describe('English', () => {
  it('the two section labels', () => {
    applyLocale('en')
    const { container } = account()
    expect(titles(container)).toEqual([en.account.preferences, en.account.title])
  })
})
