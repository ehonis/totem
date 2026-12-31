import { needsDraftSave, readSaved, type DraftState, type DraftStore } from './drafts.ts'

export type DraftRequest = (path: string, init: RequestInit) => Promise<{
  version: string
  drafts?: DraftState['drafts']
  saved?: boolean
  missing?: string[]
}>

// One request at a time. A stale conditional write returns the current snapshot
// just like a read, so the next attempt includes the other device's changes.
export function startDraftExchange(store: DraftStore, request: DraftRequest, active = true, unsent: (id: string) => boolean = () => false) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AbortController | undefined
  let sending: DraftState['drafts'] | undefined
  let stopped = false
  let failures = 0
  function snapshot() {
    const s = store.get()
    const local = Object.keys(s.drafts).filter((key) => !key.startsWith('new:') && !s.sync?.clocks[key] && unsent(key))
    if (!local.length) return s
    const drafts = { ...s.drafts }
    for (const key of local) delete drafts[key]
    return { ...s, drafts }
  }
  function schedule(ms: number, write = false) {
    clearTimeout(timer)
    if ((active || write) && !stopped) timer = setTimeout(run, ms)
  }
  async function run() {
    if (stopped || pending) return
    clearTimeout(timer)
    store.catchUp()
    const sent = snapshot()
    const version = sent.sync?.version || ''
    const writing = needsDraftSave(sent)
    if (!active && !writing && version) return
    sending = writing ? sent.drafts : undefined
    const controller = pending = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10_000)
    try {
      const path = '/api/chat/drafts'
      const body = writing ? JSON.stringify({ version, drafts: sent.drafts }) : ''
      const reply = await request(writing ? path : path + '?since=' + encodeURIComponent(version), {
        signal: controller.signal,
        ...(writing ? { method: 'PUT', body, keepalive: body.length < 16_000 } : {}),
      })
      if (stopped || controller.signal.aborted) return
      store.catchUp()
      if ((store.get().sync?.version || '') !== version) return
      if (!reply?.version || typeof reply.version !== 'string' || (writing && reply.version === version)) throw new Error('No draft version')
      if (writing && reply.saved === true) store.saved(reply.version, sent.drafts, reply.missing)
      else if (reply.version !== version) {
        const remote = readSaved(JSON.stringify({ drafts: reply.drafts }))
        if (!remote || !reply.drafts || Array.isArray(reply.drafts) ||
          Object.keys(remote.drafts).length !== Object.keys(reply.drafts).length) throw new Error('Invalid draft snapshot')
        store.receive(reply.version, remote.drafts)
      }
      if (store.get().sync !== sent.sync) store.flush()
      failures = 0
    } catch {
      // The local record remains the outbox through offline use and older bridges.
      if (pending === controller) failures++
    } finally {
      clearTimeout(timeout)
      if (!stopped && pending === controller) {
        pending = undefined
        sending = undefined
        if (failures) schedule(Math.min(30_000, 1000 * 2 ** failures))
        else if (needsDraftSave(snapshot())) {
          if (active) schedule(writing && sent.drafts !== store.get().drafts ? 300 : 0)
          else void run()
        } else schedule(3000)
      }
    }
  }
  let seen = store.get().drafts
  const unsubscribe = store.subscribe(() => {
    if (store.get().drafts === seen) return
    seen = store.get().drafts
    if (!pending && !failures) schedule(300, true)
  })
  if (active) void run()
  return {
    wake(foreground: boolean) {
      active = foreground
      clearTimeout(timer)
      if (!active) store.flush()
      if (!active && pending && sending === store.get().drafts) return
      pending?.abort()
      pending = undefined
      failures = 0
      void run()
    },
    stop() {
      stopped = true
      unsubscribe()
      clearTimeout(timer)
      pending?.abort()
    },
  }
}
