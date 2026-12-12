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

export function asksForThreads(text: string) {
  const words = text.toLowerCase().replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ').trim()
  return /^(?:(?:uh|um|hey|totem|please|can you|could you) )*(?:check (?:(?:on|out) )?)?my (?:t3 (?:code )?)?threads(?: please)?$/.test(words)
}

export function speakThreads(status) {
  const threads = status?.threads || []
  const partial = status?.error || status?.unreadable?.includes('T3 Code')
  if (!threads.length) return partial ? "I couldn't check all your T3 Code threads." : 'No threads are running or waiting on you.'
  const waiting = threads.filter((t) => t.state === 'waiting on you')
  const names = (waiting.length ? waiting : threads).slice(0, 2).map((t) => t.title)
  const detail = waiting.length ? 'Waiting on you' : 'Running'
  const counts = `${threads.length - waiting.length} running and ${waiting.length} waiting on you.`
  return `I found ${counts} ${detail}: ${names.join(' and ')}.${partial ? " I couldn't check every thread." : ''}`
}

export function createDevStatus({ listThreads = null, runs = null, pulls = null, timeoutMs = SOURCE_TIMEOUT_MS }: {
  listThreads?: (query: string, options: { activeOnly: boolean; timeoutMs: number }) => Promise<{ threads: any[]; unreachable: string[]; truncated?: boolean }>
  runs?: () => Promise<any[]>
  pulls?: () => Promise<any>
  timeoutMs?: number
} = {}) {
  return async function devStatus({ signal = null, threadsOnly = false }: { signal?: AbortSignal | null; threadsOnly?: boolean } = {}) {
    if (signal?.aborted) return { threads: [], pullRequests: [], runs: [], unreadable: ['T3 Code'] }
    const [t3, orch, dev] = await Promise.allSettled([
      listThreads ? within(listThreads('', { activeOnly: true, timeoutMs: Math.max(1, timeoutMs - 100) }), timeoutMs, signal) : Promise.reject(new Error('no T3 Code connection')),
      runs && !threadsOnly ? within(runs(), timeoutMs, signal) : Promise.resolve([]),
      pulls && !threadsOnly ? within(pulls(), timeoutMs, signal) : Promise.resolve(null),
    ])
    const unreadable = []
    const listed: any = t3.status === 'fulfilled' ? t3.value : null
    if (!listed || listed.unreachable.length || listed.truncated) unreadable.push('T3 Code')
    const threads = (listed?.threads || [])
      .filter((t) => !t.settled && (t.status === 'running' || t.status === 'waiting'))
      .sort((a, b) => Number(b.status === 'waiting') - Number(a.status === 'waiting'))
      .map((t) => ({
        title: line(t.title) || 'Untitled thread',
        state: t.status === 'waiting' ? 'waiting on you' : 'running',
        ...(t.openPullRequestCount > 0 ? { openPullRequests: t.openPullRequestCount } : {}),
      }))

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
