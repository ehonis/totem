// The moment after a chat opens. On the Mac app and in a browser, chats have opened blank
// and drawn themselves at the first scroll. It never happened in several hundred real chats
// opened in test browsers, so two things guard it: the view is nudged by a pixel once the
// chat has settled, which is what his own scroll did, and a check says in the console (and
// keeps in localStorage, numbers only) when a chat really was laid out with nothing in view.

export const BLANK_LOG = 'totem.chat.blank'
const KEEP = 20

/** Whether any message is where the view is. False with messages in the chat is the blank. */
export function messageInView(el: HTMLElement): boolean {
  const view = el.getBoundingClientRect()
  for (const row of el.querySelectorAll('[data-land^="msg:"]')) {
    const r = row.getBoundingClientRect()
    if (r.height > 0 && r.bottom > view.top && r.top < view.bottom) return true
  }
  return false
}

export function recordBlank(el: HTMLElement, chat: string) {
  const entry = { at: new Date().toISOString(), chat, rows: el.querySelectorAll('[data-land^="msg:"]').length, top: Math.round(el.scrollTop), view: el.clientHeight, height: el.scrollHeight, width: el.clientWidth }
  console.warn('Totem: a chat opened with no message in view', entry)
  try {
    const was = JSON.parse(localStorage.getItem(BLANK_LOG) || '[]')
    localStorage.setItem(BLANK_LOG, JSON.stringify([...(Array.isArray(was) ? was : []), entry].slice(-KEEP)))
  } catch { /* storage full or refused: the console has it */ }
}

/** Nudge, then check. `following`: still at the end, so the view may be moved. Returns the stop. */
export function settleOpened(el: HTMLElement, chat: string, following: () => boolean): () => void {
  let frame = 0
  const toEnd = () => { if (following()) el.scrollTop = el.scrollHeight }
  const nudge = () => {
    if (!following() || el.scrollHeight <= el.clientHeight + 1) return
    el.scrollTop -= 1
    frame = requestAnimationFrame(toEnd)
  }
  const first = setTimeout(nudge, 120)
  const check = setTimeout(() => {
    if (!el.isConnected || !el.clientHeight || document.hidden || messageInView(el)) return
    recordBlank(el, chat)
    nudge()
  }, 700)
  return () => { clearTimeout(first); clearTimeout(check); cancelAnimationFrame(frame) }
}
