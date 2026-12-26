// iOS can keep the app suspended across releases. A manual restart skips the
// time away, but still needs a page where drafts can be saved.

/** Away at least this long, a fetched update may be applied as he comes back. */
export const APPLY_AFTER_AWAY_MS = 30 * 60_000
/** At most one automatic check for a new update this often. */
export const CHECK_EVERY_MS = 10 * 60_000
/** How long after coming back the app waits for a push or quick action to land. */
export const SETTLE_MS = 1500

/**
 * The Overview or the chat: every input there saves as it changes (the composer's draft, a
 * habit's number on blur) or holds the reload while it has unsent words (holdReload), so a
 * reload, and the resume after it, gives the page back as it was. Anything else may not.
 */
export function safePage(path: string) {
  return path === '/' || path === '/chat'
}

/**
 * Reload into the fetched update on this return? Never while something would be lost:
 * voice or a recording (`held`), a page with an editor on top, or an input being typed in
 * (`typing`), except in a chat, whose composer saves its draft as the app leaves. A chat
 * not started yet (`newChat`) is left alone too, since only the draft text is saved.
 */
export function shouldApply({ pending, awayMs, held, path, typing, manual = false, newChat = false }: {
  pending: boolean; awayMs: number; held: boolean; path: string; typing: boolean; manual?: boolean
  /** A chat not started yet is on screen: where it was placed (a project, a task) lives in memory. */
  newChat?: boolean
}) {
  if (!pending || held || (!manual && awayMs < APPLY_AFTER_AWAY_MS)) return false
  if (!safePage(path) || (path === '/chat' && newChat)) return false
  return !typing || path === '/chat'
}

/** Still nothing else moving SETTLE_MS later: the same page and chat, and no push or quick action arrived. */
export function stillSettled({ pathBefore, pathNow, chatBefore, chatNow, arrived }: {
  pathBefore: string; pathNow: string; chatBefore: string | null; chatNow: string | null; arrived: boolean
}) {
  return !arrived && pathBefore === pathNow && chatBefore === chatNow
}

/** Ask the update server again? */
export function shouldCheck({ lastCheckAt, now, busy }: { lastCheckAt: number; now: number; busy: boolean }) {
  return !busy && now - lastCheckAt >= CHECK_EVERY_MS
}
