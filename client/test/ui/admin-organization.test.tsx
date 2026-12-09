// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { OrgAdmin } from '../../src/ui/components/OrgAdmin'
import { AdminOrganization } from '../../src/ui/components/AdminOrganization'
import { LogoFormatError, LogoTooLargeError, OrgAccessDeniedError, OrgNameError, PeopleUnavailableError } from '../../src/acl'
import type { OrgProfile, OrgProfileDraft } from '../../src/acl'
import { findProtocolLeaksInText } from '@tayet/shared/leak-scan'
import { copy, fill } from '../support/copy'

// PLANO-ADMIN §8.27: the shell (T1 the organization's mark on top of the navigation, N-ordem, N4 and S1 the signature)
// and the page "Informações básicas" (organization-admin.md §2.4; F2, F6, E3).

let made: string[]
let revoked: string[]
beforeEach(() => {
  made = []
  revoked = []
  let n = 0
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:local/${++n}`
    made.push(url)
    return url
  })
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url)
  })
})
afterEach(cleanup)

const VEGA: OrgProfile = { name: 'Estúdio Vega', logoUrl: 'blob:acl/vega' }
const png = (name = 'logo.png') => new File([new Uint8Array(8)], name, { type: 'image/png' })

function mountShell(props: Partial<ComponentProps<typeof OrgAdmin>> = {}) {
  return render(
    <OrgAdmin
      people={[]}
      inviteChannels={[]}
      onBack={() => {}}
      onGetOrgAccess={async () => ({ admins: [], withoutAccess: [] })}
      onSetOrgAdmin={async () => {}}
      onInvitePerson={async () => {
        throw new Error('unused')
      }}
      onRemovePerson={async () => {}}
      onSaveOrgProfile={async () => {}}
      {...props}
    />,
  )
}

describe('casca: topo, navegação e assinatura (T1, N-ordem, N4, S1)', () => {
  it('a navegação é Visão geral, Pessoas, Agentes, Grupos, Informações básicas, com aria-current no item aberto', async () => {
    const ui = mountShell({
      orgProfile: VEGA,
      mentionGroups: [],
      onCreateMentionGroup: async () => {},
      onUpdateMentionGroup: async () => {},
      onSetMentionGroupActive: async () => {},
    })
    const nav = ui.getByRole('navigation', { name: copy.admin.nav })
    const items = within(nav).getAllByRole('button')
    expect(items.map((b) => b.textContent)).toEqual([copy.admin.overview, copy.people.title, copy.admin.agents, copy.admin.groups, copy.admin.basicInfo])
    expect(items[0]!.getAttribute('aria-current')).toBe('page')
    fireEvent.click(items[3]!)
    expect(items[3]!.getAttribute('aria-current')).toBe('page')
    expect(items[0]!.getAttribute('aria-current')).toBeNull()
    expect(document.activeElement).toBe(ui.getByRole('heading', { level: 2, name: copy.admin.groups }))
    await act(async () => {})
  })

  it('sem o verbo de salvar, o item não existe (entra quando a função chega)', async () => {
    const ui = mountShell({ onSaveOrgProfile: undefined })
    const nav = ui.getByRole('navigation', { name: copy.admin.nav })
    expect(within(nav).queryByRole('button', { name: copy.admin.basicInfo })).toBeNull()
    await act(async () => {})
  })

  it('T1: o bloco da marca acima do h1 "Organização", só leitura, com o ladrilho decorativo', async () => {
    const ui = mountShell({ orgProfile: { name: 'Estúdio Vega', logoUrl: null } })
    const nav = ui.getByRole('navigation', { name: copy.admin.nav })
    const brand = nav.querySelector('.org-admin__brand')!
    expect(brand.nextElementSibling).toBe(within(nav).getByRole('heading', { level: 1, name: copy.admin.title }))
    expect(brand.querySelector('.org-admin__brand-name')!.textContent).toBe('Estúdio Vega')
    expect(brand.querySelector('.sidebar__brand-tile')!.getAttribute('aria-hidden')).toBe('true')
    expect(brand.querySelector('.sidebar__brand-tile')!.textContent).toBe('E')
    expect(within(brand as HTMLElement).queryByRole('button')).toBeNull()
    await act(async () => {})
  })

  it('T1 com logo e sem perfil (K2): a imagem no ladrilho neutro; sem perfil, "T" e "Tayet"', async () => {
    const withLogo = mountShell({ orgProfile: VEGA })
    expect(withLogo.container.querySelector('.org-admin__brand img')!.getAttribute('src')).toBe(VEGA.logoUrl)
    cleanup()
    const none = mountShell({ orgProfile: { name: null, logoUrl: null } })
    const brand = none.container.querySelector('.org-admin__brand')!
    expect(brand.querySelector('.sidebar__brand-tile')!.textContent).toBe('T')
    expect(brand.querySelector('.org-admin__brand-name')!.textContent).toBe('Tayet')
    await act(async () => {})
  })

  it.each([
    ['light', '/brand/tayet-mark-light.svg'],
    ['dark', '/brand/tayet-mark-dark.svg'],
  ] as const)('S1: no tema %s, um <img> só, %s, com alt "Tayet", no pé da navegação', async (theme, src) => {
    const ui = mountShell({ theme })
    const nav = ui.getByRole('navigation', { name: copy.admin.nav })
    const marks = ui.getAllByRole('img', { name: 'Tayet' })
    expect(marks).toHaveLength(1)
    expect(marks[0]!.getAttribute('src')).toBe(src)
    expect(nav.lastElementChild).toBe(marks[0]!.parentElement)
    await act(async () => {})
  })
})

function mountPage(profile: OrgProfile = VEGA, onSave: (p: OrgProfileDraft) => Promise<void> = async () => {}) {
  const save = vi.fn(onSave)
  const ui = render(<AdminOrganization profile={profile} onSave={save} />)
  const form = ui.getByRole('form', { name: copy.admin.basicInfo })
  const name = () => within(form).getByLabelText(copy.admin.orgName) as HTMLInputElement
  const button = (label: string) => within(form).getByRole('button', { name: label }) as HTMLButtonElement
  const file = () => form.querySelector('input[type="file"]') as HTMLInputElement
  const pick = (f: File) => fireEvent.change(file(), { target: { files: [f] } })
  return { ui, form, save, name, button, file, pick }
}

describe('Informações básicas: estados do §2.4 item 6', () => {
  it('parado: o nome do perfil, "Trocar logo" e "Remover logo"; "Descartar" e "Salvar" desativados', () => {
    const p = mountPage()
    expect(p.name().value).toBe('Estúdio Vega')
    expect((p.button(copy.admin.logoReplace) as HTMLButtonElement).disabled).toBe(false)
    expect((p.button(copy.admin.logoRemove) as HTMLButtonElement).disabled).toBe(false)
    expect((p.button(copy.admin.discard) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect((p.button(copy.admin.save) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect(p.file()!.getAttribute('accept')).toBe('image/png,image/jpeg,image/webp')
    expect(p.ui.queryByRole('alert')).toBeNull()
    expect(p.ui.queryByRole('status')).toBeNull()
  })

  it('sem logo: monograma de 64px com a inicial, "Enviar logo", sem "Remover logo"', () => {
    const p = mountPage({ name: 'Vereda', logoUrl: null })
    expect(within(p.form).queryByRole('button', { name: copy.admin.logoRemove })).toBeNull()
    expect((p.button(copy.admin.logoUpload) as HTMLButtonElement).disabled).toBe(false)
    const tile = p.form.querySelector('.brand-tile--large')!
    expect(tile.textContent).toBe('V')
    expect(tile!.getAttribute('aria-hidden')).toBe('true')
  })

  it('alterado: os dois valem; "Descartar" volta ao perfil', () => {
    const p = mountPage()
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    expect((p.button(copy.admin.discard) as HTMLButtonElement).disabled).toBe(false)
    expect((p.button(copy.admin.save) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(p.button(copy.admin.discard))
    expect(p.name().value).toBe('Estúdio Vega')
    expect((p.button(copy.admin.save) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
  })

  it('erroNome: vazio dá o erro (aria-invalid, role="alert"); só "Descartar" vale', () => {
    const p = mountPage()
    fireEvent.change(p.name(), { target: { value: '   ' } })
    expect(p.name()!.getAttribute('aria-invalid')).toBe('true')
    expect(within(p.form).getByRole('alert').textContent).toContain(copy.admin.orgNameEmpty)
    expect((p.button(copy.admin.save) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect((p.button(copy.admin.discard) as HTMLButtonElement).disabled).toBe(false)
    expect(p.name().hasAttribute('maxLength')).toBe(false)
    fireEvent.submit(p.form)
    expect(p.save).not.toHaveBeenCalled()
  })

  it('aceita e envia 40 emoji de um code point cada', async () => {
    const p = mountPage()
    const name = '😀'.repeat(40)
    fireEvent.change(p.name(), { target: { value: name } })
    expect(p.name().value).toBe(name)
    expect(p.ui.queryByRole('alert')).toBeNull()
    expect(p.button(copy.admin.save).disabled).toBe(false)
    fireEvent.click(p.button(copy.admin.save))
    await p.ui.findByRole('status')
    expect(p.save).toHaveBeenCalledWith({ name, logo: { kind: 'keep' } })
  })

  it('acima de 40 code points, só "Descartar" vale, até o nome voltar ao limite', () => {
    const p = mountPage()
    const atLimit = '😀'.repeat(40)
    const tooLong = `${atLimit}a`
    fireEvent.change(p.name(), { target: { value: tooLong } })
    expect(p.name().value).toBe(tooLong)
    expect(p.name().getAttribute('aria-invalid')).toBe('true')
    expect(within(p.form).getByRole('alert').textContent).toBe(copy.admin.orgNameTooLong)
    expect(p.button(copy.admin.save).disabled).toBe(true)
    expect(p.button(copy.admin.discard).disabled).toBe(false)

    fireEvent.change(p.name(), { target: { value: atLimit } })
    expect(p.name().hasAttribute('aria-invalid')).toBe(false)
    expect(p.ui.queryByRole('alert')).toBeNull()
    expect(p.button(copy.admin.save).disabled).toBe(false)
  })

  it('os espaços nas pontas ficam fora do limite de 40 code points', () => {
    const p = mountPage()
    fireEvent.change(p.name(), { target: { value: `  ${'😀'.repeat(40)}  ` } })
    expect(p.ui.queryByRole('alert')).toBeNull()
    expect(p.button(copy.admin.save).disabled).toBe(false)
  })

  it('recusa do nome não vazio mantém o rascunho e mostra o erro de nome longo até a próxima edição', async () => {
    const p = mountPage(VEGA, async () => {
      throw new OrgNameError()
    })
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    fireEvent.click(p.button(copy.admin.save))
    expect((await within(p.form).findByRole('alert')).textContent).toBe(copy.admin.orgNameTooLong)
    expect(p.name().value).toBe('Vereda')
    expect(p.name().getAttribute('aria-invalid')).toBe('true')
    expect(p.button(copy.admin.save).disabled).toBe(true)

    fireEvent.change(p.name(), { target: { value: 'Vereda Nova' } })
    expect(p.ui.queryByRole('alert')).toBeNull()
    expect(p.name().hasAttribute('aria-invalid')).toBe(false)
    expect(p.button(copy.admin.save).disabled).toBe(false)
  })

  it('recusa com o campo vazio mostra o erro de nome vazio até a próxima edição válida', async () => {
    let reject!: (error: OrgNameError) => void
    const p = mountPage({ name: null, logoUrl: null }, () => new Promise<void>((_, fail) => (reject = fail)))
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    fireEvent.click(p.button(copy.admin.save))
    expect(p.name().disabled).toBe(true)
    // Dispatch directly to exercise the defensive branch while user input is disabled.
    fireEvent.change(p.name(), { target: { value: '' } })
    expect(p.name().value).toBe('')
    expect(p.ui.queryByRole('alert')).toBeNull()
    await act(async () => reject(new OrgNameError()))
    expect(within(p.form).getByRole('alert').textContent).toBe(copy.admin.orgNameEmpty)
    expect(p.name().getAttribute('aria-invalid')).toBe('true')
    expect(p.button(copy.admin.discard).disabled).toBe(false)

    fireEvent.change(p.name(), { target: { value: 'Vereda Nova' } })
    expect(p.ui.queryByRole('alert')).toBeNull()
    expect(p.name().hasAttribute('aria-invalid')).toBe(false)
    expect(p.button(copy.admin.save).disabled).toBe(false)
  })

  it('erroNome sem logo: o ladrilho do formulário mantém a inicial do nome salvo; a prévia mostra "?" e nenhum nome', () => {
    const p = mountPage({ name: 'Vereda', logoUrl: null })
    fireEvent.change(p.name(), { target: { value: '' } })
    expect(p.form.querySelector('.brand-tile--large')!.textContent).toBe('V')
    const cards = p.ui.getAllByRole('img', { name: /Prévia|Preview/ })
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card.querySelector('.sidebar__brand-tile')!.textContent).toBe('?')
      expect(card.querySelector('.sidebar__brand-name')!.textContent).toBe('')
    }
  })

  it('salvando: "Salvando…" com aria-busy, tudo desativado; salvo: "Salvo." com role="status"', async () => {
    let finish!: () => void
    const p = mountPage(VEGA, () => new Promise<void>((r) => (finish = r)))
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    fireEvent.click(p.button(copy.admin.save))
    const busy = p.button(copy.admin.saving)
    expect(busy!.getAttribute('aria-busy')).toBe('true')
    expect((busy as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect((p.button(copy.admin.discard) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect((p.name() as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect(p.save).toHaveBeenCalledWith({ name: 'Vereda', logo: { kind: 'keep' } })
    await act(async () => finish())
    expect(p.ui.getByRole('status').textContent).toContain(copy.admin.saved)
    expect((p.button(copy.admin.save) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect(p.button(copy.admin.save)!.getAttribute('aria-busy')).toBeNull()
    expect(p.name().value).toBe('Vereda')
  })

  it.each([
    [new LogoFormatError(), copy.admin.logoFormat],
    [new LogoTooLargeError(), copy.admin.logoTooLarge],
  ])('erro de arquivo (%s): a linha sob as ações, o arquivo sai, só "Descartar" vale', async (err, text) => {
    const p = mountPage(VEGA, async () => {
      throw err
    })
    p.pick(png('x.gif'))
    fireEvent.click(p.button(copy.admin.save))
    // The chosen file left and its address was revoked: the revoke may land after the alert, so it is awaited with it.
    await waitFor(() => {
      expect(within(p.form).getByRole('alert').textContent).toContain(text)
      expect(revoked).toContain(made[0])
    })
    expect((p.button(copy.admin.save) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
    expect((p.button(copy.admin.discard) as HTMLButtonElement).disabled).toBe(false)
    // The tile is the profile's logo again.
    expect(p.form.querySelector('.brand-tile--large img')!.getAttribute('src')).toBe(VEGA.logoUrl)
    // Choosing another file takes the error away.
    p.pick(png())
    expect(within(p.form).queryByRole('alert')).toBeNull()
    expect((p.button(copy.admin.save) as HTMLButtonElement).disabled).toBe(false)
  })

  it('E3: falha do serviço mantém o formulário com as mudanças, a linha de erro e "Salvar" repetível', async () => {
    let fail = true
    const p = mountPage(VEGA, async () => {
      if (fail) throw new PeopleUnavailableError()
    })
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    p.pick(png())
    fireEvent.click(p.button(copy.admin.save))
    await waitFor(() => expect(within(p.form).getByRole('alert').textContent).toContain(copy.admin.saveFailed))
    expect(p.name().value).toBe('Vereda')
    expect(p.form.querySelector('.brand-tile--large img')!.getAttribute('src')).toBe(made[0])
    expect((p.button(copy.admin.save) as HTMLButtonElement).disabled).toBe(false)
    fail = false
    fireEvent.click(p.button(copy.admin.save))
    await waitFor(() => expect(p.ui.getByRole('status').textContent).toContain(copy.admin.saved))
    expect(p.save).toHaveBeenCalledTimes(2)
    expect(p.save.mock.calls[1]![0].logo.kind).toBe('replace')
  })

  it('OrgAccessDeniedError: nada na tela (a superfície fecha acima)', async () => {
    const p = mountPage(VEGA, async () => {
      throw new OrgAccessDeniedError()
    })
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    fireEvent.click(p.button(copy.admin.save))
    await act(async () => {})
    expect(p.ui.queryByRole('alert')).toBeNull()
  })

  it('"Remover logo": vira o monograma e salva remove', async () => {
    const p = mountPage()
    fireEvent.click(p.button(copy.admin.logoRemove))
    expect(p.form.querySelector('.brand-tile--large')!.textContent).toBe('E')
    expect((p.button(copy.admin.logoUpload) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(p.button(copy.admin.save))
    await waitFor(() => expect(p.save).toHaveBeenCalledWith({ name: 'Estúdio Vega', logo: { kind: 'remove' } }))
  })
})

describe('Informações básicas: F6 e a prévia', () => {
  it('"Salvo." fica até a próxima mudança no formulário', async () => {
    const p = mountPage()
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    fireEvent.click(p.button(copy.admin.save))
    await waitFor(() => expect(p.ui.getByRole('status').textContent).toContain(copy.admin.saved))
    // The profile catching up is not a change in the form.
    p.ui.rerender(<AdminOrganization profile={{ name: 'Vereda', logoUrl: VEGA.logoUrl }} onSave={p.save} />)
    expect(p.ui.getByRole('status').textContent).toContain(copy.admin.saved)
    fireEvent.change(p.name(), { target: { value: 'Vereda E' } })
    expect(p.ui.queryByRole('status')).toBeNull()
  })

  it('sem mudança, a página acompanha o orgProfile.changed', () => {
    const p = mountPage()
    p.ui.rerender(<AdminOrganization profile={{ name: 'Outra', logoUrl: null }} onSave={p.save} />)
    expect(p.name().value).toBe('Outra')
    expect((p.button(copy.admin.save) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true)
  })

  it('com mudança, o rascunho fica; salvar grava o rascunho', async () => {
    const p = mountPage()
    fireEvent.change(p.name(), { target: { value: 'Rascunho' } })
    p.ui.rerender(<AdminOrganization profile={{ name: 'De outro admin', logoUrl: null }} onSave={p.save} />)
    expect(p.name().value).toBe('Rascunho')
    fireEvent.click(p.button(copy.admin.save))
    await waitFor(() => expect(p.save).toHaveBeenCalledWith({ name: 'Rascunho', logo: { kind: 'keep' } }))
  })

  it('a prévia nas duas aparências mostra o rascunho (nome, arquivo escolhido) e o título da aba', () => {
    const p = mountPage({ name: 'Estúdio Vega', logoUrl: null })
    fireEvent.change(p.name(), { target: { value: 'Vereda' } })
    p.pick(png())
    const light = p.ui.getByRole('img', { name: copy.admin.previewLight })
    const dark = p.ui.getByRole('img', { name: copy.admin.previewDark })
    expect(light!.getAttribute('data-theme')).toBe('light')
    expect(dark!.getAttribute('data-theme')).toBe('dark')
    for (const card of [light, dark]) {
      expect(card.textContent).toContain('Vereda')
      expect(card.querySelector('img')!.getAttribute('src')).toBe(made[0])
    }
    expect(p.ui.getByText(fill(copy.admin.previewTitle, { name: 'Vereda' }))).toBeTruthy()
  })
})

describe('Informações básicas: os endereços blob: locais', () => {
  it('trocar de arquivo revoga o anterior; desmontar revoga o que restou', () => {
    const p = mountPage()
    p.pick(png('a.png'))
    p.pick(png('b.png'))
    expect(revoked).toEqual([made[0]])
    p.ui.unmount()
    expect(revoked).toEqual([made[0], made[1]])
  })

  it('"Descartar" e "Remover logo" revogam o arquivo escolhido; o endereço da ACL nunca é revogado aqui', () => {
    const p = mountPage()
    p.pick(png())
    fireEvent.click(p.button(copy.admin.discard))
    expect(revoked).toEqual([made[0]])
    p.pick(png())
    fireEvent.click(p.button(copy.admin.logoRemove))
    expect(revoked).toEqual([made[0], made[1]])
    p.ui.unmount()
    expect(revoked).not.toContain(VEGA.logoUrl)
  })

  it('depois de salvar, o arquivo enviado segue na tela até o perfil chegar, e então é revogado', async () => {
    const p = mountPage()
    p.pick(png())
    fireEvent.click(p.button(copy.admin.save))
    await waitFor(() => expect(p.ui.getByRole('status')).toBeTruthy())
    expect(revoked).toEqual([])
    expect(p.form.querySelector('.brand-tile--large img')!.getAttribute('src')).toBe(made[0])
    p.ui.rerender(<AdminOrganization profile={{ name: 'Estúdio Vega', logoUrl: 'blob:acl/new' }} onSave={p.save} />)
    expect(revoked).toEqual([made[0]])
    expect(p.form.querySelector('.brand-tile--large img')!.getAttribute('src')).toBe('blob:acl/new')
  })
})

describe('Informações básicas: sem vazamento de protocolo', () => {
  it('o texto da página não carrega vocabulário de protocolo', () => {
    const p = mountPage()
    p.pick(png())
    expect(findProtocolLeaksInText(p.ui.container.textContent ?? '')).toEqual([])
  })
})
