/**
 * TEMPORARY, delete one release after #555: what is left of Goals, Journal and Recs.
 *
 * Their pages went in #554 and their server side in #555. An iPhone app built before
 * then still calls the routes, and a chat's CLI may still name the tools. Reads get the
 * empty answer the old screens draw as "nothing here", writes a 410 saying why, and a
 * removed tool says it is gone. Nothing here opens the old data, which stays where it
 * was: the goals and recs tables in data/todos.db and the files in data/journal.
 *
 * The one route that still works is the decision an older app sends for a Weekly Wrapped
 * suggestion. To delete: this file, its handler in bridge.ts, `retiredToolMessage` in
 * bridge.ts and mcp-gateway.ts, `/api/recs/:id/decision` in auth/approval-routes.ts, and
 * `suggestionByRecId` in feed/wrapped/wrapped.ts.
 */
type Feature = 'goals' | 'journal' | 'recs'

const GONE: Record<Feature, string> = {
  goals: 'Goals were removed from Totem. Your old goals are kept in the task database.',
  journal: 'The voice journal was removed from Totem. Nothing was saved. Your old entries are kept on the server.',
  recs: 'Recommendations were removed from Totem. The old ones are kept in the task database.',
}

const NO_STATS = {
  total: 0, pending: 0, accepted: 0, declined: 0, deferred: 0, worked: 0, partly: 0, failed: 0,
  measured: 0, agentReported: 0, acceptedCostUsd: 0, acceptRate: null, hitRate: null, line: '',
}

const EMPTY_READS: Record<string, unknown> = {
  '/api/goals': { goals: [], period: null },
  '/api/goals/search': { goals: [] },
  '/api/goals/options': { periods: [], units: {}, allUnits: [], sources: ['manual'], measures: [], sports: [], sportFamilies: {} },
  '/api/goals/review': { goals: [], period: null, total: 0, completed: 0, open: 0, expiring: [], expired: [], repeatedlyPostponed: [] },
  '/api/recs': { recs: [], count: 0, stats: NO_STATS },
  '/api/recs/ledger': { open: [], history: [], nextBefore: null, stats: NO_STATS },
  '/api/journal': {
    entries: [],
    engine: { ready: false, missing: ['the voice journal was removed'], fix: null, whisperBin: null, modelFile: null, model: null, ffmpegBin: null, threads: 0 },
    counts: { total: 0, transcribing: 0, waiting: 0, failed: 0 },
    settings: { ingestDelayMinutes: 10, vocabulary: '', keepAudioDays: 14, provider: '', model: '', effort: '' },
    timeZone: 'UTC',
  },
}

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

async function readDecision(req): Promise<unknown> {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > 20_000) return null
  }
  try { return JSON.parse(text).decision } catch { return null }
}

export function createRetiredHttpHandler({ wrapped, authMethod = (_req) => 'unknown' }: { wrapped?: any; authMethod?: (req: any) => string } = {}) {
  return async function retiredHttpHandler(req, res, url: URL) {
    const path = url.pathname
    const feature = /^\/api\/(goals|journal|recs)(?:\/|$)/.exec(path)?.[1] as Feature | undefined
    if (!feature) return false
    const gone = () => { req.resume(); send(res, 410, { error: { code: 'GONE', message: GONE[feature] } }) }
    if (req.method === 'GET') {
      if (Object.hasOwn(EMPTY_READS, path)) send(res, 200, EMPTY_READS[path])
      else gone()
      return true
    }
    // An approval route (auth/approval-routes.ts), like the two it stands in for.
    const id = req.method === 'POST' && /^\/api\/recs\/([^/]+)\/decision$/.exec(path)?.[1]
    const suggestion = id && wrapped?.suggestionByRecId(safeDecode(id))
    if (!suggestion) { gone(); return true }
    const decision = await readDecision(req)
    if (decision !== 'accepted' && decision !== 'declined') {
      send(res, 400, { error: { code: 'INVALID_DECISION', message: 'decision must be accepted or declined.' } })
      return true
    }
    const ctx = { actor: 'owner', auth: authMethod(req) || 'unknown' }
    try {
      if (decision === 'accepted') await wrapped.apply(suggestion, ctx)
      else wrapped.decline(suggestion, ctx)
      send(res, 200, { rec: { id: safeDecode(id), decision }, ...(decision === 'accepted' ? { applied: true } : {}) })
    } catch (error) {
      if (!error?.code || !error?.status) throw error // only a FeedError's words are the owner's
      send(res, error.status, { error: { code: error.code, message: error.message } })
    }
    return true
  }
}

const safeDecode = (value: string) => { try { return decodeURIComponent(value) } catch { return value } }

const RETIRED_TOOL = /^(?:goals__|recs__|totem_recs_|totem_(?:(?:get|create)_goals|find_goals|goal_review|(?:get|update|complete|postpone|delete|link|unlink)_goal|add_goal_(?:step|metric)|(?:log|delete)_goal_metric)$)/

/** What a call to a removed tool is told, or null for any other name. */
export function retiredToolMessage(name: unknown): string | null {
  if (typeof name !== 'string' || !RETIRED_TOOL.test(name)) return null
  const what = /recs_/.test(name) ? 'the recommendations ledger' : 'goals'
  return `${name} is gone: Totem no longer has ${what}. Do not look for a replacement; use tasks for something to do and the notes repo for something to remember.`
}
