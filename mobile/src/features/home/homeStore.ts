// The app's Home state: the web's useHome (web/src/home/useHome.ts) as one store
// every Home screen and sheet shares, so a light's sheet and the room show the same
// light. Status first, then /api/home/events (a snapshot, then deltas), with
// optimistic changes that go back to what HA last confirmed when a call fails.
//
// Its dependencies are handed in (store.ts gives the real ones), so it imports no
// React Native and the tests drive it in node (homeStore.test.ts).
import { applyHomeEvent, EMPTY_STATE, mergeChanged, type HomeState, type Optimistic } from '../../lib/home/state.ts'
import type { HomeEntity, HomeEvent, HomeStatus } from '../../lib/home/types.ts'

export type HomeDeps = {
  getStatus: () => Promise<HomeStatus>
  follow: (onEvent: (e: HomeEvent) => void, opts: { onError: (e: unknown) => void }) => { stop: () => void }
  isAuthError: (e: unknown) => boolean
  onAuthError: () => void
  /** Say a failed change out loud (an error toast). */
  report: (message: string) => void
  /** The last answer about whether Home is set up, kept across launches for the Overview's app row. */
  remember?: (configured: boolean) => void
  recall?: () => boolean
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export type HomeView = {
  status: HomeStatus | null
  statusError: string | null
  /** Whether Home Assistant is set up, as last heard (remembered across launches). */
  configured: boolean
  home: HomeState
  /** The live stream dropped and is reconnecting. */
  streamDown: boolean
  /** Home Assistant answers the bridge: from the stream's health once it has come, else status. */
  connected: boolean
}

const errorWords = (e: unknown) => (e instanceof Error ? e.message : String(e || 'failed'))

/** While HA is away, status is asked again this often for the banner's words (as on the web). */
export const STATUS_RETRY_MS = 15_000

/**
 * How long the stream outlives the last screen that held it. Opening a light's sheet
 * blurs the page under it (one release) just before the sheet holds it (one retain),
 * and moving between them should not drop and reopen the stream.
 */
export const RELEASE_GRACE_MS = 1_500

export function createHomeStore(deps: HomeDeps) {
  const every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms))
  const stopEvery = deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>))
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let idle: unknown = null
  let status: HomeStatus | null = null
  let statusError: string | null = null
  let configured = deps.recall?.() ?? false
  let home: HomeState = EMPTY_STATE
  // The house as HA last told it, with no optimistic change in it: what a failed change puts back.
  let confirmed: HomeState = EMPTY_STATE
  let streamDown = false
  let follow: { stop: () => void } | null = null
  let poll: unknown = null
  let users = 0
  let active = true
  let view: HomeView = snapshotView()
  const listeners = new Set<() => void>()
  /** The stream was stopped on purpose (a resume, a retry): until it answers again, say Reconnecting over what is shown. */
  const reconnecting = () => { follow?.stop(); follow = null; streamDown = Boolean(home.snapshot) }

  function snapshotView(): HomeView {
    return {
      status, statusError, configured, home, streamDown,
      connected: home.health ? home.health.ha.ok : Boolean(status?.connected),
    }
  }
  const emit = () => {
    view = snapshotView()
    for (const l of listeners) l()
  }

  const wanted = () => users > 0 && active

  function sync() {
    const live = wanted() && Boolean(status?.configured)
    if (live && !follow) {
      follow = deps.follow((event) => {
        // Back after a drop: HA may have come or gone meanwhile, so ask again.
        if (streamDown) { streamDown = false; void loadStatus() }
        confirmed = applyHomeEvent(confirmed, event)
        home = applyHomeEvent(home, event)
        emit()
        // HA going away or coming back changes whether status is polled.
        if (event.type !== 'entity') sync()
      }, {
        onError: (e) => {
          if (deps.isAuthError(e)) { deps.onAuthError(); return }
          if (!streamDown) { streamDown = true; emit() }
        },
      })
    } else if (!live && follow) {
      follow.stop()
      follow = null
    }
    const polling = live && !view.connected
    if (polling && poll === null) poll = every(() => void loadStatus(), STATUS_RETRY_MS)
    else if (!polling && poll !== null) { stopEvery(poll); poll = null }
  }

  async function loadStatus(): Promise<HomeStatus | null> {
    try {
      const s = await deps.getStatus()
      status = s
      statusError = null
      if (configured !== s.configured) { configured = s.configured; deps.remember?.(configured) }
      if (!s.configured) { home = EMPTY_STATE; confirmed = EMPTY_STATE; streamDown = false }
      emit()
      sync()
      return s
    } catch (e) {
      if (deps.isAuthError(e)) { deps.onAuthError(); return null }
      statusError = errorWords(e)
      // The bridge did not answer. With no stream open (a resume, a retry), what is on
      // screen is from before: say so, and keep trying through the stream, whose own
      // retries back off (status is asked again once it answers). A stream still open
      // is live, whatever a status poll says.
      if (home.snapshot && !follow) streamDown = true
      emit()
      sync()
      return null
    }
  }

  /**
   * Show `make`'s change now and run `run`; if it fails, put the change back (unless
   * a live event has replaced it since) to what HA last confirmed, and say what failed.
   */
  async function change(
    make: (s: HomeState) => Optimistic,
    run: () => Promise<unknown>,
    failed: string,
    /** What the call's answer says HA now holds, folded into `confirmed` (the stream may come later, or not at all). */
    confirm?: (confirmed: HomeState, result: unknown) => HomeState,
  ): Promise<boolean> {
    const o = make(home)
    if (o.next !== home) { home = o.next; emit() }
    try {
      const result = await run() as { changed?: HomeEntity[] } | undefined
      if (confirm) confirmed = confirm(confirmed, result)
      if (result?.changed) {
        confirmed = mergeChanged(confirmed, result.changed)
        home = mergeChanged(home, result.changed)
        emit()
      }
      return true
    } catch (e) {
      if (deps.isAuthError(e)) { deps.onAuthError(); return false }
      const back = o.putBack(home, confirmed)
      if (back !== home) { home = back; emit() }
      deps.report(`${failed}: ${errorWords(e)}`)
      return false
    }
  }

  return {
    get: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** Hear only when `select`'s answer changes (the Overview wants `configured`, not every light). */
    subscribeTo<T>(select: (v: HomeView) => T, listener: () => void) {
      let last = select(view)
      const heard = () => {
        const next = select(view)
        if (Object.is(next, last)) return
        last = next
        listener()
      }
      listeners.add(heard)
      return () => { listeners.delete(heard) }
    },
    /** A screen showing Home holds the stream open while it is mounted. Returns the release. */
    retain() {
      users += 1
      if (idle !== null) { cancel(idle); idle = null }
      // The first holder asks for status, unless the stream is still open from the last one.
      if (users === 1 && !follow) void loadStatus()
      else sync()
      let released = false
      return () => {
        if (released) return
        released = true
        users = Math.max(0, users - 1)
        if (users > 0) return
        if (idle !== null) cancel(idle)
        idle = later(() => { idle = null; sync() }, RELEASE_GRACE_MS)
      }
    },
    /** The app came to the foreground (true) or left it: the stream closes in the background. */
    setActive(next: boolean) {
      if (active === next) return
      active = next
      if (active && users > 0) {
        // A socket iOS froze in the background is not to be trusted: start over, and
        // until the new stream answers, what is shown is from before.
        reconnecting()
        emit()
        void loadStatus()
      } else sync()
    },
    loadStatus,
    change,
    /** Try again now: a fresh status and a fresh stream. */
    retry() {
      reconnecting()
      emit()
      return loadStatus()
    },
    /** Another bridge or secret: forget this house and ask the new one. */
    reset() {
      follow?.stop()
      follow = null
      status = null
      statusError = null
      home = EMPTY_STATE
      confirmed = EMPTY_STATE
      streamDown = false
      emit()
      sync()
      void loadStatus()
    },
    /** Every entity's last confirmed state, for tests. */
    confirmed: () => confirmed,
  }
}

export type HomeStore = ReturnType<typeof createHomeStore>
