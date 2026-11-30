// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { AccountSettings } from '../../src/ui/components/AccountSettings'
import type { DeviceNotificationsRow, DeviceNotificationsStatus } from '../../src/ui/useDeviceNotifications'
import { applyLocale } from '../../src/ui/i18n'
import { ptBR } from '../../src/ui/i18n/pt-BR'
import { en } from '../../src/ui/i18n/en'
import { noExport } from '../support/data-export-fake'
import { idleLanguage } from '../support/language-fake'

// "Notificações neste aparelho" in "Sua conta" (account-access.md §18.2, superseding §16.1 items 1 to 3; PLANO-ADMIN
// §8.17 S8): the last row of "Preferências", in both widths, with its state (a live status) under the title, the switch on
// the right and the help under the row. The switch takes the paths "Ativar" and "Desativar" took. And the P1 render-scan
// of "Sua conta".

const copy = ptBR.account

function row(status: DeviceNotificationsStatus, over: Partial<DeviceNotificationsRow> = {}): DeviceNotificationsRow {
  return { status, onEnable: vi.fn(), onDisable: vi.fn(), onOpen: vi.fn(), onDismissFailure: vi.fn(), ...over }
}

function account(notifications: DeviceNotificationsRow | undefined, props: Partial<ComponentProps<typeof AccountSettings>> = {}) {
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
      onThemeChange={() => {}}
      language={idleLanguage}
      notifications={notifications}
      onClose={() => {}}
      {...props}
    />,
  )
}

const section = (root: HTMLElement) => root.querySelector<HTMLElement>('.account-settings__notifications')
const state = (root: HTMLElement) => section(root)!.querySelector('[role="status"]')!
const toggle = (root: HTMLElement) => section(root)!.querySelector<HTMLButtonElement>('[role="switch"]')!
const help = (root: HTMLElement) => section(root)!.querySelector('.account-settings__notifications-help')!.textContent

afterEach(() => {
  cleanup()
  applyLocale('pt-BR')
})

describe.each([
  ['wide', false],
  ['narrow', true],
] as const)('the row, %s', (_name, narrow) => {
  it('is the last of "Preferências", after "Idioma", with no divider; the divider after the block opens the list', () => {
    const { container } = account(row('off'), { narrow })
    const language = container.querySelector('.account-settings__language')!
    expect(language.nextElementSibling).toBe(section(container))
    expect(section(container)!.nextElementSibling).toBeNull()
    const group = section(container)!.parentElement!
    expect(group.querySelector('h3')!.textContent).toBe(copy.preferences)
    expect(group.nextElementSibling?.tagName).toBe('HR')
    expect(section(container)!.querySelector('h3')).toBeNull()
    expect(section(container)!.querySelector('h4')!.textContent).toBe(copy.notificationsTitle)
    // The switch is named by the title and described by the state.
    const sw = toggle(container)
    expect(document.getElementById(sw.getAttribute('aria-labelledby')!)!.textContent).toBe(copy.notificationsTitle)
    expect(document.getElementById(sw.getAttribute('aria-describedby')!)).toBe(state(container))
    expect(section(container)!.querySelectorAll('button')).toHaveLength(1)
  })

  it('off: "Desativadas" and the switch off; the click turns them on', () => {
    const r = row('off')
    const { container } = account(r, { narrow })
    expect(state(container).textContent).toBe(copy.notificationsOff)
    expect(toggle(container).getAttribute('aria-checked')).toBe('false')
    expect(toggle(container).hasAttribute('aria-busy')).toBe(false)
    expect(toggle(container).hasAttribute('aria-disabled')).toBe(false)
    expect(help(container)).toBe(copy.notificationsHelp)
    fireEvent.click(toggle(container))
    expect(r.onEnable).toHaveBeenCalledTimes(1)
    expect(r.onDisable).not.toHaveBeenCalled()
  })

  it('enabling: "Ativando…", the switch on and busy (faded by its rule), not disabled; the click does nothing', () => {
    const r = row('enabling')
    const { container } = account(r, { narrow })
    expect(state(container).textContent).toBe(copy.notificationsEnabling)
    const sw = toggle(container)
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(sw.getAttribute('aria-busy')).toBe('true')
    expect(sw.hasAttribute('aria-disabled')).toBe(false)
    expect(sw.disabled).toBe(false)
    fireEvent.click(sw)
    expect(r.onEnable).not.toHaveBeenCalled()
    expect(r.onDisable).not.toHaveBeenCalled()
  })

  it('failed: the state in danger (data-status) and the switch off; the click tries again', () => {
    const r = row('failed')
    const { container } = account(r, { narrow })
    expect(state(container).textContent).toBe(copy.notificationsFailed)
    expect(section(container)!.dataset.status).toBe('failed')
    expect(toggle(container).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle(container))
    expect(r.onEnable).toHaveBeenCalledTimes(1)
  })

  it('on: "Ativadas" and the switch on; the click turns them off', () => {
    const r = row('on')
    const { container } = account(r, { narrow })
    expect(state(container).textContent).toBe(copy.notificationsOn)
    expect(toggle(container).getAttribute('aria-checked')).toBe('true')
    expect(toggle(container).hasAttribute('aria-busy')).toBe(false)
    fireEvent.click(toggle(container))
    expect(r.onDisable).toHaveBeenCalledTimes(1)
    expect(r.onEnable).not.toHaveBeenCalled()
  })

  it('blocked: the switch off and aria-disabled, the click does nothing, and the help of its own', () => {
    const r = row('blocked')
    const { container } = account(r, { narrow })
    expect(state(container).textContent).toBe(copy.notificationsBlocked)
    expect(toggle(container).getAttribute('aria-checked')).toBe('false')
    expect(toggle(container).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(toggle(container))
    expect(r.onEnable).not.toHaveBeenCalled()
    expect(r.onDisable).not.toHaveBeenCalled()
    expect(help(container)).toBe(copy.notificationsHelpBlocked)
  })

  it('hidden, or no row given: no row, and "Preferências" ends at "Idioma"', () => {
    for (const r of [row('hidden'), undefined]) {
      const { container } = account(r, { narrow })
      expect(section(container)).toBeNull()
      expect(container.querySelector('[role="switch"]')).toBeNull()
      const language = container.querySelector('.account-settings__language')!
      expect(language.nextElementSibling).toBeNull()
      cleanup()
    }
  })

  it('P1: no protocol shape in "Sua conta" in any state', () => {
    for (const status of ['off', 'enabling', 'on', 'failed', 'blocked'] as const) {
      const { container } = account(row(status), { narrow })
      expect(findProtocolLeaksInText(container.innerHTML)).toEqual([])
      cleanup()
    }
  })
})

describe('the focus when the state changes (round 1b, R2)', () => {
  function rerenderWith(view: ReturnType<typeof account>, r: DeviceNotificationsRow) {
    view.rerender(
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
        onThemeChange={() => {}}
        language={idleLanguage}
        notifications={r}
        onClose={() => {}}
      />,
    )
  }

  it('off → enabling → on → off → failed: one switch element keeps the focus', () => {
    const view = account(row('off'))
    const sw = toggle(view.container)
    sw.focus()
    for (const [status, checked] of [
      ['enabling', 'true'],
      ['on', 'true'],
      ['off', 'false'],
      ['failed', 'false'],
    ] as const) {
      rerenderWith(view, row(status))
      expect(toggle(view.container)).toBe(sw)
      expect(sw.getAttribute('aria-checked')).toBe(checked)
      expect(document.activeElement).toBe(sw)
    }
  })

  it('the action follows the state on the same element', () => {
    const r = row('on')
    const view = account(r)
    const sw = toggle(view.container)
    fireEvent.click(sw)
    expect(r.onDisable).toHaveBeenCalledTimes(1)
    const r2 = row('off')
    rerenderWith(view, r2)
    fireEvent.click(sw)
    expect(r2.onEnable).toHaveBeenCalledTimes(1)
  })

  it('enabling → blocked with the focus on the switch: the focus goes to the state line', () => {
    const view = account(row('enabling'))
    toggle(view.container).focus()
    rerenderWith(view, row('blocked'))
    expect(document.activeElement).toBe(state(view.container))
    expect(state(view.container).getAttribute('tabindex')).toBe('-1')
  })

  it('blocked with the focus outside the row: nothing moves', () => {
    const view = account(row('enabling'))
    const outside = view.getByRole('button', { name: ptBR.dialog.close })
    outside.focus()
    rerenderWith(view, row('blocked'))
    expect(document.activeElement).toBe(outside)
  })
})

describe('opening and closing "Sua conta"', () => {
  it('each opening re-reads (onOpen); closing drops a failure (onDismissFailure)', () => {
    const r = row('failed')
    const onClose = vi.fn()
    const view = account(r, { onClose })
    expect(r.onOpen).toHaveBeenCalledTimes(1)
    fireEvent.click(view.getByRole('button', { name: ptBR.dialog.close }))
    expect(r.onDismissFailure).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    view.rerender(
      <AccountSettings
        open={false}
        accesses={[]}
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
        notifications={r}
        onClose={onClose}
      />,
    )
    expect(r.onOpen).toHaveBeenCalledTimes(1)
  })
})

describe('copy (F8)', () => {
  it('English: the row and the states', () => {
    applyLocale('en')
    const { container } = account(row('off'))
    expect(section(container)!.querySelector('h4')!.textContent).toBe('Notifications on this device')
    expect(section(container)!.parentElement!.querySelector('h3')!.textContent).toBe('Preferences')
    expect(state(container).textContent).toBe('Off')
    expect(help(container)).toBe(en.account.notificationsHelp)
  })

  it('the install copy promises notifications again, in both languages', () => {
    expect(ptBR.install.body).toBe('Com o Tayet na Tela de Início, você recebe avisos de mensagens e de pedidos de aprovação.')
    expect(ptBR.install.rowHint).toBe('Para receber avisos de mensagens e de pedidos de aprovação')
    expect(ptBR.account.openOnPhoneHelp).toBe(
      'O Tayet abre no navegador do celular. No iPhone, você pode instalar na Tela de Início para receber avisos.',
    )
    expect(en.install.body).toBe('With Tayet on your Home Screen, you get notified of messages and approval requests.')
    expect(en.install.rowHint).toBe('To get notified of messages and approval requests')
    expect(en.account.openOnPhoneHelp).toBe(
      "Tayet opens in your phone's browser. On an iPhone, you can install it on the Home Screen to get notified.",
    )
  })
})
