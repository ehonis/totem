// The one Home store the app's Home screens share (homeStore.ts), with the real
// bridge calls, the app's foreground state and the error toast wired in.
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useFocusEffect } from 'expo-router'
import { AppState } from 'react-native'
import { AuthError } from '../../lib/api'
import { clearSecretStored, subscribeConnection, getConnection } from '../../lib/connection'
import { followHomeEvents, getHomeStatus } from '../../lib/home/api'
import { pushError } from '../../lib/toast'
import { createHomeStore } from './homeStore'

// The Overview's app row shows Home only once the bridge has said it is set up;
// remembered so the row does not jump in on every cold start.
const CONFIGURED_KEY = 'totem.home.configured'

export const homeStore = createHomeStore({
  getStatus: getHomeStatus,
  follow: followHomeEvents,
  isAuthError: (e) => e instanceof AuthError,
  onAuthError: () => { void clearSecretStored() },
  report: (message) => pushError(message),
  remember: (configured) => { try { localStorage.setItem(CONFIGURED_KEY, configured ? '1' : '') } catch { /* storage unavailable */ } },
  recall: () => { try { return localStorage.getItem(CONFIGURED_KEY) === '1' } catch { return false } },
})

AppState.addEventListener('change', (s) => homeStore.setActive(s === 'active'))

let account = `${getConnection().baseUrl}|${getConnection().secret}`
subscribeConnection(() => {
  const next = `${getConnection().baseUrl}|${getConnection().secret}`
  if (next === account) return
  account = next
  homeStore.reset()
})

/** The Home state, redrawn on every change. */
export function useHome() {
  return useSyncExternalStore(homeStore.subscribe, homeStore.get)
}

/** For a sheet over the house: holds the live stream open while it is mounted. */
export function useHomeLive() {
  useEffect(() => homeStore.retain(), [])
  return useHome()
}

/**
 * For the Home page, a drawer screen that stays mounted on every other page: holds
 * the stream only while it is the page in view (as Fleet polls only while focused).
 */
export function useHomeFocused() {
  useFocusEffect(useCallback(() => homeStore.retain(), []))
  return useHome()
}

const selectConfigured = (v: { configured: boolean }) => v.configured
const subscribeConfigured = (listener: () => void) => homeStore.subscribeTo(selectConfigured, listener)
const getConfigured = () => homeStore.get().configured

/** Whether Home Assistant is set up, redrawn only when that changes (not on every light). */
export function useHomeConfigured() {
  return useSyncExternalStore(subscribeConfigured, getConfigured)
}
