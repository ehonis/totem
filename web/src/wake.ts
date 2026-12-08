/**
 * How fresh a read must be for waking the page (focus, the page showing) to skip it:
 * Alt-Tab back and forth used to re-read everything on every focus. One number for the
 * chat store (whose wake still reads the chat list and runs; chat/store.ts), the task
 * list (work/state.ts) and the computers list (hosts/store.ts).
 */
export const WAKE_FRESH = 15_000
