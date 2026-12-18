import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { ClientEvent, type MatrixClient } from 'matrix-js-sdk'
import { MatrixGateway } from '../../src/acl/internal/matrix-client'
import type { AclTelemetry } from '../../src/acl'
import { HOMESERVER, synapseReachable, createRoom } from '../support/synapse'
import { freshUsers } from '../support/fresh-users'
import { killSessions } from '../support/synapse-admin'
import { until } from '../support/until'

// Sign-out from inside the processing of a /sync response.
//
// The window: a /sync response has already resolved and its processing is under way when the sign-out
// starts. If the teardown closes the crypto machine before the processing reaches the crypto calls
// (receiveSyncChanges, via processKeyCounts — called on every response), that call runs against a freed
// machine and the SDK logs "Caught /sync error … null pointer passed to rust".
//
// Provocation, deterministic (no sleep as proof): the client's own typing notice wakes its long-poll with
// data; the processing of that response starts the sign-out and then waits for the teardown's FIRST move —
// closing the crypto or stopping the sync loop — before it goes on. The SDK's own order inside stopClient
// is "crypto first"; a teardown that stops the sync loop first lets the processing finish on a live machine.

const SYNAPSE = synapseReachable()
const noopTelemetry: AclTelemetry = { untranslated: () => {} }
// The real escrow, as in the custody suites: the recovery pass settles instead of retrying against an
// unreachable relative URL.
const ESCROW = process.env.TAYET_ESCROW_URL ?? 'http://localhost:8090'
const NULL_POINTER = 'null pointer passed to rust'

type ProcessSyncResponse = (syncEventData: unknown, data: unknown) => Promise<void>
interface SyncApiInternals {
  processSyncResponse: ProcessSyncResponse
  stop(): void
}

const sdkClientOf = (gw: MatrixGateway): MatrixClient => (gw as unknown as { client: MatrixClient }).client
const syncApiOf = (client: MatrixClient): SyncApiInternals | undefined =>
  (client as unknown as { syncApi?: SyncApiInternals }).syncApi

const text = (v: unknown): string => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))

describe.skipIf(!SYNAPSE)('sign-out during an in-flight /sync response', () => {
  const names: string[] = []
  let gw: MatrixGateway | undefined
  const restores: Array<() => void> = []

  afterEach(async () => {
    await gw?.disconnect().catch(() => {})
    gw = undefined
    for (const restore of restores.splice(0).reverse()) restore()
  })
  afterAll(() => {
    for (const n of names) killSessions(n)
  })

  it('no "null pointer passed to rust" and no unhandled rejection', async () => {
    const prevEscrow = process.env.TAYET_ESCROW_URL
    process.env.TAYET_ESCROW_URL = ESCROW
    restores.push(() => {
      if (prevEscrow === undefined) delete process.env.TAYET_ESCROW_URL
      else process.env.TAYET_ESCROW_URL = prevEscrow
    })
    const [u] = await freshUsers(['np1'])
    names.push(u.name)
    const roomId = await createRoom(u.token, { name: `np1-${process.pid}-${Math.floor(Math.random() * 1e6)}` })

    gw = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: HOMESERVER })
    await gw.connect(u.token as Parameters<MatrixGateway['connect']>[0])
    const gateway = gw
    const client = sdkClientOf(gateway)
    const crypto = client.getCrypto() as unknown as { stop(): void } | undefined
    expect(crypto, 'crypto running').toBeDefined()
    await until('room joined in the sync', () => (client.getRoom(roomId) ? true : undefined))
    // The background recovery pass settles first, so the only crypto work at the sign-out is the sync's.
    let lastOutcome = ''
    await until(
      'recovery pass settled',
      async () => {
        lastOutcome = await gateway.recheckKeyRecovery()
        return lastOutcome === 'noop' ? true : undefined
      },
      { pollMs: 500, snapshot: () => lastOutcome },
    )

    // Evidence: the SDK's error log, its unexpected-sync-error event, and unhandled rejections.
    const errors: string[] = []
    const realError = console.error
    console.error = (...args: unknown[]) => {
      errors.push(args.map(text).join(' '))
      realError(...args)
    }
    restores.push(() => (console.error = realError))
    const onSyncError = (e: Error) => errors.push(`SyncUnexpectedError ${text(e)}`)
    client.on(ClientEvent.SyncUnexpectedError, onSyncError)
    restores.push(() => client.off(ClientEvent.SyncUnexpectedError, onSyncError))
    const unhandled: string[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(text(reason))
    process.on('unhandledRejection', onUnhandled)
    restores.push(() => process.off('unhandledRejection', onUnhandled))

    // The teardown's first move: whichever of crypto.stop / syncApi.stop comes first.
    const sync = syncApiOf(client)
    expect(sync, 'sync loop running').toBeDefined()
    const moves: string[] = []
    let firstMove!: () => void
    const firstMoveSeen = new Promise<void>((resolve) => (firstMove = resolve))
    const realCryptoStop = crypto!.stop.bind(crypto)
    crypto!.stop = () => {
      moves.push('crypto.stop')
      realCryptoStop()
      firstMove()
    }
    const realSyncStop = sync!.stop.bind(sync)
    sync!.stop = () => {
      moves.push('sync.stop')
      realSyncStop()
      firstMove()
    }

    // Armed for ONE response: the sign-out starts inside its processing.
    const realProcess = sync!.processSyncResponse.bind(sync)
    let signingOut: Promise<void> | undefined
    let processed: Promise<void> | undefined
    sync!.processSyncResponse = async (syncEventData, data) => {
      if (signingOut) return realProcess(syncEventData, data)
      signingOut = gateway.signOut()
      await firstMoveSeen
      processed = realProcess(syncEventData, data)
      return processed
    }

    await client.sendTyping(roomId, true, 5_000)
    await until('sign-out started inside a /sync response', () => (signingOut ? true : undefined))
    await signingOut
    gw = undefined
    await until('the armed response processed', () => (processed ? true : undefined))
    await processed!.catch(() => {})
    // One macrotask: lets a rejection nobody handled reach the process hook.
    await new Promise((resolve) => setTimeout(resolve, 0))

    console.info(`[np1] teardown moves: ${moves.join(' → ')}`)
    expect(errors.filter((e) => e.includes(NULL_POINTER))).toEqual([])
    expect(unhandled).toEqual([])
  }, 240_000)
})

describe('sign-out during an in-flight /sync response (availability)', () => {
  it(SYNAPSE ? 'stack reachable' : 'stack down — skipped', () => {
    expect(typeof SYNAPSE).toBe('boolean')
  })
})
