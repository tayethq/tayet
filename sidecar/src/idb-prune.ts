import { readFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'

const EXPECTED = '6.0.3'
const installedPrototypes = new WeakSet<object>()

interface PrunableDatabase {
  _rawDatabase: { transactions: { _state: string }[] }
  transaction: (this: PrunableDatabase, ...args: unknown[]) => unknown
}

export function readInstalledIdbVersion(): string {
  // The manifest is outside the package's exports map.
  const manifest = findPackageJSON('node-indexeddb', import.meta.url)
  if (manifest === undefined) throw new Error('node-indexeddb package manifest not found')
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }
  if (typeof version !== 'string') throw new Error('Cannot read node-indexeddb package version')
  return version
}

export function installIdbPrune({ IDBDatabase, installedVersion, log }: {
  IDBDatabase: unknown
  installedVersion: string
  log: (line: Record<string, unknown>) => void
}): { ok: true } | { ok: false; installed: string; expected: string } {
  if (installedVersion !== EXPECTED) {
    return { ok: false, installed: installedVersion, expected: EXPECTED }
  }

  // This version never removes finished transactions. The version check guards access
  // to the private fields _rawDatabase.transactions and _state. The upstream repository
  // tylerweitzman/node-indexeddb has issues disabled, so there is no upstream report.
  const { prototype } = IDBDatabase as { prototype: PrunableDatabase }
  if (installedPrototypes.has(prototype)) return { ok: true }

  const transaction = prototype.transaction
  prototype.transaction = function (...args) {
    const { transactions } = this._rawDatabase
    let write = 0
    for (const entry of transactions) {
      if (entry._state !== 'finished') transactions[write++] = entry
    }
    transactions.length = write
    return transaction.apply(this, args)
  }
  installedPrototypes.add(prototype)
  log({ evt: 'idb-prune installed', version: installedVersion })
  return { ok: true }
}
