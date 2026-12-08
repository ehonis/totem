// Bubbles on their way out, kept per chat outside the thread view: a Thread
// that unmounts mid-send (he opened another chat, or the same one again at a
// search hit) hands its sends to the next one, which shows them, their
// failures and their Try again. Sends in one chat go one at a time through
// the chat's chain here, so nothing overtakes, whichever view started it.

/**
 * queued: waiting its turn in a batch; uploading: a file on its way to the bridge;
 * sending: handed to Messages, waiting for chat.db. Only `sending` can time out.
 * `after` is the newest row loaded when it was queued (settlePending in format.ts).
 */
export interface Pending {
  tempId: string
  text: string
  at: number
  state: 'queued' | 'uploading' | 'sending' | 'failed'
  error?: string
  messageId?: number | null
  after: number
  /** Try again on a chat.db Not Delivered row: that row's id (its own Try again hides meanwhile). */
  fromRow?: number
  file?: { name: string; url: string | null; mime: string; blob: File }
}

/**
 * `after` for a bubble queued before the newest rows were known (the thread had
 * not loaded, or was opened at an old search hit): nothing can settle it by its
 * words until its send fills in the real value.
 */
export const AFTER_UNKNOWN = Number.MAX_SAFE_INTEGER

// Known limit: settling runs in a mounted Thread, so a chat never reopened keeps
// its last bubbles (and a pasted image's blob) until the page reloads.
const EMPTY: Pending[] = []
const lists = new Map<number, Pending[]>()
const listeners = new Map<number, Set<() => void>>()
const chains = new Map<number, Promise<unknown>>()

export function pendingFor(chat: number): Pending[] {
  return lists.get(chat) ?? EMPTY
}

/** Apply an update; returning the same list changes nothing and wakes no one. */
export function updatePending(chat: number, fn: (list: Pending[]) => Pending[]): void {
  const prev = pendingFor(chat)
  const next = fn(prev)
  if (next === prev) return
  if (next.length) lists.set(chat, next)
  else lists.delete(chat)
  for (const l of listeners.get(chat) ?? []) l()
}

export function subscribePending(chat: number, listener: () => void): () => void {
  let set = listeners.get(chat)
  if (!set) listeners.set(chat, (set = new Set()))
  set.add(listener)
  return () => {
    set!.delete(listener)
    if (!set!.size) listeners.delete(chat)
  }
}

/** Run `fn` after every send already queued in this chat; a failure does not stop the next. */
export function enqueueSend<T>(chat: number, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(chat) ?? Promise.resolve()).then(fn)
  const tail = run.catch(() => {})
  chains.set(chat, tail)
  // Drop the chain once idle, so the map does not grow with every chat ever used.
  void tail.then(() => { if (chains.get(chat) === tail) chains.delete(chat) })
  return run
}

/** Tests only: forget every chat's bubbles and send chain. */
export function resetPendingForTests(): void {
  lists.clear()
  chains.clear()
}
