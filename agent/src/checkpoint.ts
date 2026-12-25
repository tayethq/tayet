// The agent's liveness checkpoint: the bound of the catch-up search after downtime. Sessions
// born during the downtime have their first event AFTER the last instant the agent was alive,
// so paginating /messages backwards to the checkpoint finds the birth of any pending session
// (Synapse drains the to_device queue on its own, even on an initial sync).
//
// Written via tmp+rename in the SAME directory (POSIX rename atomicity): a SIGKILL in the
// middle of the write leaves the previous checkpoint intact, never a torn JSON.
// Corrupted/missing reads as null: the caller degrades to a search bounded by pages.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface Checkpoint {
  lastAliveTs: number
}

export async function readCheckpoint(file: string): Promise<Checkpoint | null> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as { lastAliveTs?: unknown }
    if (typeof parsed.lastAliveTs !== 'number' || !Number.isFinite(parsed.lastAliveTs)) return null
    return { lastAliveTs: parsed.lastAliveTs }
  } catch {
    return null
  }
}

export async function writeCheckpoint(file: string, checkpoint: Checkpoint): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.${Date.now()}-${process.pid}.checkpoint.tmp`)
  await writeFile(tmp, JSON.stringify(checkpoint))
  await rename(tmp, file)
}
