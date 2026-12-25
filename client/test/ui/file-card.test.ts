// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { fileKind, fileMeta, shownName } from '../../src/ui/file-card'
import { applyLocale, DEFAULT_LOCALE, LOCALES } from '../../src/ui/i18n/locale'
import { en } from '../../src/ui/i18n/en'
import { ptBR } from '../../src/ui/i18n/pt-BR'
import { formatSize } from '../../src/ui/useDataExport'

// What the file card shows (docs/PLANO-CARTAO.md §8.17, TF1 to TF3 and TF9).

afterEach(() => applyLocale(DEFAULT_LOCALE))

const FALLBACK = { 'pt-BR': ptBR.timeline.fileFallback, en: en.timeline.fileFallback }
const DIRECTION = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
].map((code) => String.fromCodePoint(code))

describe('shownName (TF2)', () => {
  it.each(DIRECTION)('drops the direction character %j', (mark) => {
    expect(shownName(`fatura${mark}fdp.exe`)).toBe('faturafdp.exe')
  })

  it('keeps every other character as it is', () => {
    expect(shownName('Relatório  final 📎 (1).pdf ')).toBe('Relatório  final 📎 (1).pdf ')
  })

  it.each(LOCALES)('falls back when nothing visible is left (%s)', (locale) => {
    applyLocale(locale)
    for (const name of [DIRECTION.join(''), '', '  ', '\u202E\u200B ']) expect(shownName(name)).toBe(FALLBACK[locale])
  })

  // Not format characters by category, and still drawn as nothing: joiner, variation selectors, fillers, blank braille.
  it.each(['\uFE0F', '\u034F', '\u{E0100}', '\u115F', '\u3164', '\u2800', '\uFE0F\u034F \u202E'])(
    'falls back for a name made only of marks that draw nothing: %j',
    (name) => expect(shownName(name)).toBe(ptBR.timeline.fileFallback),
  )

  it('keeps such a mark beside something visible', () => {
    expect(shownName('\u2764\uFE0F.pdf')).toBe('\u2764\uFE0F.pdf')
  })
})

describe('fileKind (TF1, TF9)', () => {
  it.each([
    ['nota.pdf', 'PDF'],
    ['NOTA.Pdf', 'PDF'],
    ['a.tar.gz', 'GZ'],
    ['faixa.mp3', 'MP3'],
    ['a.12345678', '12345678'],
    ['fatura\u202Efdp.exe', 'EXE'],
    ['.env', undefined],
    ['README', undefined],
    ['nota.', undefined],
    ['', undefined],
    ['...', undefined],
  ])('%j gives %s', (name, kind) => expect(fileKind(name)).toBe(kind))

  it.each([
    ['two dots in a row', 'nota..pdf', 'PDF'],
    ['a long run of blanks before the dot', `${'\u00A0'.repeat(120)}.exe`, 'EXE'],
    ['a long name with a PDF-looking start', `relatorio-anual.pdf${'-'.repeat(120)}..exe`, 'EXE'],
    ['a space at the end', 'a.exe ', 'EXE'],
    ['a no-break space at the end', 'a.exe\u00A0', 'EXE'],
    ['a dot at the end', 'a.exe.', 'EXE'],
    ['a control at the end', 'a.exe\u0007', 'EXE'],
    ['a direction mark at the end', 'a.exe\u202E', 'EXE'],
    ['an invisible character at the end', 'a.exe\u200B', 'EXE'],
    ['a filler at the end', 'a.exe\u3164', 'EXE'],
    ['a mix of them at the end', 'a.exe. \u202E.\u{E0067} ', 'EXE'],
    ['an invisible character inside', 'a.e\u200Bxe', 'EXE'],
    ['a byte order mark inside, which also counts as a space', 'a.e\uFEFFxe', 'EXE'],
    ['a control inside', 'a.e\txe', 'EXE'],
    ['a direction mark and a tag character inside', 'a.\u202Eex\u{E0067}e', 'EXE'],
  ])('shows the real extension with %s', (_, name, kind) => expect(fileKind(name)).toBe(kind))

  it.each([
    ['a.123456789', '12345678…'],
    ['a.executable-file', 'EXECUTAB…'],
    ['nota.ação', 'AÇÃO'],
    ['a.c++', 'C++'],
  ])('shows an extension out of the pattern, shortened: %j gives %s', (name, kind) => expect(fileKind(name)).toBe(kind))

  it('shortens by code point, never inside a surrogate pair', () => {
    const clip = '\u{1F4CE}'
    expect(fileKind(`a.1234567${clip}${clip}`)).toBe(`1234567${clip}…`)
    expect(fileKind(`a.${clip.repeat(8)}`)).toBe(clip.repeat(8))
  })

  it.each(['v1. relatório final', 'nota.p df', 'nota.p\u00A0df'])('a space inside is no extension: %j', (name) =>
    expect(fileKind(name)).toBeUndefined(),
  )

  it.each([' .env', '\u200B.env', '\u3164.env'])('any character before the dot counts, drawn or not: %j', (name) =>
    expect(fileKind(name)).toBe('ENV'),
  )
})

describe('fileMeta (TF1, TF3)', () => {
  it.each(LOCALES)('writes type and size, whichever there is (%s)', (locale) => {
    applyLocale(locale)
    for (const size of [1, 999, 84_000, 1_200_000, Number.MAX_SAFE_INTEGER]) {
      const written = formatSize(size, locale)
      expect(fileMeta('nota.pdf', size)).toBe(`PDF · ${written}`)
      expect(fileMeta('README', size)).toBe(written)
    }
    for (const size of [0, -1, -84_000, 1.5, Number.MAX_SAFE_INTEGER + 1, 1e300, NaN, Infinity]) {
      expect(fileMeta('nota.pdf', size)).toBe('PDF')
      expect(fileMeta('README', size)).toBe(FALLBACK[locale])
    }
  })

  it('reads as the record says, in Portuguese', () => {
    expect(fileMeta('pedido-1482.pdf', 84_000).replace(/\s/g, ' ')).toBe('PDF · 84 kB')
    expect(fileMeta('nota-porto-print.pdf', 1_200_000).replace(/\s/g, ' ')).toBe('PDF · 1,2 MB')
  })
})
