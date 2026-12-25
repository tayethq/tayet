import { expect, it } from 'vitest'
import { NicknameTooSoonError } from '../src/index'

it('reports the nickname wait with a stable error name and no identifying data', () => {
  const error = new NicknameTooSoonError(17)
  expect(error).toBeInstanceOf(Error)
  expect(error.name).toBe('NicknameTooSoonError')
  expect(error.retryAfterSeconds).toBe(17)
  expect(error.message).toBe(new NicknameTooSoonError(1).message)
})
