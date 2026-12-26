// The habits payload, held once for the tab and every sheet it opens. On the web
// the dialogs were children of HabitsView and shared its state; here they are
// their own routes, so the payload lives in a tiny external store instead. Every
// bridge mutation answers with the whole payload, so a write is "send, swap in".
import { useSyncExternalStore } from 'react'
import { AuthError, clearSecret, dayEditors, getHabitShares, getHabits, isAccountChanged, peekHabits } from '../../lib/api'
import type { SharesPayload } from '../../lib/habits/shares'
import { pushToast } from '../../lib/toast'
import type { HabitsPayload } from './logic'
import { rememberSiblingApps } from '../../lib/siblingApps'

let data: HabitsPayload | null = null
let loading = false
/** Why the last load failed, until one succeeds; the page shows it with a Retry. */
let error = ''
/**
 * Taps still on their way to the bridge, `habitId:date` → delta, so a check fills
 * the moment it is pressed. Kept here, beside the payload, so an answer and the
 * tap it settles leave in one emit and no frame counts the tap twice.
 */
let pending: Record<string, number> = {}
const listeners = new Set<() => void>()
const emit = () => { for (const fn of listeners) fn() }

export function setHabits(next: HabitsPayload) { data = next; rememberSiblingApps(next.apps); emit() }
export const getHabitsData = () => data

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

export function useHabits(): { data: HabitsPayload | null; loading: boolean; error: string; pending: Record<string, number> } {
  const d = useSyncExternalStore(subscribe, () => data)
  const l = useSyncExternalStore(subscribe, () => loading)
  const e = useSyncExternalStore(subscribe, () => error)
  const p = useSyncExternalStore(subscribe, () => pending)
  return { data: d, loading: l, error: e, pending: p }
}

function shift(key: string, delta: number) {
  const next = (pending[key] || 0) + delta
  const { [key]: _gone, ...rest } = pending
  pending = next ? { ...rest, [key]: next } : rest
}

type Settle = { key: string; delta: number }

/** Draw a tap now; `mutate(run, { key, delta })` takes it back out when it settles. */
export function addPending(key: string, delta: number) { shift(key, delta); emit() }

/** Several at once (a group's check moves each of its sub-habits), in one emit. */
export function addPendings(list: Settle[]) { for (const p of list) shift(p.key, p.delta); emit() }

/** A 401 means the stored secret is dead: back to Connect, as the web's onAuthError does. */
export function failed(e: unknown): string {
  if (e instanceof AuthError) { clearSecret(); return 'Session expired' }
  return e instanceof Error ? e.message : String(e)
}

// Who each habit is shared with (lib/habits/shares.ts): read beside the habits, and
// a failed read leaves the rows without their friends rather than failing the page.
let shares: SharesPayload | null = null
export function setHabitShares(next: SharesPayload) { shares = next; emit() }
export const useHabitShares = () => useSyncExternalStore(subscribe, () => shares)
export function loadHabitShares(): Promise<void> {
  return getHabitShares().then((next: SharesPayload) => setHabitShares(next), () => {})
}

export async function loadHabits(): Promise<void> {
  void loadHabitShares()
  // The first load draws the cached payload at once while the bridge is asked.
  const cached = data ? undefined : peekHabits()
  if (cached) setHabits(cached)
  loading = true
  emit()
  // An answer that arrives after the owner signed out or switched bridge is dropped.
  const owner = dayEditors.generation()
  try {
    const next = await getHabits()
    if (owner !== dayEditors.generation()) return
    setHabits(next)
    error = ''
  } catch (e) {
    if (isAccountChanged(e)) return
    error = failed(e)
    // With habits on screen a toast is enough; with none, the page says it itself.
    if (data) pushToast(error)
  } finally { loading = false; emit() }
}

/**
 * Run a mutation that answers with the full payload. Throws the message on failure.
 * `settles` is a tap (or a group's taps) drawn with addPending(s), removed in the
 * same emit as the answer.
 */
export async function mutate(run: () => Promise<HabitsPayload>, settles?: Settle | Settle[]): Promise<void> {
  const list = settles ? (Array.isArray(settles) ? settles : [settles]) : []
  const settle = () => { for (const p of list) shift(p.key, -p.delta) }
  const owner = dayEditors.generation()
  try {
    const next = await run()
    settle()
    // The account it was for has gone: its answer is not the next one's.
    if (owner !== dayEditors.generation()) { emit(); return }
    setHabits(next)
  } catch (e) {
    if (list.length) { settle(); emit() }
    throw new Error(failed(e))
  }
}
