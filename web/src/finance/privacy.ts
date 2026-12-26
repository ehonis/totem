import { useSyncExternalStore } from 'react'

const KEY = 'totem_money_hidden'
const CHANGED = 'totem:money-hidden'

const read = () => localStorage.getItem(KEY) === '1'
function subscribe(changed: () => void) {
  // `storage` is another window's press.
  window.addEventListener(CHANGED, changed)
  window.addEventListener('storage', changed)
  return () => { window.removeEventListener(CHANGED, changed); window.removeEventListener('storage', changed) }
}

/** Money's Hide balances, one setting for every page that shows an amount. */
export function useHideBalances() {
  const hidden = useSyncExternalStore(subscribe, read)
  const set = (hide: boolean) => { localStorage.setItem(KEY, hide ? '1' : '0'); window.dispatchEvent(new Event(CHANGED)) }
  return [hidden, set] as const
}
