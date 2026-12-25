import { GLYPH, t } from './i18n'
import { fileSize } from './useDataExport'

// What the file card shows (docs/PLANO-CARTAO.md §8.17, TF1 to TF3 and TF9). The name and the size are the sender's words.

// The characters that change the direction of the text around them: a name could read as another type of file.
const DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
// Controls and the marks that draw nothing (variation selectors, joiners, fillers, blank braille).
const UNDRAWN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u
// Anything but those and spaces.
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u
const KIND_LENGTH = 8

/** The name on screen and in the accessible name. The saved file keeps the original one. */
export function shownName(name: string): string {
  const shown = name.replace(DIRECTION, '')
  return VISIBLE.test(shown) ? shown : t('timeline.fileFallback')
}

/**
 * The final extension of the ORIGINAL name, in capitals: what the system goes by when it opens the file. The end of
 * a long name is cut on screen, so an odd extension is cleaned and shortened, never left out (TF9).
 */
export function fileKind(name: string): string | undefined {
  // By code point, so that no cut falls inside a surrogate pair.
  const chars = [...name]
  // Spaces, dots and undrawn marks at the end are not part of the extension: some systems drop them on saving.
  while (chars.length > 0 && (chars[chars.length - 1] === '.' || !VISIBLE.test(chars[chars.length - 1]!))) chars.pop()
  const dot = chars.lastIndexOf('.')
  // Any character before the dot counts, drawn or not: a run of blanks there can push the extension out of sight.
  if (dot < 1) return undefined
  const extension = chars.slice(dot + 1).filter((char) => !UNDRAWN.test(char)).join('')
  if (/\s/.test(extension)) return undefined
  const capitals = [...extension.toUpperCase()]
  return capitals.length > KIND_LENGTH ? capitals.slice(0, KIND_LENGTH).join('') + GLYPH.ellipsis : capitals.join('')
}

/** The bottom line: type and size, whichever of them there is. */
export function fileMeta(name: string, size: number): string {
  const written = Number.isSafeInteger(size) && size > 0 ? fileSize(size) : undefined
  return [fileKind(name), written].filter(Boolean).join(` ${GLYPH.dot} `) || t('timeline.fileFallback')
}
