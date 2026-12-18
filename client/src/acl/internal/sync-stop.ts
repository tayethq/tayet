// Stops the SDK's sync loop ahead of the rest of the teardown, and says when it has actually stopped.
//
// matrix-js-sdk 41.6.0: MatrixClient.stopClient() closes the crypto machine (cryptoBackend.stop()) BEFORE it
// stops the sync loop (syncApi.stop()), and SyncApi.stop() only flips `running` and aborts the request in
// flight — a response whose processing has already started goes on. If the machine closes in between, the
// processing's next crypto call (receiveSyncChanges) runs against a freed machine: "null pointer passed to
// rust". Stopping the loop first, and waiting for SyncState.Stopped (emitted once the loop has left, after
// the response in hand is processed or the aborted request rejects), closes that window.
//
// The wait is only for a loop that may be processing a response. It is skipped when, at the moment of the
// stop, the loop is not in that position (41.6.0):
//  - it had already left on its own (`running` false before our stop): on M_UNKNOWN_TOKEN, shouldAbortSync()
//    stops it and emits SyncState.Error, never Stopped;
//  - it is parked in the keepalive (`connectionReturnedResolvers` pending): SyncApi.stop() clears the timer
//    but does not reject that promise, so Stopped would only come with the next keepalive poke, if ever.
//
// The crypto's own request loops stop together with the sync loop, before the wait: the five managers that
// RustCrypto.stop() (41.6.0) stops ahead of olmMachine.close() — keyClaimManager, backupManager,
// outgoingRequestsManager, perSessionBackupDownloader and dehydratedDeviceManager. The key-backup upload
// loop, for one, sends its PUT on its own, outside the outgoing-request loop, and checks its flag before
// each request. So no crypto request goes out while the teardown waits, on a plain sign-out as on a lost
// session. Each stop() only sets a flag, drops listeners or clears a timer, and none touches the machine;
// RustCrypto.stop() calls them again later, harmlessly, and still closes the machine (its own `stopped`
// guard is not set here).
//
// `syncApi` (with `running` and `connectionReturnedResolvers`) is a protected field of MatrixClient in
// 41.6.0, and the five managers are private fields of RustCrypto; none is exported API. A unit test
// (sync-stop.test.ts) fails if the installed SDK no longer has them. Without them this goes on without
// waiting, or without stopping that manager early — the old order, nothing worse. No request is made here.

import { ClientEvent, SyncState, type MatrixClient } from 'matrix-js-sdk'

export interface SyncLoopStop {
  // Settles once the loop has stopped (already settled when it was not processing a response).
  readonly stopped: Promise<void>
  // Whether the loop was in a position to be processing a response, i.e. whether `stopped` waits for it.
  readonly waits: boolean
  // Removes the temporary listener, whatever the outcome.
  dispose(): void
}

interface SyncLoop {
  stop(): void
  readonly running?: unknown
  readonly connectionReturnedResolvers?: unknown
}

export function syncLoopOf(client: MatrixClient): SyncLoop | undefined {
  const api = (client as unknown as { syncApi?: { stop?: unknown } }).syncApi
  return api && typeof api.stop === 'function' ? (api as SyncLoop) : undefined
}

// The crypto managers that RustCrypto.stop() stops before it closes the machine, in its order.
export const CRYPTO_MANAGERS = [
  'keyClaimManager',
  'backupManager',
  'outgoingRequestsManager',
  'perSessionBackupDownloader',
  'dehydratedDeviceManager',
] as const

export function cryptoManagersOf(client: MatrixClient): Array<{ stop(): void }> {
  const crypto = (client as unknown as { getCrypto?: () => unknown }).getCrypto?.() as
    | Record<string, { stop?: unknown } | undefined>
    | undefined
  if (!crypto) return []
  return CRYPTO_MANAGERS.map((name) => crypto[name]).filter(
    (m): m is { stop(): void } => !!m && typeof m.stop === 'function',
  )
}

function stopCryptoManagers(client: MatrixClient): void {
  for (const manager of cryptoManagersOf(client)) manager.stop()
}

const NO_WAIT: SyncLoopStop = { stopped: Promise.resolve(), waits: false, dispose: () => {} }

export function stopSyncLoop(client: MatrixClient): SyncLoopStop {
  const loop = syncLoopOf(client)
  if (!loop) {
    stopCryptoManagers(client)
    return NO_WAIT
  }
  // Read BEFORE the stop, which flips `running` and leaves the keepalive promise as it is.
  const state = client.getSyncState()
  const processing =
    state !== null &&
    state !== SyncState.Stopped &&
    loop.running === true &&
    loop.connectionReturnedResolvers == null
  // Subscribed BEFORE the stop, so no Stopped emission can slip between the two.
  let off = () => {}
  const stopped = processing
    ? new Promise<void>((resolve) => {
        const onSync = (next: SyncState) => {
          if (next !== SyncState.Stopped) return
          off()
          resolve()
        }
        client.on(ClientEvent.Sync, onSync)
        off = () => client.off(ClientEvent.Sync, onSync)
      })
    : undefined
  loop.stop()
  stopCryptoManagers(client)
  return stopped ? { stopped, waits: true, dispose: () => off() } : NO_WAIT
}
