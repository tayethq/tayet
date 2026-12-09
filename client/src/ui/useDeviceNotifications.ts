import { useCallback, useEffect, useRef, useState } from 'react'
import type { Acl } from '@tayet/client'
import { useCanInstall } from './install'
import {
  asDeviceSubscription,
  browserDeviceNotificationsEnv,
  cancelLocalSubscription,
  type DeviceNotificationsEnv,
  type PermissionState,
  type PushHandle,
} from './device-notifications'
import {
  clearNotificationsPref,
  dismissNotificationsPrompt,
  loadNotificationsPref,
  notificationsPromptDismissed,
  saveNotificationsPref,
  type NotificationsPref,
} from './notifications-pref'

// "Notifications on this device" (ADR-117 dec. 6 and its addendum of 26/Nov/2026, forks F1 to F6 of PR 5b): one owner
// for the list's prompt (ADR-073 dec. 6) and for the row of "Your account". It lives in App, which mounts only in
// the live tab (ADR-065) once the session is ready.
//
// - F2, the check on opening: with the preference on, the permission granted and push here, the browser's
//   subscription (or a new one) is handed to the ACL once per page. The screen never calls the ACL when it opens.
// - F3: hidden without push here or where the install row stands in (useCanInstall); blocked when denied; on needs
//   the preference on and a subscription; "Your account" re-reads the permission and the subscription when it opens.
// - F6: an ACL registration failure keeps the preference and only cancels a subscription made in that attempt.
//   A confirmed build key mismatch triggers a deliberate replacement (PK1–PK3).

export type DeviceNotificationsStatus = 'hidden' | 'off' | 'enabling' | 'on' | 'failed' | 'blocked'

// The row of "Your account" (account-access.md §16).
export interface DeviceNotificationsRow {
  status: DeviceNotificationsStatus
  onEnable: () => void
  onDisable: () => void
  // "Your account" opened: the permission, the preference and the subscription are read again.
  onOpen: () => void
  // Back from a failure; "Your account" calls it when it closes.
  onDismissFailure: () => void
}

export interface DeviceNotifications {
  row: DeviceNotificationsRow
  // The list's prompt, while it is due.
  prompt?: { onEnable: () => void; onDismiss: () => void }
}

type Verbs = Pick<Acl, 'enableDeviceNotifications' | 'disableDeviceNotifications'>
type EnableResult = 'enabled' | 'retained' | 'failed' | 'reset'

export function useDeviceNotifications(acl: Verbs, injected?: DeviceNotificationsEnv): DeviceNotifications {
  const [env] = useState<DeviceNotificationsEnv>(() => injected ?? browserDeviceNotificationsEnv())
  const installable = useCanInstall()
  const [supported] = useState(() => env.supported())
  // Whether the worker's registration is there; undefined until read.
  const [registered, setRegistered] = useState<boolean | undefined>(undefined)
  const [permission, setPermission] = useState<PermissionState | undefined>(() => env.permission())
  const [pref, setPref] = useState<NotificationsPref>(loadNotificationsPref)
  const [subscribed, setSubscribed] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [failed, setFailed] = useState(false)
  const [dismissed, setDismissed] = useState(notificationsPromptDismissed)
  // Each mutation gets a new object so a pending read can tell if its result predates the mutation.
  const busy = useRef({ active: false })
  const checked = useRef(false)

  const pushHere = supported && registered === true && !installable

  const handle = useCallback(async (): Promise<PushHandle | undefined> => {
    try {
      return await env.registration()
    } catch {
      return undefined
    }
  }, [env])

  const turnOn = useCallback(
    async (h: PushHandle | undefined): Promise<EnableResult> => {
      if (!h) return 'failed'
      const existing = await h.current().catch(() => null)
      let retained = existing
      const savedKey = existing?.options?.applicationServerKey
      if (existing && savedKey != null) {
        const bytes = new Uint8Array(savedKey)
        const buildKey = h.applicationServerKey
        if (bytes.length !== buildKey.length || bytes.some((byte, index) => byte !== buildKey[index])) {
          // Binding the old subscription gives this session the key that disable needs.
          try {
            await acl.enableDeviceNotifications(asDeviceSubscription(existing))
            await acl.disableDeviceNotifications()
          } catch {
            // Server removal is best-effort.
          }
          const cancelled = await existing.unsubscribe().catch(() => false)
          if (!cancelled && await h.current().catch(() => existing)) return 'retained'
          retained = null
        }
      }
      let sub
      try {
        sub = retained ?? await h.subscribe()
      } catch {
        if (!existing) return 'failed'
        // The browser dropped the old subscription and could not create the replacement.
        clearNotificationsPref()
        setPref(undefined)
        setFailed(false)
        return 'reset'
      }
      try {
        await acl.enableDeviceNotifications(asDeviceSubscription(sub))
        return 'enabled'
      } catch {
        if (retained) return 'retained'
        await sub.unsubscribe().catch(() => false)
        return 'failed'
      }
    },
    [acl],
  )

  // F2: once per page, when the session is ready (App mounts then). StrictMode runs the effect twice; the ref keeps
  // the ACL call to one, and a state set after the first run's cleanup is harmless.
  useEffect(() => {
    if (checked.current) return
    checked.current = true
    const opening = busy.current
    void (async () => {
      const h = supported ? await handle() : undefined
      setRegistered(h !== undefined)
      if (!h || busy.current !== opening || opening.active) return
      if (loadNotificationsPref() !== 'on' || env.permission() !== 'granted' || installable) {
        const sub = await h.current().catch(() => null)
        if (busy.current === opening) setSubscribed(sub !== null)
        return
      }
      busy.current = { active: true }
      try {
        const result = await turnOn(h)
        setSubscribed(result === 'enabled' || result === 'retained')
      } finally {
        busy.current.active = false
      }
    })()
    // Mount only: this is the opening's check, not a reaction to state.
  }, [])

  const onOpen = useCallback(() => {
    setPermission(env.permission())
    setPref(loadNotificationsPref())
    const opening = busy.current
    if (!supported || opening.active) return
    void (async () => {
      const h = await handle()
      setRegistered(h !== undefined)
      const sub = h ? await h.current().catch(() => null) : null
      if (busy.current === opening) setSubscribed(sub !== null)
    })()
  }, [env, supported, handle])

  // The row's "Turn on". The permission is asked first, still inside the click.
  const onEnable = useCallback(() => {
    if (busy.current.active) return
    busy.current = { active: true }
    setFailed(false)
    setEnabling(true)
    const current = env.permission()
    const asked = current === 'granted' ? Promise.resolve(current) : env.requestPermission()
    void (async () => {
      try {
        const granted = await asked.catch(() => env.permission())
        setPermission(granted)
        if (granted !== 'granted') return
        const result = await turnOn(await handle())
        setSubscribed(result === 'enabled' || result === 'retained')
        if (result === 'enabled') {
          saveNotificationsPref('on')
          setPref('on')
        } else if (result !== 'reset') setFailed(true)
      } finally {
        busy.current.active = false
        setEnabling(false)
      }
    })()
  }, [env, handle, turnOn])

  // F5, "Turn off": the browser's subscription goes first, then the server's, then the preference. No failure shows.
  const onDisable = useCallback(() => {
    if (busy.current.active) return
    busy.current = { active: true }
    void (async () => {
      try {
        await cancelLocalSubscription(env)
        await acl.disableDeviceNotifications().catch(() => undefined)
      } finally {
        saveNotificationsPref('off')
        setPref('off')
        setSubscribed(false)
        setFailed(false)
        busy.current.active = false
      }
    })()
  }, [env, acl])

  const onDismissFailure = useCallback(() => setFailed(false), [])

  // F4, the list's prompt: "Ativar notificações" asks the permission from the click. Granted, the preference is on
  // and, with push here, the device subscribes; without push the live tab notifies as before.
  const promptEnable = useCallback(() => {
    if (busy.current.active) return
    busy.current = { active: true }
    const asked = env.requestPermission()
    void (async () => {
      try {
        const granted = await asked.catch(() => env.permission())
        setPermission(granted)
        if (granted !== 'granted') return
        saveNotificationsPref('on')
        setPref('on')
        if (!pushHere) return
        setEnabling(true)
        setSubscribed((await turnOn(await handle())) === 'enabled')
      } finally {
        busy.current.active = false
        setEnabling(false)
      }
    })()
  }, [env, pushHere, handle, turnOn])

  const promptDismiss = useCallback(() => {
    dismissNotificationsPrompt()
    setDismissed(true)
  }, [])

  const status: DeviceNotificationsStatus = !pushHere
    ? 'hidden'
    : permission === 'denied'
      ? 'blocked'
      : enabling
        ? 'enabling'
        : failed
          ? 'failed'
          : pref === 'on' && permission === 'granted' && subscribed
            ? 'on'
            : 'off'

  // F4: the prompt comes back with the permission granted, no preference and no dismissal; never when denied.
  const due = permission !== undefined && permission !== 'denied' && pref === undefined && !dismissed

  return {
    row: { status, onEnable, onDisable, onOpen, onDismissFailure },
    prompt: due ? { onEnable: promptEnable, onDismiss: promptDismiss } : undefined,
  }
}
