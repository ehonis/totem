// mcp/registry/live-names.ts — what the owner's connected apps list right now, by app.
//
// A saved "Always allow", a switch and a saved prompt name another server's tool, and only
// that server's list says what a listed name means (names.ts, listedNames): `desk__close` is
// `desk_close` until the server adds a tool really called `close`. So a list is trusted for
// ten minutes, and one app at a time is asked again when it is older or missing: an app that
// is down or slow leaves out its own rules, never another app's, and never holds up a second
// turn. What cannot be read allows nothing and denies every spelling.
import { listedAlone, splitName, type ToolNames } from './names.ts'

/** A connected gateway (mcp-gateway.ts), as far as names go. It may be closed since. */
type Listing = ToolNames & {
  oldNames: ReadonlyMap<string, string>
  toolIndex: ReadonlyMap<string, { clientId: string }>
}

const FRESH_MS = 10 * 60_000
const RETRY_MS = 60_000 // an app that did not answer is not asked again within this
const WAIT_MS = 3000    // how long a turn waits for one
const SAVE_MS = 10_000  // and the owner's "Always allow", which is worth more

/** `ask`: connects to one app, lists its tools and lets go of it. */
export function createLiveNames({ ask, now = Date.now }: { ask: (app: string) => Promise<Listing>; now?: () => number }) {
  const known = new Map<string, { from: number; list: Listing }>()
  const asked = new Map<string, { from: number; took: number | null; done: Promise<void> }>()
  // Each listed name's tool as last seen, and when it was seen to be another one than before,
  // or first seen where it may have been: `desk__close` beside a `desk_close`, which had that
  // name until `close` came.
  const meaning = new Map<string, { own: string; moved: number }>()
  let floor = 0

  /** Take in a gateway's lists. `from`: when it began to connect, so its lists are no older. */
  function learn(list: Listing, from: number) {
    if (from < floor) return
    for (const app of new Set([...list.toolIndex.values()].map((t) => t.clientId))) {
      if (!(known.get(app)?.from > from)) known.set(app, { from, list })
    }
    const names = [...list.toolIndex.keys()]
    const passed = new Set(names.map((name) => [name, listedAlone(list.ownName(name))]).filter(([name, alone]) => alone !== name).map(([, alone]) => alone))
    for (const name of names) {
      if (known.get(splitName(name).app)?.list !== list) continue
      const own = list.ownName(name)
      const last = meaning.get(name)
      if (last?.own !== own) meaning.set(name, { own, moved: last || passed.has(name) ? now() : -1 })
    }
  }

  function start(app: string) {
    const entry = { from: now(), took: null as number | null, done: null as Promise<void> }
    entry.done = ask(app).then((list) => learn(list, entry.from), () => {}).finally(() => { entry.took = now() - entry.from })
    asked.set(app, entry)
    return entry
  }

  async function within(done: Promise<void>, ms: number) {
    if (ms <= 0) return
    let timer
    await Promise.race([done, new Promise((r) => { timer = setTimeout(r, ms) })])
    clearTimeout(timer)
  }

  /** The names of the apps whose list passes `usable`; every other name is unknown. */
  const view = (usable: (app: string) => boolean) => {
    const listOf = (name: unknown) => {
      const app = typeof name === 'string' ? splitName(name)?.app : null
      return app && usable(app) ? known.get(app)?.list : undefined
    }
    return {
      ownName: (listed: unknown) => listOf(listed)?.ownName(listed) ?? null,
      listedAs: (own: string) => listOf(own)?.listedAs(own) ?? null,
    } satisfies ToolNames
  }
  const isFresh = (app: string) => now() - known.get(app)?.from < FRESH_MS
  const fresh = view(isFresh)

  return {
    learn,
    /** As last seen, however long ago: to tell what to ask about, never to allow by. */
    last: view(() => true),

    /**
     * Today's names of these apps, asking the ones whose list is old or missing. A turn waits
     * for an answer once: one still due from an earlier turn, or an app that was slow the last
     * time, is left to finish on its own.
     */
    async read(apps: Iterable<string>) {
      await Promise.all([...apps].filter((app) => !isFresh(app)).map((app) => {
        const last = asked.get(app)
        const due = !last || (last.took !== null && now() - last.from >= RETRY_MS)
        const probe = due ? start(app) : last
        if (due && last?.took > WAIT_MS) return null
        return within(probe.done, probe.from + WAIT_MS - now())
      }))
      return fresh
    },

    /** Old names of these apps' tools, to what each is listed as now. */
    oldNames: (apps: Iterable<string>) => new Map([...apps].filter(isFresh).flatMap((app) =>
      [...known.get(app).list.oldNames].filter(([old]) => splitName(old).app === app))),

    /**
     * What the names in a request asked at `since` meant to the run that began at `runFrom`:
     * from lists made after it asked, so no older than the run's own. A name seen to change
     * its tool since the run began, or that may have (`passed`), means nothing, because the run
     * may have either in its list. A tool that went before its app's first list was made here
     * leaves no trace in that list, so that change is not seen.
     */
    async asOf(apps: Iterable<string>, { since, runFrom }: { since: number; runFrom: number }) {
      const upToDate = (app: string) => known.get(app)?.from >= since
      await Promise.all([...apps].filter((app) => !upToDate(app)).map((app) => {
        const last = asked.get(app)
        return within((last?.from >= since ? last : start(app)).done, SAVE_MS)
      }))
      const names = view(upToDate)
      return { ...names, ownName: (listed: unknown) => (meaning.get(listed as string)?.moved >= runFrom ? null : names.ownName(listed)) }
    },

    /** The owner changed his connections: a list from before says nothing about them. */
    forget() {
      floor = now()
      known.clear()
      asked.clear()
    },
  }
}
