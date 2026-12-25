import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// The sweep of the card fidelity (CB1): each Playwright worker writes the part of its width into the run's
// output folder, which Playwright empties when the run starts, so a part never survives from an earlier run.
// Every publish goes through a temporary file and a rename: the sweep of an earlier run is overwritten, and a
// reader never sees half a file. Plain node:fs, so the unit tests run it without a browser.

export type SweepWidth = 'wide' | 'narrow'
type Hooks = { afterRead?: () => Promise<void> }

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const partOf = (parts: string, width: SweepWidth) => join(parts, `sweep-${width}.json`)

async function publish(path: string, value: unknown, tag: string): Promise<void> {
  await writeFile(`${path}.${tag}.tmp`, json(value))
  await rename(`${path}.${tag}.tmp`, path)
}

async function readPart(parts: string, width: SweepWidth): Promise<unknown> {
  const file = partOf(parts, width)
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : undefined
}

export async function finishSweep(
  { parts, folder, width, records }: { parts: string; folder: string; width: SweepWidth; records: unknown },
  hooks: Hooks = {},
): Promise<void> {
  await mkdir(parts, { recursive: true })
  await mkdir(folder, { recursive: true })
  await publish(partOf(parts, width), records, 'part')
  const sweep = join(folder, 'sweep.json')
  const other: SweepWidth = width === 'wide' ? 'narrow' : 'wide'
  const combined = async () => ({ wide: await readPart(parts, 'wide'), narrow: await readPart(parts, 'narrow') })
  if (existsSync(partOf(parts, other))) return publish(sweep, await combined(), width)
  await hooks.afterRead?.()
  await publish(sweep, { [width]: records }, width)
  // The other width may have published the combined sweep between the read and the rename above.
  if (existsSync(partOf(parts, other))) await publish(sweep, await combined(), width)
}
