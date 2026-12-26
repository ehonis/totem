import { api, getJSON } from '../api'
import type { Environment, FinanceStatus, Institution, LinkKind, Money } from './types'

export const getFinanceStatus = () => getJSON<FinanceStatus>('/api/finance/status', { stored: false })
export const getMoney = () => getJSON<Money>('/api/finance', { stored: false, deadlineMs: 45_000 })

function post<T>(action: string, body: object) {
  return api<T>(`/api/finance/${action}`, { method: 'POST', body: JSON.stringify(body) })
}

export const saveFinance = (settings: { clientId: string; secret: string; environment: Environment }) =>
  post<FinanceStatus>('settings', settings)
export const archiveLogin = (institutionId: string, archived: boolean) =>
  post<FinanceStatus>('settings', { institutionId, archived })
export const startLink = (input: { kind: LinkKind } | { institutionId: string }) =>
  post<{ id: string; url: string }>('link', input)
export const finishLink = (id: string) => post<{ pending: boolean }>('finish', { id })
export const syncFinance = () => post<{ ok: boolean; institutions: Institution[] }>('sync', {})
export const addScore = (score: number) => post('score', { score })
