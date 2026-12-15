import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type FDBDatabase from 'node-indexeddb/lib/FDBDatabase'
import type FDBFactory from 'node-indexeddb/lib/FDBFactory'
import type FDBTransaction from 'node-indexeddb/lib/FDBTransaction'
import { installIdbPrune, readInstalledIdbVersion } from '../../src/idb-prune.ts'

const WRITES = 5_000
const MAX_TRANSACTIONS = 4
const STORE = 'records'
const LOG = vi.fn()

const originalCwd = process.cwd()
let dir: string | undefined
let dbManager: (typeof import('node-indexeddb/dbManager'))['default'] | undefined
let IDBDatabase: { prototype: { transaction: unknown } }
let indexedDB: FDBFactory

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agent-idb-prune-'))
  // Vitest usa forks por padrão. O singleton resolve o cwd no primeiro import.
  process.chdir(dir)
  dbManager = (await import('node-indexeddb/dbManager')).default
  await dbManager.loadCache()
  await import('node-indexeddb/auto')
  const idb = await import('node-indexeddb')
  IDBDatabase = idb.IDBDatabase as typeof FDBDatabase
  indexedDB = idb.indexedDB as FDBFactory
  expect(globalThis).toHaveProperty('IDBDatabase', IDBDatabase)
})

afterAll(async () => {
  try {
    await dbManager?.flushWrites()
  } finally {
    process.chdir(originalCwd)
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

function openDatabase(name: string): Promise<FDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      const db = request.result as FDBDatabase
      db.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result as FDBDatabase)
    request.onerror = () => reject(new Error('Falha ao abrir o banco', { cause: request.error }))
  })
}

function writeRecord(tx: FDBTransaction, index: number, abort: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => (abort ? reject(new Error('Transação deveria abortar')) : resolve())
    tx.onabort = () => (abort ? resolve() : reject(new Error('Transação abortou', { cause: tx.error })))
    tx.objectStore(STORE).put({ index }, index)
    if (abort) tx.abort()
  })
}

it('lê a versão do pacote instalado', () => {
  expect(readInstalledIdbVersion()).toBe('6.0.3')
})

it('recusa outra versão sem alterar o método do protótipo', () => {
  const original = IDBDatabase.prototype.transaction
  const result = installIdbPrune({ IDBDatabase, installedVersion: '6.0.4', log: LOG })
  expect(result).toEqual({ ok: false, installed: '6.0.4', expected: '6.0.3' })
  expect(IDBDatabase.prototype.transaction).toBe(original)
})

it('instala uma vez e emite um único log', () => {
  const original = IDBDatabase.prototype.transaction
  const options = { IDBDatabase, installedVersion: readInstalledIdbVersion(), log: LOG }
  LOG.mockClear()
  expect(installIdbPrune(options)).toMatchObject({ ok: true })
  const wrapped = IDBDatabase.prototype.transaction
  expect(wrapped).not.toBe(original)
  expect(installIdbPrune(options)).toMatchObject({ ok: true })
  expect(IDBDatabase.prototype.transaction).toBe(wrapped)
  expect(LOG.mock.calls).toEqual([[{ evt: 'idb-prune installed', version: '6.0.3' }]])
})

it.each([
  { name: 'completas', abortEveryTenth: false },
  { name: 'com abortos', abortEveryTenth: true },
])('mantém a fila limitada em 5.000 transações $name', async ({ name, abortEveryTenth }) => {
  expect(installIdbPrune({ IDBDatabase, installedVersion: readInstalledIdbVersion(), log: LOG }))
    .toMatchObject({ ok: true })
  const db = await openDatabase(name)
  const { transactions } = db._rawDatabase
  try {
    for (let index = 1; index <= WRITES; index++) {
      const tx = db.transaction(STORE, 'readwrite')
      await writeRecord(tx, index, abortEveryTenth && index % 10 === 0)
      expect(db._rawDatabase.transactions).toBe(transactions)
      expect(transactions.length).toBeLessThanOrEqual(MAX_TRANSACTIONS)
    }

    if (!abortEveryTenth) {
      const tx = db.transaction(STORE)
      const records = await new Promise<unknown>((resolve, reject) => {
        const request = tx.objectStore(STORE).getAll()
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(new Error('Falha na leitura dos registros', { cause: tx.error }))
      })
      expect(records).toEqual(Array.from({ length: WRITES }, (_, i) => ({ index: i + 1 })))
    }
  } finally {
    db.close()
  }
}, 30_000)
