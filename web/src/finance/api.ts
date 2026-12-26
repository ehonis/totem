import { useCallback, useEffect, useRef, useState } from 'react'
import { api, AuthError, getJSON } from '../api'
import type { FinanceStatus, Money } from './types'

const FINANCE_CHANGED = 'totem:finance-changed'
export const refreshFinance = () => window.dispatchEvent(new Event(FINANCE_CHANGED))

export const postFinance = <T = { ok: boolean }>(action: 'settings' | 'link' | 'finish' | 'sync' | 'score', body: unknown) =>
  api<T>('/api/finance/' + action, { method: 'POST', body: JSON.stringify(body) })

const getStatus = () => getJSON<FinanceStatus>('/api/finance/status', { share: true })
const getMoney = () => api<Money>('/api/finance')

// Only the status check runs at sign-in. Fetch account details on the Money page.
export function useMoneyConfigured(unlocked: boolean, onAuthError: () => void) {
  const [configured, setConfigured] = useState(false)
  useEffect(() => {
    if (!unlocked) return
    let active = true
    const refresh = () => getStatus()
      .then((status) => { if (active) setConfigured(Boolean(status.configured)) })
      .catch((e) => { if (active && e instanceof AuthError) onAuthError() })
    void refresh()
    window.addEventListener(FINANCE_CHANGED, refresh)
    return () => { active = false; window.removeEventListener(FINANCE_CHANGED, refresh) }
  }, [unlocked, onAuthError])
  return configured
}

function useFinanceData<T>(read: () => Promise<T>, onAuthError: () => void, reloadKey = 0) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const version = useRef(0)
  const reload = useCallback(async () => {
    const current = ++version.current
    try {
      const next = await read()
      if (current !== version.current) return
      setData(next)
      setError('')
    } catch (e) {
      if (current !== version.current) return
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
    }
  }, [read, onAuthError])
  useEffect(() => {
    void reload()
    window.addEventListener(FINANCE_CHANGED, reload)
    const visible = () => { if (!document.hidden) void reload() }
    document.addEventListener('visibilitychange', visible)
    const timer = window.setInterval(visible, 5 * 60_000)
    return () => {
      version.current++
      window.removeEventListener(FINANCE_CHANGED, reload)
      document.removeEventListener('visibilitychange', visible)
      window.clearInterval(timer)
    }
  }, [reload, reloadKey])
  return { data, error, reload }
}

export const useMoney = (onAuthError: () => void) => useFinanceData(getMoney, onAuthError)
export const useFinanceStatus = (onAuthError: () => void, reloadKey: number) => useFinanceData(getStatus, onAuthError, reloadKey)
