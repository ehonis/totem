// Reloads an open dashboard after a deploy. A merge rebuilds and restarts the
// server, but a window that stays open (the desktop app, a pinned tab, the Home
// Screen app) keeps running the bundle it loaded days ago and never sees it.
//
// The bridge's /version names the bundle its index.html loads now; this page knows
// the one it is running. When they differ the page reloads, but only when that
// costs nothing: while hidden, or after a quiet spell with no half-typed text.
// Chat runs live on the server and unsent messages sit in the outbox, so a reload
// loses nothing else.
import { downloadActive, downloads } from './downloads'

const CHECK_MS = 5 * 60_000
const IDLE_MS = 2 * 60_000

export function runningBuild(doc: Document = document): string | null {
  for (const s of Array.from(doc.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'))) {
    const m = new URL(s.src, doc.baseURI).pathname.match(/\/assets\/index-[\w-]+\.js$/)
    if (m) return m[0]
  }
  return null
}

// Text the owner has typed and not sent: a reload would throw it away.
export function hasUnsentText(doc: Document = document): boolean {
  for (const el of Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type="text"], input:not([type])'))) {
    if (el.value.trim()) return true
  }
  return Array.from(doc.querySelectorAll<HTMLElement>('[contenteditable="true"]')).some((el) => !!el.textContent?.trim())
}

export function shouldReload(o: { running: string | null; served: string | null; hidden: boolean; idleMs: number; unsentText: boolean; downloading?: boolean }): boolean {
  if (o.downloading) return false
  if (!o.running || !o.served || o.running === o.served) return false
  if (o.hidden) return true
  return o.idleMs >= IDLE_MS && !o.unsentText
}

/** Watches for a deploy and reloads when that is safe. Returns the teardown (tests). */
export function watchForNewBuild(reload: () => void = () => location.reload()): () => void {
  const running = runningBuild()
  // The Vite dev server serves /src/main.tsx, not a hashed bundle.
  if (!running) return () => {}
  let served: string | null = null
  let lastInput = Date.now()
  let reloading = false

  const decide = () => {
    if (reloading) return
    if (shouldReload({ running, served, hidden: document.visibilityState === 'hidden', idleMs: Date.now() - lastInput, unsentText: hasUnsentText(), downloading: downloads.getSnapshot().some(downloadActive) })) {
      reloading = true
      reload()
    }
  }
  const check = async () => {
    try {
      const res = await fetch('/version', { cache: 'no-store' })
      if (res.ok) served = (await res.json()).build || null
    } catch {
      // Offline or mid-restart: try again on the next check.
    }
    decide()
  }

  const touched = () => { lastInput = Date.now() }
  // Coming back counts as activity. The desktop app only hides its window when
  // closed, so the last key press is from before it was hidden: without this the
  // window reloaded under the owner the moment it was shown again, taking with it
  // whatever the hotkey had just opened. Hidden still reloads at once (decide).
  const onReturn = () => {
    if (document.visibilityState === 'visible') touched()
    void check()
  }
  const inputs = ['pointerdown', 'keydown', 'wheel', 'touchstart']
  for (const type of inputs) window.addEventListener(type, touched, { passive: true, capture: true })
  document.addEventListener('visibilitychange', onReturn)
  window.addEventListener('focus', onReturn)
  const checker = window.setInterval(() => { void check() }, CHECK_MS)
  // Once a new build is known, a quiet minute is enough; no need to wait for the next check.
  const decider = window.setInterval(decide, 30_000)
  return () => {
    for (const type of inputs) window.removeEventListener(type, touched, { capture: true })
    document.removeEventListener('visibilitychange', onReturn)
    window.removeEventListener('focus', onReturn)
    window.clearInterval(checker)
    window.clearInterval(decider)
  }
}
