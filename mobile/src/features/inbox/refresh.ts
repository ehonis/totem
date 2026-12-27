/**
 * One read of the inbox. A list that could not be refreshed stays on screen and looks
 * current, so every failed try is said, the same words or not; with no list the page
 * itself says it. Kept from React so that a test can fail it twice.
 */
export async function refreshInbox({ read, newest, listed, show, fail, say }: {
  read: () => Promise<{ items?: any[] }>
  /** No later read has started: an overtaken one says and shows nothing. */
  newest: () => boolean
  /** A list is on screen now. */
  listed: () => boolean
  show: (items: any[]) => void
  fail: (message: string) => void
  say: (message: string) => void
}) {
  try {
    const { items } = await read()
    if (newest()) show(items || [])
  } catch (e: any) {
    // Signed out: the app shows its own screen for that.
    if (e?.status === 401 || !newest()) return
    const message = e?.message || 'Totem didn’t answer.'
    fail(message)
    if (listed()) say(message)
  }
}
