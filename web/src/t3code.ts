// Opening a T3 Code thread linked to a task (todos/t3-threads.ts gives both links).
//
//   appUrl  t3code://threads/<env>/<thread>: T3 Code's desktop app (macOS, Windows) and its
//           phone app register the scheme, so this opens the thread straight in the app.
//   webUrl  https://app.t3.codes/threads/<env>/<thread>: a universal link for T3 Code's
//           phone app, and on a computer a page that offers the desktop app or the web.
//
// A computer gets the app link. In a browser that is the link's own click (the browser
// asks once whether to open T3 Code). Totem's desktop app cannot follow a custom scheme
// in its window, so the link goes out through its link shim (`totem-external://`,
// desktop/src-tauri/src/lib.rs), which hands it to the system: no new desktop build.
// When T3 Code is not installed nothing visible happens, so if the window keeps its
// focus for a moment a toast offers the web instead.
// A phone gets the web link: the universal link opens the app when it is installed and
// the hosted page when it is not, where an unknown scheme would only show an error.
import { inDesktopApp } from './links'
import { pushToast } from './toast'

export interface T3ThreadLinks { appUrl: string; webUrl: string }

/** A touch device (phone or tablet): the universal link is the one that works there. */
export function touchDevice(): boolean {
  if (typeof window === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true
  // iPadOS reports itself as a Mac; it is the Mac with a touch screen.
  return /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1
}

/** The link a thread's row points at on this device. */
export const t3Href = (thread: T3ThreadLinks) => (touchDevice() ? thread.webUrl : thread.appUrl)

/** Open the thread on the web (a new tab; the system browser from the desktop app). */
export function openT3Web(thread: T3ThreadLinks) {
  window.open(thread.webUrl, '_blank', 'noopener,noreferrer')
}

let watching: (() => void) | null = null

/** If the window keeps its focus for a while after an app link, the app probably is not there. */
function offerWebIfNothingOpened(thread: T3ThreadLinks, wait = 1500) {
  watching?.()
  let left = false
  const away = () => { left = true }
  const onVisibility = () => { if (document.visibilityState === 'hidden') left = true }
  window.addEventListener('blur', away)
  document.addEventListener('visibilitychange', onVisibility)
  const timer = window.setTimeout(() => {
    stop()
    if (left || !document.hasFocus()) return
    pushToast('T3 Code didn’t open. Is its desktop app installed?', 'info', {
      duration: 8000,
      action: { label: 'Open on the web', icon: null, onClick: () => openT3Web(thread) },
    })
  }, wait)
  function stop() {
    window.clearTimeout(timer)
    window.removeEventListener('blur', away)
    document.removeEventListener('visibilitychange', onVisibility)
    if (watching === stop) watching = null
  }
  watching = stop
}

/**
 * A thread link's click (onClick: a primary click; middle and right clicks never reach it).
 * On a phone the link's own web URL opens (nothing to do); on a computer the app link,
 * through the desktop app's shim when inside it.
 */
export function onT3LinkClick(event: { preventDefault(): void }, thread: T3ThreadLinks) {
  if (touchDevice()) return
  if (inDesktopApp() && (window as { __totemExternalLinks?: boolean }).__totemExternalLinks) {
    event.preventDefault()
    window.location.href = `totem-external://open?u=${encodeURIComponent(thread.appUrl)}`
  }
  offerWebIfNothingOpened(thread)
}

/** Copy the link that opens the thread anywhere (what T3 Code's Copy → Thread gives). */
export async function copyT3Link(thread: T3ThreadLinks, title = ''): Promise<boolean> {
  const label = title.replace(/[[\]\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
  try {
    await navigator.clipboard.writeText(label ? `[${label}](${thread.webUrl})` : thread.webUrl)
    return true
  } catch {
    return false
  }
}
