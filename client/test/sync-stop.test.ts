import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient, type MatrixClient } from 'matrix-js-sdk'
import { CRYPTO_MANAGERS, cryptoManagersOf, stopSyncLoop, syncLoopOf } from '../src/acl/internal/sync-stop'

// Guard for the SDK internals the sign-out teardown relies on, pinned to matrix-js-sdk 41.6.0: MatrixClient's
// protected `syncApi` with stop(), `running` and `connectionReturnedResolvers`, and RustCrypto's five private
// managers (keyClaimManager, backupManager, outgoingRequestsManager, perSessionBackupDownloader,
// dehydratedDeviceManager) with stop(), which leave the machine open for stopClient() to close. An SDK upgrade that renames or drops one fails here, not as a silent
// return of the old order (crypto closed while a /sync response is still being processed) or of a wait that
// lasts the whole bound. No network: /versions is answered locally, every other request hangs until aborted
// (or, in the keepalive case, fails as a connection error would).

const hang = (init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  })

const urlOf = (input: Parameters<typeof fetch>[0]) =>
  (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).split('?')[0]!

const versions = () => Promise.resolve(new Response(JSON.stringify({ versions: ['v1.11'] }), { status: 200 }))

function offlineFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  return urlOf(input).endsWith('/_matrix/client/versions') ? versions() : hang(init)
}

// Every request but /versions fails at once, as with no connection: the sync start goes into the keepalive.
function unreachableFetch(input: Parameters<typeof fetch>[0]): Promise<Response> {
  return urlOf(input).endsWith('/_matrix/client/versions') ? versions() : Promise.reject(new TypeError('fetch failed'))
}

const makeClient = (fetchFn: typeof fetch) =>
  createClient({
    baseUrl: 'http://127.0.0.1:9',
    accessToken: 'unused',
    userId: '@guard:test.local',
    deviceId: 'GUARD',
    fetchFn,
  })

describe('SDK guard: the running client exposes its sync loop', () => {
  let client: MatrixClient | undefined
  afterEach(() => {
    client?.stopClient()
    client = undefined
    vi.restoreAllMocks()
  })

  it('syncApi.stop is a function on a started matrix-js-sdk client', async () => {
    client = makeClient(offlineFetch as typeof fetch)
    expect(syncLoopOf(client), 'before startClient there is no sync loop').toBeUndefined()
    await client.startClient()
    expect(
      syncLoopOf(client),
      'the installed matrix-js-sdk client no longer has `syncApi.stop()`: the sign-out teardown can no ' +
        'longer stop the sync loop before the crypto closes. Re-check src/acl/internal/sync-stop.ts against ' +
        'the SDK (MatrixClient.stopClient order, SyncApi.stop, SyncState.Stopped).',
    ).toBeDefined()
    expect(
      syncLoopOf(client)!.running,
      'the installed matrix-js-sdk SyncApi no longer has a boolean `running`: the sign-out teardown can no ' +
        'longer tell a loop that left on its own from one processing a response. Re-check sync-stop.ts.',
    ).toBe(true)
  })

  it('a sync loop parked in the keepalive holds `connectionReturnedResolvers`', async () => {
    client = makeClient(unreachableFetch as typeof fetch)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await client.startClient()
    await vi.waitFor(() => expect(syncLoopOf(client!)?.connectionReturnedResolvers).toBeDefined(), { timeout: 2000 })
    expect(
      (syncLoopOf(client)!.connectionReturnedResolvers as { promise?: unknown }).promise,
      'the installed matrix-js-sdk SyncApi no longer keeps the keepalive promise in ' +
        '`connectionReturnedResolvers`: the sign-out teardown would wait the whole bound on a loop in the ' +
        'keepalive. Re-check sync-stop.ts (SyncApi.startKeepAlives / stop).',
    ).toBeInstanceOf(Promise)
  })

  it('the rust crypto exposes the five managers with stop()', async () => {
    client = makeClient(offlineFetch as typeof fetch)
    expect(cryptoManagersOf(client), 'no crypto before initRustCrypto').toEqual([])
    await client.initRustCrypto({ useIndexedDB: false })
    const crypto = client.getCrypto() as unknown as Record<string, { stop?: unknown } | undefined>
    for (const name of CRYPTO_MANAGERS) {
      expect(
        typeof crypto[name]?.stop,
        `the installed matrix-js-sdk RustCrypto no longer has \`${name}.stop()\`: crypto requests could go ` +
          'out while the sign-out teardown waits. Re-check sync-stop.ts against RustCrypto.stop().',
      ).toBe('function')
    }
    expect(cryptoManagersOf(client)).toHaveLength(CRYPTO_MANAGERS.length)
  })

  it('stopping the five early leaves the machine open, and stopClient() still closes it', async () => {
    client = makeClient(offlineFetch as typeof fetch)
    await client.initRustCrypto({ useIndexedDB: false })
    const crypto = client.getCrypto() as unknown as Record<string, { stop(): void }> & {
      olmMachine: { close(): void }
    }
    const stops = CRYPTO_MANAGERS.map((name) => vi.spyOn(crypto[name]!, 'stop'))
    const close = vi.spyOn(crypto.olmMachine, 'close')
    // No sync loop yet: stopSyncLoop() only stops the crypto managers.
    expect(stopSyncLoop(client).waits).toBe(false)
    for (const stop of stops) expect(stop).toHaveBeenCalledTimes(1)
    expect(close, 'an early manager stop must not close the machine').not.toHaveBeenCalled()
    client.stopClient()
    expect(
      close,
      'RustCrypto.stop() no longer closes the machine after the managers were stopped early: the sign-out ' +
        'would leave the crypto store open. Re-check sync-stop.ts against RustCrypto.stop().',
    ).toHaveBeenCalledTimes(1)
    for (const stop of stops) expect(stop).toHaveBeenCalledTimes(2)
    client = undefined
  })
})
