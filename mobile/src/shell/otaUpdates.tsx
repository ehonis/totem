// Automatic and manual restarts share the same guards and resume marker.
import { useEffect, useRef } from 'react'
import { Alert, AppState, TextInput } from 'react-native'
import { usePathname } from 'expo-router'
import * as Updates from 'expo-updates'
import { getState as chatState } from '../lib/chat/store'
import { tappedNotificationRecently } from './push'
import { SETTLE_MS, shouldApply, shouldCheck, stillSettled } from './otaPolicy'

const holds = new Set<symbol>()

/** Keep the app from reloading into an update until the returned release is called. */
export function holdReload(): () => void {
  const key = Symbol('hold')
  holds.add(key)
  return () => { holds.delete(key) }
}

const beforeReload = new Set<() => boolean>()
/**
 * Run just before reloading into an update, to save what is still waiting on a timer (the
 * chat drafts). Returning false (it could not be saved) calls the reload off.
 */
export function onBeforeReload(fn: () => boolean): () => void {
  beforeReload.add(fn)
  return () => { beforeReload.delete(fn) }
}

let arrivedAt = 0
/** Something opened a screen of its own as the app came back (a quick action): no reload now. */
export function noteArrival() { arrivedAt = Date.now() }

// Where to pick up after a reload into an update, kept for one launch.
const RESUME_KEY = 'totem.ota.resume'
type Resume = { at: number; path: string; chatId: string | null }

function takeResume(): Resume | null {
  try {
    const raw = localStorage.getItem(RESUME_KEY)
    if (!raw) return null
    localStorage.removeItem(RESUME_KEY)
    const r = JSON.parse(raw) as Resume
    return Date.now() - r.at < 120_000 ? r : null
  } catch { return null }
}

let resume: Resume | null | undefined
/** Where the reload before this launch left him; null on any other launch. Read after mount. */
export function resumedFromUpdate(): Resume | null {
  if (resume === undefined) resume = takeResume()
  return resume
}

let resumeTaken = false
/** The layout takes the resume once; a later remount (signing in again) lands as usual. */
export function takeResumedFromUpdate(): Resume | null {
  if (resumeTaken) return null
  resumeTaken = true
  return resumedFromUpdate()
}

let manualCheck: (() => Promise<void>) | undefined

export async function checkForUpdates() {
  if (manualCheck) await manualCheck()
  else Alert.alert('Updates are unavailable in this build.')
}

/** Mounted once in the signed-in app; draws nothing, so its re-renders stay here. */
export function OtaUpdates() {
  const { isUpdatePending, isChecking, isDownloading } = Updates.useUpdates()
  const path = usePathname()
  const state = useRef({ pending: false, busy: false, path: '/', leftAt: 0, lastCheckAt: Date.now() })
  state.current.pending ||= isUpdatePending
  state.current.busy = isChecking || isDownloading
  state.current.path = path

  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return
    let settle: ReturnType<typeof setTimeout> | undefined
    let checking = false
    let disposed = false
    let reloading = false
    const explainBlocked = () => Alert.alert('Update downloaded', 'Finish any edits or recordings, then tap refresh from Overview to restart.')
    const eligible = (awayMs: number, manual: boolean) => shouldApply({
      pending: state.current.pending, awayMs, manual, held: holds.size > 0, path: state.current.path,
      typing: TextInput.State.currentlyFocusedInput() != null, newChat: chatState().activeId == null,
    })
    const apply = (pathBefore: string, chatBefore: string | null, awayMs: number, promptedAt?: number) => {
      const manual = promptedAt != null
      if (disposed || reloading) return
      const s = state.current
      const chatNow = chatState().activeId
      const since = promptedAt ?? Date.now() - SETTLE_MS - 1000
      const arrived = tappedNotificationRecently(Date.now() - since) || arrivedAt > since
      if (AppState.currentState !== 'active' || !eligible(awayMs, manual) ||
          !stillSettled({ pathBefore, pathNow: s.path, chatBefore, chatNow, arrived })) {
        if (manual) explainBlocked()
        return
      }
      // Save what is waiting first; nothing saved, no reload (and no resume marker left behind).
      let saved = true
      beforeReload.forEach((fn) => { try { if (!fn()) saved = false } catch { saved = false } })
      if (!saved) {
        if (manual) Alert.alert('Couldn’t save your draft', 'Try again before restarting.')
        return
      }
      try {
        const resume: Resume = { at: Date.now(), path: s.path, chatId: s.path === '/chat' ? chatNow : null }
        localStorage.setItem(RESUME_KEY, JSON.stringify(resume))
      } catch { /* it lands on the landing page instead */ }
      reloading = true
      Updates.reloadAsync().catch(() => {
        reloading = false
        if (manual) Alert.alert('Couldn’t restart Totem', 'Try again.')
        try { localStorage.removeItem(RESUME_KEY) } catch { /* expires on its own */ }
      })
    }
    const check = async (manual: boolean) => {
      const s = state.current
      if (manual) clearTimeout(settle)
      if (checking || s.busy || reloading) {
        if (manual) Alert.alert('Already checking for updates')
        return
      }
      if (!manual && !shouldCheck({ lastCheckAt: s.lastCheckAt, now: Date.now(), busy: s.pending })) return
      checking = true
      s.lastCheckAt = Date.now()
      let failed = false
      try {
        const found = await Updates.checkForUpdateAsync()
        if (disposed) return
        if (found.isAvailable || found.isRollBackToEmbedded) {
          const result = await Updates.fetchUpdateAsync()
          if (result.isNew || result.isRollBackToEmbedded) s.pending = true
          else failed = true
        }
      } catch {
        failed = true
      } finally {
        checking = false
      }
      if (!manual || disposed || AppState.currentState !== 'active') return
      if (!s.pending) {
        Alert.alert(failed ? 'Couldn’t check for or download the update. Try again.' : 'Totem is up to date.')
        return
      }
      if (!eligible(0, true)) return explainBlocked()
      const pathBefore = s.path
      const chatBefore = chatState().activeId
      const promptedAt = Date.now()
      const message = failed ? 'Couldn’t get the latest version. Restart to use the update already downloaded?' : 'Restart Totem to apply the update?'
      Alert.alert('Update ready', message, [
        { text: 'Later', style: 'cancel' },
        { text: 'Restart', onPress: () => apply(pathBefore, chatBefore, 0, promptedAt) },
      ])
    }
    manualCheck = () => check(true)
    const sub = AppState.addEventListener('change', (next) => {
      const s = state.current
      if (next === 'background') { s.leftAt = Date.now(); clearTimeout(settle); return }
      if (next !== 'active') return
      const awayMs = s.leftAt ? Date.now() - s.leftAt : 0
      s.leftAt = 0
      if (eligible(awayMs, false)) {
        const pathBefore = s.path
        const chatBefore = chatState().activeId
        settle = setTimeout(() => apply(pathBefore, chatBefore, awayMs), SETTLE_MS)
        return
      }
      void check(false)
    })
    return () => { disposed = true; manualCheck = undefined; sub.remove(); clearTimeout(settle) }
  }, [])
  return null
}
