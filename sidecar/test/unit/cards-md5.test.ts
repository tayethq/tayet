import { afterEach, expect, it, vi } from 'vitest'
import { createWriteQueue } from '../../src/core/write-queue'
import { card, cardWorld, CONV } from '../support/card-core'

afterEach(() => vi.useRealTimers())

it('MD5: 60 card updates leave all 12 common messages accepted within one refill interval', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const interval = 5_000
  let bucket = 10
  let lastRefill = 0
  let cardWrites = 0
  const attempt = (): Promise<string> => {
    const now = Date.now()
    const refills = Math.floor((now - lastRefill) / interval)
    bucket = Math.min(10, bucket + refills)
    lastRefill += refills * interval
    if (bucket === 0) return Promise.reject(Object.assign(new Error('limited'), {
      errcode: 'M_LIMIT_EXCEEDED', getRetryAfterMs: () => lastRefill + interval - now,
    }))
    bucket--
    return Promise.resolve('$accepted')
  }
  const queue = createWriteQueue({
    gateway: {
      sendText: attempt,
      sendAttachment: () => {
        cardWrites++
        return attempt()
      },
      editText: vi.fn(), redact: vi.fn(), react: vi.fn(), cancelLocal: vi.fn(),
    },
    makeTxnId: () => 'txn', onRevoked: () => {}, log: () => {},
  })
  const world = cardWorld((job) => queue.enqueue(job), () => queue.size === 0)
  const waits: Promise<number>[] = []
  for (let i = 0; i < 60; i++) {
    if (i % 5 === 0) {
      const start = Date.now()
      waits.push(world.write.post(CONV, { text: 'Ordinary message' }).then(() => Date.now() - start, () => Infinity))
    }
    await expect(world.facade.replace(CONV, 'first', card('Build ' + i))).resolves.toMatchObject({ pending: true })
    await vi.advanceTimersByTimeAsync(2_000)
  }
  await vi.advanceTimersByTimeAsync(interval)
  const delivered = await Promise.all(waits)
  expect(delivered).toHaveLength(12)
  expect(Math.max(...delivered)).toBeLessThanOrEqual(interval)
  expect(cardWrites).toBeGreaterThan(0)
  expect(cardWrites).toBeLessThan(60)
})
