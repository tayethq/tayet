import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('keeps the custody and sidecar pruning sources byte for byte identical', async () => {
  const custody = fileURLToPath(new URL('../../../agent/src/idb-prune.ts', import.meta.url))
  const sidecar = fileURLToPath(new URL('../../src/idb-prune.ts', import.meta.url))
  const [custodyBytes, sidecarBytes] = await Promise.all([readFile(custody), readFile(sidecar)])
  expect(custodyBytes.equals(sidecarBytes), `${custody} differs from ${sidecar}`).toBe(true)
})
