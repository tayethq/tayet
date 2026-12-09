// The browser's Push API in the push E2E (ADR-117; PR 5b of the push track). Both are init scripts: they run in
// every page of a context, before the app, and replace methods of the PushManager prototype.
//
// The Playwright context is off the record, where Chrome refuses `pushManager.subscribe` and writes its own console
// error about it (Phase 0 of PR 5b; seen in the console ledger in round 2). The app's opening check subscribes when the
// device preference is on and the permission granted, so every context that grants notifications needs one of these.

// A context whose push subscription is not the subject: `subscribe` refuses as a browser without push service would
// (the app keeps the row off, F2), quietly, and there is never a subscription.
export function refusePushSubscription(): void {
  const proto = (window as unknown as { PushManager?: { prototype: Record<string, unknown> } }).PushManager?.prototype
  if (!proto) return
  proto['subscribe'] = async () => {
    throw new DOMException('Registration failed - no push service in this run', 'AbortError')
  }
  proto['getSubscription'] = async () => null
}

// A fabricated subscription (notifications-row.push.spec.ts): keys of the browser's shape and an endpoint the spec
// chooses (test/support/push-subscription.ts). It lives in the page's storage, so it survives a reload as a real one.
export const FAKE_PUSH_FLAG = '__e2e_push_subscribed'
export const FAKE_PUSH_NEXT = '__e2e_push_next'
type FakePushPayload = { endpoint: string; keys: { p256dh: string; auth: string } }
export interface FakePushRecord extends FakePushPayload {
  userVisibleOnly: boolean
  key: number[] | null
}

export function fakePushManager(sub: FakePushPayload): void {
  const proto = (window as unknown as { PushManager?: { prototype: Record<string, unknown> } }).PushManager?.prototype
  if (!proto) return
  const flag = '__e2e_push_subscribed'
  const next = '__e2e_push_next'
  const read = (): FakePushRecord | null => {
    const stored = localStorage.getItem(flag)
    return stored === null ? null : JSON.parse(stored) as FakePushRecord
  }
  const make = (record: FakePushRecord) => ({
    endpoint: record.endpoint,
    expirationTime: null,
    options: {
      userVisibleOnly: record.userVisibleOnly,
      applicationServerKey: record.key === null ? null : Uint8Array.from(record.key).buffer,
    },
    getKey: () => null,
    toJSON: () => ({ endpoint: record.endpoint, expirationTime: null, keys: record.keys }),
    unsubscribe: async () => {
      localStorage.removeItem(flag)
      return true
    },
  })
  proto['subscribe'] = async (options?: { userVisibleOnly?: boolean; applicationServerKey?: BufferSource | null }) => {
    const source = options?.applicationServerKey
    const key = source == null ? null : Array.from(ArrayBuffer.isView(source)
      ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8Array(source))
    const userVisibleOnly = options?.userVisibleOnly ?? false
    const existing = read()
    if (existing) {
      if (existing.userVisibleOnly !== userVisibleOnly || JSON.stringify(existing.key) !== JSON.stringify(key)) {
        throw new DOMException('Subscription options differ', 'InvalidStateError')
      }
      return make(existing)
    }
    const override = sessionStorage.getItem(next)
    const payload = override === null ? sub : JSON.parse(override) as FakePushPayload
    const record = { ...payload, userVisibleOnly, key }
    localStorage.setItem(flag, JSON.stringify(record))
    sessionStorage.removeItem(next)
    return make(record)
  }
  proto['getSubscription'] = async () => {
    const record = read()
    return record === null ? null : make(record)
  }
}
