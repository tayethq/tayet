// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClientEvent, createClient, SyncState } from 'matrix-js-sdk'
import { HttpApiEvent } from 'matrix-js-sdk/lib/http-api/index'

// Sign-out teardown order: the sync loop stops first and the teardown waits for it (and for the recovery
// pass in flight) under ONE bound, before stopClient() closes the crypto. No network: only createClient is
// mocked, in the idiom of session-lost-signal.test.ts.
vi.mock('matrix-js-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('matrix-js-sdk')>()
  return { ...actual, createClient: vi.fn() }
})

import { MatrixGateway, REVOKE_BOUND_MS } from '../src/acl/internal/matrix-client'
import { CRYPTO_MANAGERS } from '../src/acl/internal/sync-stop'
import { RecoveryRunner, type RecoveryOutcome } from '../src/acl/internal/key-recovery'
import type { AclTelemetry, OpaqueSession } from '../src/acl'

const noopTelemetry: AclTelemetry = { untranslated: () => {} }
const SESSION = 'legacy-token' as unknown as OpaqueSession
class SentinelError extends Error {}

// A connected client whose sync loop is in `state`. `stopEmits` decides what syncApi.stop() leads to:
// 'later' emits Stopped on a later task (the loop finishing the response in hand), 'never' emits nothing.
// `loop` sets where the loop is at the stop: 'request' (running, awaiting or processing a /sync), 'left'
// (it had stopped on its own, running already false) or 'keepalive' (parked on the connection check).
type LoopAt = 'request' | 'left' | 'keepalive'
// The five crypto managers stop right after the sync loop, in RustCrypto.stop()'s order.
const CRYPTO = CRYPTO_MANAGERS.map((name) => `${name}.stop`)
function makeClient(state: SyncState | null, stopEmits: 'later' | 'never', loop: LoopAt = 'request') {
  const log: string[] = []
  const em = new EventEmitter()
  const crypto = {
    getOwnDeviceKeys: vi.fn().mockResolvedValue({ ed25519: 'K', curve25519: 'C' }),
    checkKeyBackupAndEnable: vi.fn(async () => {
      log.push('checkKeyBackupAndEnable')
      return null
    }),
    ...Object.fromEntries(CRYPTO_MANAGERS.map((name) => [name, { stop: vi.fn(() => log.push(`${name}.stop`)) }])),
  }
  const client = Object.assign(em, {
    initRustCrypto: vi.fn().mockResolvedValue(undefined),
    clearStores: vi.fn().mockResolvedValue(undefined),
    startClient: vi.fn().mockRejectedValue(new SentinelError('past-wire')),
    getRooms: vi.fn(() => []),
    getCrypto: vi.fn(() => crypto),
    downloadKeysForUsers: vi.fn().mockResolvedValue({ device_keys: {}, failures: {} }),
    getSyncState: vi.fn(() => state),
    syncApi: {
      running: loop !== 'left',
      connectionReturnedResolvers: loop === 'keepalive' ? { promise: new Promise<boolean>(() => {}) } : undefined,
      stop: vi.fn(() => {
        log.push('syncApi.stop')
        if (stopEmits === 'later') {
          setTimeout(() => {
            log.push('Stopped')
            em.emit(ClientEvent.Sync, SyncState.Stopped, state)
          }, 50)
        }
      }),
    },
    stopClient: vi.fn(() => log.push('stopClient')),
  })
  return { client, log }
}

async function connected(state: SyncState | null, stopEmits: 'later' | 'never', loop: LoopAt = 'request') {
  const { client, log } = makeClient(state, stopEmits, loop)
  vi.mocked(createClient)
    .mockReturnValueOnce({
      whoami: vi.fn().mockResolvedValue({ user_id: '@alice:x.local', device_id: 'DEVICE' }),
      clearStores: vi.fn().mockResolvedValue(undefined),
    } as never)
    .mockReturnValueOnce(client as never)
  const gw = new MatrixGateway({ mode: 'strict', telemetry: noopTelemetry, serverUrl: 'http://x', onSessionLost: vi.fn() })
  await expect(gw.connect(SESSION)).rejects.toBeInstanceOf(SentinelError)
  return { gw, client, log }
}

// The pass the gateway runs in the background, replaced by one the test holds open.
function holdRecovery(gw: MatrixGateway) {
  let release!: (v: RecoveryOutcome) => void
  let cancelled: (() => boolean) | undefined
  const runner = new RecoveryRunner((_n, c) => {
    cancelled = c
    return new Promise<RecoveryOutcome>((resolve) => (release = resolve))
  })
  ;(gw as unknown as { recoveryRunner: RecoveryRunner }).recoveryRunner = runner
  runner.start()
  return { release: (v: RecoveryOutcome) => release(v), cancelled: () => cancelled?.() }
}

beforeEach(() => vi.mocked(createClient).mockReset())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('disconnect: the sync loop stops before the crypto closes', () => {
  it('syncApi.stop() first; stopClient() only after SyncState.Stopped', async () => {
    const { gw, client, log } = await connected(SyncState.Syncing, 'later')
    const listeners = client.listenerCount(ClientEvent.Sync)
    await gw.disconnect()
    expect(log).toEqual(['syncApi.stop', ...CRYPTO, 'Stopped', 'checkKeyBackupAndEnable', 'stopClient'])
    expect(client.listenerCount(ClientEvent.Sync)).toBeLessThanOrEqual(listeners)
  })

  it('a loop that never ran, or had stopped, is not waited for', async () => {
    for (const state of [null, SyncState.Stopped]) {
      const { gw, log } = await connected(state, 'never')
      vi.useFakeTimers()
      const done = gw.disconnect()
      await vi.advanceTimersByTimeAsync(0)
      await done
      vi.useRealTimers()
      expect(log).toEqual(['syncApi.stop', ...CRYPTO, 'checkKeyBackupAndEnable', 'stopClient'])
    }
  })

  it('a loop that never reports Stopped: the bound runs out and the teardown goes on', async () => {
    const { gw, client, log } = await connected(SyncState.Reconnecting, 'never')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = client.listenerCount(ClientEvent.Sync)
    vi.useFakeTimers()
    const done = gw.disconnect()
    await vi.advanceTimersByTimeAsync(REVOKE_BOUND_MS - 1)
    expect(client.stopClient).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(log).toEqual(['syncApi.stop', ...CRYPTO, 'checkKeyBackupAndEnable', 'stopClient'])
    expect(warn).toHaveBeenCalledWith('[acl] teardown drain timed out')
    // The temporary listener left with the bound.
    expect(client.listenerCount(ClientEvent.Sync)).toBeLessThan(before + 1)
  })

  it('lost session: same order, and still no key-backup request', async () => {
    const { gw, client, log } = await connected(SyncState.Syncing, 'later')
    client.emit(HttpApiEvent.SessionLoggedOut, new Error('dead'))
    await gw.disconnect()
    expect(log).toEqual(['syncApi.stop', ...CRYPTO, 'Stopped', 'stopClient'])
  })
})

describe('disconnect: the wait is only for a loop that may be processing a response', () => {
  // Resolves the teardown on fake timers without letting any of them run: a teardown that waits stays open.
  async function settlesAtOnce(done: Promise<void>) {
    let settled = false
    void done.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    return settled
  }

  it('a loop that had left on its own (running false, as after M_UNKNOWN_TOKEN): no wait', async () => {
    const { gw, log } = await connected(SyncState.Error, 'never', 'left')
    vi.useFakeTimers()
    expect(await settlesAtOnce(gw.disconnect())).toBe(true)
    expect(log).toEqual(['syncApi.stop', ...CRYPTO, 'checkKeyBackupAndEnable', 'stopClient'])
  })

  it('a loop parked in the keepalive: no wait, on a plain sign-out and on a lost session', async () => {
    for (const lost of [false, true]) {
      const { gw, client, log } = await connected(SyncState.Reconnecting, 'never', 'keepalive')
      if (lost) client.emit(HttpApiEvent.SessionLoggedOut, new Error('dead'))
      vi.useFakeTimers()
      expect(await settlesAtOnce(gw.disconnect())).toBe(true)
      vi.useRealTimers()
      expect(log).toEqual(lost ? ['syncApi.stop', ...CRYPTO, 'stopClient'] : ['syncApi.stop', ...CRYPTO, 'checkKeyBackupAndEnable', 'stopClient'])
    }
  })

  it('a loop in a request waits for Stopped; the five crypto managers stop before the wait', async () => {
    for (const lost of [false, true]) {
      const { gw, client, log } = await connected(SyncState.Syncing, 'later')
      if (lost) client.emit(HttpApiEvent.SessionLoggedOut, new Error('dead'))
      const done = gw.disconnect()
      await new Promise((r) => setTimeout(r, 10))
      expect(log).toEqual(['syncApi.stop', ...CRYPTO])
      expect(client.stopClient).not.toHaveBeenCalled()
      await done
      expect(log).toEqual(
        lost
          ? ['syncApi.stop', ...CRYPTO, 'Stopped', 'stopClient']
          : ['syncApi.stop', ...CRYPTO, 'Stopped', 'checkKeyBackupAndEnable', 'stopClient'],
      )
    }
  })
})

describe('disconnect: the recovery pass in flight', () => {
  it('is cancelled, and the crypto closes only once it has stopped', async () => {
    const { gw, client, log } = await connected(null, 'never')
    const pass = holdRecovery(gw)
    const done = gw.disconnect()
    await new Promise((r) => setTimeout(r, 20))
    expect(pass.cancelled()).toBe(true)
    expect(client.stopClient).not.toHaveBeenCalled()
    pass.release('retry')
    await done
    expect(log.at(-1)).toBe('stopClient')
  })

  it('a pass that does not stop within the bound: the teardown goes on (one bound for everything)', async () => {
    const { gw, client } = await connected(SyncState.Syncing, 'never')
    const pass = holdRecovery(gw)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const t0 = Date.now()
    const done = gw.disconnect()
    await vi.advanceTimersByTimeAsync(REVOKE_BOUND_MS)
    await done
    expect(Date.now() - t0).toBe(REVOKE_BOUND_MS) // one bound, not one per wait
    expect(client.stopClient).toHaveBeenCalledTimes(1)
    pass.release('retry')
  })
})
