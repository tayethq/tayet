import { safeHref } from './href'

export type LinkPiece = { text: string; href?: string }

// A format character (\p{Cf}) is invisible: past it, the address shown and the one opened could differ.
const DELIMITER = /[\s\p{Cc}\p{Cf}<>"]/u
const WORD_BOUNDARY_BLOCKER = /[\p{L}\p{Nd}_@/.-]/u
const TRAILING_PUNCTUATION = ".,;:!?'’”»…*_~`"
const OPEN = '([{'
const CLOSE = ')]}'

function canStartAt(text: string, start: number): boolean {
  if (start === 0) return true
  const prev = text.charCodeAt(start - 1)
  const before = text.charCodeAt(start - 2)
  const pair = prev >= 0xdc00 && prev <= 0xdfff && before >= 0xd800 && before <= 0xdbff
  return !WORD_BOUNDARY_BLOCKER.test(text.slice(start - (pair ? 2 : 1), start))
}

function addressHref(candidate: string, www: boolean): string | undefined {
  const href = www ? `https://${candidate}` : candidate
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return undefined
  }
  if (!url.host || url.username || url.password) return undefined
  if (www) {
    const dot = candidate.indexOf('.', 'www.'.length + 1)
    if (dot === -1 || dot === candidate.length - 1) return undefined
  }
  return safeHref(href) ? href : undefined
}

export function splitLinks(text: string): LinkPiece[] {
  const pieces: LinkPiece[] = []
  let plainStart = 0
  let cursor = 0
  while (cursor < text.length) {
    const start = cursor
    const prefix = text.slice(start, start + 8).toLowerCase()
    const www = prefix.startsWith('www.')
    if (!(www || prefix.startsWith('https://') || prefix.startsWith('http://')) || !canStartAt(text, start)) {
      cursor++
      continue
    }

    // Keep the closing-minus-opening count for each pair as we scan and trim the candidate.
    const balance = [0, 0, 0]
    while (cursor < text.length) {
      // Whole code points: most format characters sit above U+FFFF.
      const char = String.fromCodePoint(text.codePointAt(cursor)!)
      if (DELIMITER.test(char)) break
      const opening = OPEN.indexOf(char)
      const closing = CLOSE.indexOf(char)
      if (opening !== -1) balance[opening]!--
      if (closing !== -1) balance[closing]!++
      cursor += char.length
    }
    let end = cursor
    while (end > start) {
      const last = text[end - 1]!
      if (!TRAILING_PUNCTUATION.includes(last)) {
        const closing = CLOSE.indexOf(last)
        if (closing === -1 || balance[closing]! <= 0) break
        balance[closing]!--
      }
      end--
    }

    // The cursor stays at the original end even when the candidate is refused.
    const candidate = text.slice(start, end)
    const href = addressHref(candidate, www)
    if (href === undefined) continue
    if (plainStart < start) pieces.push({ text: text.slice(plainStart, start) })
    pieces.push({ text: candidate, href })
    plainStart = end
  }
  if (plainStart < text.length) pieces.push({ text: text.slice(plainStart) })
  return pieces
}
