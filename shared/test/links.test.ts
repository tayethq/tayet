import { performance } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import { splitLinks } from '../src'

describe('splitLinks', () => {
  it('round-trips a generated corpus', () => {
    const parts = ['', ' a', 'é', '𐐀', '𐒠', '🙂', '@', '_', '.', ')', '<', '\n', '\t', '\x00',
      '\u200B', '\u{110BD}', '\u{E0067}', // one format character of each plane that has them
      'www.example.com', 'HTTPS://example.org/path_(a)))', 'https://matrix.to/path']
    for (const a of parts) {
      for (const b of parts) {
        for (const c of parts) {
          const text = a + b + c
          expect(splitLinks(text).map((piece) => piece.text).join('')).toBe(text)
        }
      }
    }
  })

  it('returns no pieces for empty text', () => expect(splitLinks('')).toEqual([]))

  it.each([
    ['http://example.com', 'http://example.com', ''],
    ['HTTPS://example.com.', 'HTTPS://example.com', '.'],
    ['hTtP://example.com,', 'hTtP://example.com', ','],
    ['WwW.example.com);’…', 'https://WwW.example.com', ');’…'],
    ['https://pt.wikipedia.org/wiki/Rio_(cidade)', 'https://pt.wikipedia.org/wiki/Rio_(cidade)', ''],
    ['https://example.com/[a]{b}]', 'https://example.com/[a]{b}', ']'],
  ])('keeps the written address and trims only the end of %s', (input, href, suffix) => {
    const link = { text: input.slice(0, input.length - suffix.length), href }
    expect(splitLinks(input)).toEqual(suffix ? [link, { text: suffix }] : [link])
  })

  it('handles delimiters, line breaks, matched brackets and astral nonletters', () => {
    const a = 'https://example.com'
    const b = 'www.example.org'
    expect(splitLinks(`<${a}>\n(${a})\x7f"${b}"🙂${b}`)).toEqual([
      { text: '<' }, { text: a, href: a }, { text: '>\n(' }, { text: a, href: a },
      { text: ')\x7f"' }, { text: b, href: `https://${b}` }, { text: '"🙂' }, { text: b, href: `https://${b}` },
    ])
  })

  it.each([
    'tayet.app', 'relatorio.md', 'a@www.exemplo.com', 'xhttps://exemplo.com', 'éhttps://exemplo.com',
    '𐐀www.exemplo.com', '𐒠https://exemplo.com', '١http://exemplo.com', '_www.exemplo.com',
    '/www.exemplo.com', '.www.exemplo.com', '-www.exemplo.com', 'www.exemplo', 'www.exemplo.',
    'https://', 'javascript:alert(1)', 'https://banco.com@outro.com', 'https://:secret@example.com',
    'https://matrix.to/#/example', 'https://MATRIX.TO./path', 'https://[http://example.com',
  ])('leaves %s in one text piece', (text) => expect(splitLinks(text)).toEqual([{ text }]))

  it('resumes after the end of a refused candidate', () => {
    const invalid = 'https://[http://example.com '
    const valid = 'https://example.org'
    expect(splitLinks(invalid + valid)).toEqual([{ text: invalid }, { text: valid, href: valid }])
  })

  // TF7 (docs/PLANO-CARTAO.md §8.17): the first format character ends the address, on any plane.
  it.each([
    ['a zero-width space at the end', 'https://example.com/a', '\u200B'],
    ['a soft hyphen in the host', 'https://ex', '\u00ADample.com'],
    ['U+202E in the path', 'https://example.com/fatura', '\u202Efdp.exe'],
    ['a tag character in the path', 'https://example.com/a', '\u{E0067}b'],
    ['punctuation before the format character', 'https://example.com/a', '.)\u200Bb'],
  ])('ends the address before %s and keeps the rest as text', (_, address, rest) => {
    expect(splitLinks(`ver ${address}${rest}`)).toEqual([{ text: 'ver ' }, { text: address, href: address }, { text: rest }])
  })

  it('refuses an address whose host the format character cuts short', () => {
    const text = 'www.ex\u00ADample.com'
    expect(splitLinks(text)).toEqual([{ text }])
  })

  it.each(['\u200B', '\u{110BD}', '\u{E0067}'])('a format character before an address does not stop it (%j)', (mark) => {
    const address = 'https://example.com'
    expect(splitLinks(mark + address)).toEqual([{ text: mark }, { text: address, href: address }])
  })

  const N = 50_000
  const LIMIT_MS = 200
  it.each([
    ['opening brackets', '('.repeat(N)],
    ['dots', '.'.repeat(N)],
    ['repeated prefixes', 'www.'.repeat(N)],
    ['closing brackets after a prefix', `https://${')'.repeat(N)}`],
    ['format characters after a prefix', `https://${'\u200B'.repeat(N)}`],
    ['format characters above U+FFFF after a prefix', `https://${'\u{E0067}'.repeat(N)}`],
  ])('scans %s within the linear-patterns bound', (_, text) => {
    const start = performance.now()
    splitLinks(text)
    expect(performance.now() - start).toBeLessThan(LIMIT_MS)
  })
})
