// Money's Hide balances, one setting on this phone for every page that shows an amount
// (web/src/finance/privacy.ts).
import { useSyncExternalStore } from 'react'

const KEY = 'totem_money_hidden'
const listeners = new Set<() => void>()

export const balancesHidden = () => { try { return localStorage.getItem(KEY) === '1' } catch { return false } }
export function hideBalances(hide: boolean) {
  localStorage.setItem(KEY, hide ? '1' : '0')
  for (const changed of listeners) changed()
}
export function onHideBalances(changed: () => void) {
  listeners.add(changed)
  return () => { listeners.delete(changed) }
}

export const useHideBalances = () => [useSyncExternalStore(onHideBalances, balancesHidden, balancesHidden), hideBalances] as const
