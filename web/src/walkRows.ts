import type { KeyboardEvent } from 'react'

/** Up and Down walk a list's rows (`data-row`) from the search box above them, and back into it. */
export function walkRows(e: KeyboardEvent<HTMLElement>) {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input[type="search"], [data-row]')]
  const at = stops.indexOf(e.target as HTMLElement)
  const next = at < 0 ? undefined : stops[at + (e.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  e.preventDefault()
  next.focus()
}
