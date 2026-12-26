import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useIsFocused } from 'expo-router'
import { ApiError, isAccountChanged } from '../../lib/api'
import type { FinanceStatus } from '../../lib/finance/types'

// Refresh the bridge's view on return, including after a trip to the browser.
// Keep the most recent successful result with an explicit warning on failure.
export function useFinance<T extends FinanceStatus>(read: () => Promise<T>, reloadKey = 0) {
  const focused = useIsFocused()
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const latest = useRef<Promise<T> | null>(null)
  const reload = useCallback(() => {
    const request = read()
    latest.current = request
    return request.then((result) => {
      if (request !== latest.current) return
      if (!Array.isArray(result?.institutions)) throw new Error()
      setData(result)
      setError('')
    }).catch((e) => {
      if (request !== latest.current || isAccountChanged(e)) return
      setError(e instanceof ApiError ? e.message : 'Could not refresh Money.')
    })
  }, [read])

  useEffect(() => {
    if (!focused) return
    void reload()
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void reload() })
    const timer = setInterval(() => { if (AppState.currentState === 'active') void reload() }, 300_000)
    return () => {
      latest.current = null
      sub.remove()
      clearInterval(timer)
    }
  }, [focused, reload, reloadKey])
  return { data, error, reload }
}
