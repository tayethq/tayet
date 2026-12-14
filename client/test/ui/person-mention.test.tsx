// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { RichText } from '../../src/ui/components/RichText'

afterEach(cleanup)

it('renders only the recorded label as a styled, inert span', () => {
  const view = render(<RichText doc={[{ t: 'p', children: [{ t: 'mention', ref: 42, label: 'Ana' }] }]} />)
  const pill = view.getByText('@Ana')
  expect(pill.tagName).toBe('SPAN')
  expect(pill.className).toBe('person-mention')
  expect(pill.getAttributeNames()).toEqual(['class'])
  expect(view.container.querySelector('a, button')).toBeNull()
  expect(view.container.innerHTML).not.toMatch(/42|data-|@ana:local/)
})
