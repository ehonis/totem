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

export function shouldReload(o: { running: string | null; served: string | null; hidden: boolean; idleMs: number; unsentText: boolean; held?: boolean }): boolean {
  if (o.held) return false
  if (!o.running || !o.served || o.running === o.served) return false
  if (o.hidden) return true
  return o.idleMs >= IDLE_MS && !o.unsentText
}

export async function servedBuild(): Promise<string | null> {
  const res = await fetch('/version', { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
  if (!res.ok) return null
  const { build } = await res.json()
  return typeof build === 'string' && build ? build : null
}

function reloadHold() {
  if (downloads.getSnapshot().some(downloadActive)) return 'Wait for downloads to finish before updating.'
  return document.querySelector<HTMLElement>('[data-hold-reload]')?.dataset.holdReload
}

export function manualReload(reload = () => location.reload()): string | null {
  const hold = reloadHold()
  if (hold) return hold
  if (hasUnsentText()) return 'Save or clear your text before updating.'
  reload()
  return null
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
    if (shouldReload({ running, served, hidden: document.visibilityState === 'hidden', idleMs: Date.now() - lastInput, unsentText: hasUnsentText(), held: !!reloadHold() })) {
      reloading = true
      reload()
    }
  }
  const check = async () => {
    try {
      served = (await servedBuild()) ?? served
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
