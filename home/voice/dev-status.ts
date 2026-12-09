// home/voice/dev-status.ts — the voice lane's dev_status tool: "check on my T3 Code
// threads", answered in a couple of seconds without a hand-off (docs/home.md → Voice).
//
// Read only, from what Totem already reads: T3 Code's running and waiting threads
// through the `t3code` connection (t3_thread_list, as todos/t3-lookup.ts reads a
// thread), the Dev tab's open pull requests in the watched repos (dev/service.ts), and
// the orchestrated runs' "waiting on you" lines (dev/runs.ts). Each source has its own
// deadline, so one slow source costs only its own part of the answer.

export const SOURCE_TIMEOUT_MS = 3_500
const MAX = 12

const within = (promise, ms, signal) => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(t); signal?.removeEventListener?.('abort', onAbort) }
  const onAbort = () => { done(); reject(new Error('stopped')) }
  const t = setTimeout(() => { done(); reject(new Error('timed out')) }, ms)
  t.unref?.()
  if (signal?.aborted) { Promise.resolve(promise).catch(() => {}); return onAbort() }
  signal?.addEventListener?.('abort', onAbort, { once: true })
  Promise.resolve(promise).then((v) => { done(); resolve(v) }, (e) => { done(); reject(e) })
})

/** A tool result's JSON (`structuredContent`, else its first text block), or null. */
export function toolJson(result) {
  if (result?.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent
  const text = Array.isArray(result?.content) ? result.content.find((p) => p?.type === 'text')?.text : null
  if (typeof text !== 'string') return null
  try { return JSON.parse(text) } catch { return null }
}

const line = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * `t3Call(tool, args)`: a call on the t3code connection, or null when there is none.
 * `runs()`: dev/runs.ts list. `pulls()`: dev/service.ts status (its `repos[].prs`).
 */
export function createDevStatus({ t3Call = null, runs = null, pulls = null, timeoutMs = SOURCE_TIMEOUT_MS }: { t3Call?: ((tool: string, args: any) => Promise<any>) | null; runs?: (() => Promise<any[]>) | null; pulls?: (() => Promise<any>) | null; timeoutMs?: number } = {}) {
  return async function devStatus({ signal = null }: { signal?: AbortSignal | null } = {}) {
    const [t3, orch, dev] = await Promise.allSettled([
      t3Call ? within(t3Call('t3_thread_list', { allProjects: true, statuses: ['running', 'waiting'], limit: 25 }), timeoutMs, signal) : Promise.reject(new Error('no T3 Code connection')),
      runs ? within(runs(), timeoutMs, signal) : Promise.resolve([]),
      pulls ? within(pulls(), timeoutMs, signal) : Promise.resolve(null),
    ])
    const unreadable = []

    let threads = []
    if (t3.status === 'fulfilled') {
      const result: any = t3.value
      const body = toolJson(result)
      if (body && Array.isArray(body.threads) && !result?.isError) {
        threads = body.threads
          .filter((t) => !t?.settled && (t?.status === 'running' || t?.status === 'waiting'))
          // Threads waiting on the owner first.
          .sort((a, b) => (a.status === 'waiting' ? 0 : 1) - (b.status === 'waiting' ? 0 : 1))
          .slice(0, MAX)
          .map((t) => ({
            title: line(t.title) || 'Untitled thread',
            state: t.status === 'waiting' ? 'waiting on you' : 'running',
            ...(Number(t.openPullRequestCount) > 0 ? { openPullRequests: Number(t.openPullRequestCount) } : {}),
          }))
      } else unreadable.push('T3 Code')
    } else unreadable.push('T3 Code')

    let waiting = []
    if (orch.status === 'fulfilled') {
      waiting = (Array.isArray(orch.value) ? orch.value : [])
        .filter((r) => !r?.archived && Array.isArray(r?.waitingOnEthan) && r.waitingOnEthan.length)
        .slice(0, MAX)
        .map((r) => ({ run: line(r.title, 80), needs: r.waitingOnEthan.slice(0, 3).map((w) => line(w, 160)) }))
    } else unreadable.push('orchestrated runs')

    let pullRequests = []
    if (dev.status === 'fulfilled') {
      const repos = Array.isArray(dev.value?.repos) ? dev.value.repos : []
      // A repo the Dev tab could not read has no list, which is not "no pull requests".
      if (repos.some((r) => r?.error)) unreadable.push(`pull requests in ${repos.filter((r) => r?.error).map((r) => line(String(r.repo || '').split('/').pop(), 60)).join(', ')}`)
      pullRequests = repos.flatMap((r) => (Array.isArray(r?.prs) ? r.prs : []).filter((p) => !p?.draft).map((p) => ({
        repo: line(String(r.repo || '').split('/').pop(), 60),
        title: line(p.title),
        checks: p.checks || 'none',
      }))).slice(0, MAX)
    } else unreadable.push('pull requests')

    return { threads, pullRequests, runs: waiting, unreadable }
  }
}
