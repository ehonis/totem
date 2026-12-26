// Whether Money is set up (GET /api/finance/status), which is when it is listed in the
// Overview's app row and the drawer's More. Remembered on this phone, so it is there at
// once on the next launch and checked again in view (as cliproxy/useCliproxyConfigured.ts).
import { useEffect, useState } from 'react'
import { getFinanceStatus } from '../../lib/finance/api'

const KEY = 'totem.money.configured'

function stored(): boolean {
  try { return globalThis.localStorage?.getItem(KEY) === '1' } catch { return false }
}

let known = stored()
const listeners = new Set<(v: boolean) => void>()
let asking: Promise<void> | null = null

function ask() {
  asking ??= getFinanceStatus()
    .then((r) => {
      known = Boolean(r?.configured)
      try { globalThis.localStorage?.setItem(KEY, known ? '1' : '0') } catch { /* kept in memory only */ }
      for (const fn of listeners) fn(known)
    })
    // Unreachable or refused: keep what was known.
    .catch(() => {})
    .finally(() => { asking = null })
  return asking
}

/** Re-asks whenever `active` turns true (a screen or the drawer coming into view). */
export function useMoneyConfigured(active = true): boolean {
  const [configured, setConfigured] = useState(known)
  useEffect(() => {
    listeners.add(setConfigured)
    return () => { listeners.delete(setConfigured) }
  }, [])
  useEffect(() => { if (active) void ask() }, [active])
  return configured
}
