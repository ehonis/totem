// Page fetches under way (lazyPage.tsx reports them). Its own module, with no
// imports, because shortcuts.ts reads it and the page code reaches shortcuts.ts.
//
// A keyboard command aimed at a page still loading (shortcuts.ts, runCommand) waits
// for that page's code rather than for a fixed time: each settled fetch is reported
// with the moment it started, so a command can tell the load its own key began from
// a later, unrelated one.

type Settled = (startedAt: number) => void
const listeners = new Set<Settled>()

/** Reports `p`'s settling, with when it started, to every `onPageLoadSettled` listener. */
export function tracked<T>(p: Promise<T>): Promise<T> {
  const startedAt = Date.now()
  const done = () => { listeners.forEach((fn) => fn(startedAt)) }
  p.then(done, done)
  return p
}

/** Calls `fn` with each settled page fetch's start time; returns the unsubscribe. */
export function onPageLoadSettled(fn: Settled): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
