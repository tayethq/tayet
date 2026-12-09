import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// S2 (PLANO-ADMIN §8.27): the "Tayet" signature of the Admin's navigation is one SVG per appearance, drawn from the pair
// --color-muted (front) and --color-accent (back) of that appearance. The SVGs are gradients with hundreds of stops,
// so the source pair is read from their <title> ("Tayet · frente #XXXXXX, verso #YYYYYY") and compared with the
// generated tokens. A token change fails here: generate the SVG again from design/brand/ (README there).

const REPO = join(__dirname, '..', '..')
const TOKENS = readFileSync(join(REPO, 'client', 'src', 'ui', 'tokens', 'tokens.css'), 'utf8')

// The literal value of a custom property in the block opened by `selector {`.
function tokenIn(selector: string, name: string): string {
  const start = TOKENS.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no ${selector} block in tokens.css`)
  const block = TOKENS.slice(start, TOKENS.indexOf('}', start))
  const value = new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(block)?.[1]
  if (value === undefined) throw new Error(`--${name} has no hex value in ${selector}`)
  return value.toUpperCase()
}

describe.each([
  { file: 'tayet-mark-light.svg', selector: ':root', source: 'logo-6b6456-3b4a82-transparente-sem-sombra.svg' },
  { file: 'tayet-mark-dark.svg', selector: '[data-theme="dark"]', source: 'logo-8a9c95-8a93d6-transparente-sem-sombra.svg' },
])('$file', ({ file, selector, source }) => {
  const svg = readFileSync(join(REPO, 'client', 'public', 'brand', file), 'utf8')

  it('its <title> pair is --color-muted and --color-accent of its appearance', () => {
    const title = /<title>Tayet · frente (#[0-9A-Fa-f]{6}), verso (#[0-9A-Fa-f]{6})<\/title>/.exec(svg)
    expect(title, `${file}: no "Tayet · frente …, verso …" title`).not.toBeNull()
    const [front, back] = [title![1]!.toUpperCase(), title![2]!.toUpperCase()]
    const regenerate = `generate client/public/brand/${file} again from design/brand/${source} (design/brand/README.md)`
    expect(front, `front ≠ --color-muted of ${selector}: ${regenerate}`).toBe(tokenIn(selector, 'color-muted'))
    expect(back, `back ≠ --color-accent of ${selector}: ${regenerate}`).toBe(tokenIn(selector, 'color-accent'))
  })

  it('is the cropped copy: viewBox 80 52 406 133, no width or height on the root', () => {
    const root = /^<svg [^>]*>/.exec(svg)?.[0]
    expect(root).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="80 52 406 133">')
  })
})
