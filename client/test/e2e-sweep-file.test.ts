import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finishSweep } from '../e2e/support/sweep-file'

// CQ1: the card fidelity sweep (client/e2e/support/sweep-file.ts) under a stale file and parallel finishes.

let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'sweep-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

const folder = () => join(root, 'fidelity')
const sweep = () => JSON.parse(readFileSync(join(folder(), 'sweep.json'), 'utf8')) as unknown
const wide = { obPlano: { light: 'wide' } }
const narrow = { obPlano: { light: 'narrow' } }

it('overwrites the single-width sweep of an earlier run', async () => {
  mkdirSync(folder(), { recursive: true })
  writeFileSync(join(folder(), 'sweep.json'), JSON.stringify({ wide: { old: true } }))
  await finishSweep({ parts: join(root, 'run-2'), folder: folder(), width: 'wide', records: wide })
  expect(sweep()).toEqual({ wide })
  expect(readdirSync(folder())).toEqual(['sweep.json'])
})

it('ignores a part of the other width left in an earlier run’s output folder', async () => {
  await finishSweep({ parts: join(root, 'run-1'), folder: folder(), width: 'narrow', records: { stale: true } })
  await finishSweep({ parts: join(root, 'run-2'), folder: folder(), width: 'wide', records: wide })
  expect(sweep()).toEqual({ wide })
})

it('combines the two widths when the second one finishes', async () => {
  const parts = join(root, 'run')
  await finishSweep({ parts, folder: folder(), width: 'wide', records: wide })
  expect(sweep()).toEqual({ wide })
  await finishSweep({ parts, folder: folder(), width: 'narrow', records: narrow })
  expect(sweep()).toEqual({ wide, narrow })
})

it('republishes the combined sweep when the other width finished between the read and the rename', async () => {
  const parts = join(root, 'run')
  await finishSweep({ parts, folder: folder(), width: 'wide', records: wide }, {
    afterRead: async () => {
      await finishSweep({ parts, folder: folder(), width: 'narrow', records: narrow })
      expect(sweep()).toEqual({ wide, narrow })
    },
  })
  expect(sweep()).toEqual({ wide, narrow })
})
