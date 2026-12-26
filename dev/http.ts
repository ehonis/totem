// dev/http.ts — the `/api/dev` adapter, behind the normal /api/* auth gate.
//
//   GET /api/dev[?refresh=1]                      repo cards, health, recent alerts
//   PUT /api/dev/repos                             { repo: 'owner/name', watch: bool }
//   GET /api/dev/shipped?days=14|30|90[&refresh=1]  the owner's merged PRs, any repo
//   PUT /api/dev/shipped/hidden                     { repo: 'owner/name', hidden: bool }
//   PUT /api/dev/shipped/groups                     { groups: [{ name, repos: ['owner/name'] }] }
//   GET /api/dev/issues?state=open|closed|all&scope=mine|watched|all[&repo=owner/name][&refresh=1]
//   PUT /api/dev/repos/:owner/:repo/ai-review     { enabled: bool }
//   POST /api/dev/repos/:owner/:repo/pulls/:n/review   one-off review dispatch
//   GET /api/dev/runs                              orchestrated runs (dev/runs.ts)
//   PUT /api/dev/runs/:slug                         { archived: bool } or { incidents: [text], resolved: bool }
// POST /api/dev/runs/:slug is the ORCH's own, matched before the gate (dev/ingest.ts).
import { ghErrorMessage } from './github.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' }
const MAX_BODY = 16 * 1024
// Every incident a run can hold (50 lines of 500 characters) in one request.
const MAX_INCIDENTS_BODY = 128 * 1024

const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

export async function readJson(req, maxBytes) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > maxBytes) return { tooLarge: true }
    chunks.push(chunk)
  }
  if (!bytes) return { body: {} }
  try { return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) } } catch { return { invalid: true } }
}

export function createDevHttpHandler({ service, runs = null }: { service: any; runs?: any }) {
  if (!service) throw new TypeError('createDevHttpHandler requires service')
  return async function devHttpHandler(req, res, suppliedUrl?: URL) {
    const url = suppliedUrl instanceof URL ? suppliedUrl : new URL(req.url, 'http://localhost')
    const path = url.pathname
    if (path !== '/api/dev' && !path.startsWith('/api/dev/')) return false

    if (req.method === 'GET' && path === '/api/dev') {
      send(res, 200, await service.status({ refresh: url.searchParams.has('refresh') }))
      return true
    }

    // A domain refusal keeps its status; a gh failure is a 502 in words.
    const attempt = async (fn) => {
      try { send(res, 200, await fn()) } catch (e) { send(res, e.status || 502, { error: e.status ? e.message : ghErrorMessage(e) }) }
      return true
    }
    const body = async (check, usage, maxBytes = MAX_BODY) => {
      const { body: parsed, tooLarge, invalid } = await readJson(req, maxBytes)
      if (tooLarge) { send(res, 413, { error: 'body too large' }); return null }
      if (invalid || !check(parsed)) { send(res, 400, { error: usage }); return null }
      return parsed
    }
    const repoOf = (m) => {
      try { return `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}` } catch { send(res, 400, { error: 'malformed repo' }); return null }
    }

    if (req.method === 'PUT' && path === '/api/dev/repos') {
      const b = await body((x) => typeof x?.repo === 'string' && typeof x?.watch === 'boolean', 'body must be { "repo": "owner/name", "watch": true | false }')
      return b ? attempt(() => service.setWatch(b.repo, b.watch)) : true
    }

    if (req.method === 'GET' && path === '/api/dev/shipped') {
      return attempt(() => service.shipped({ days: Number(url.searchParams.get('days') || 30), refresh: url.searchParams.has('refresh') }))
    }

    if (req.method === 'GET' && path === '/api/dev/issues') {
      const q = url.searchParams
      return attempt(() => service.issues({
        state: q.get('state') || 'open',
        scope: q.get('scope') || 'all',
        repo: q.get('repo') || null,
        refresh: q.has('refresh'),
      }))
    }

    if (req.method === 'PUT' && path === '/api/dev/shipped/hidden') {
      const b = await body((x) => typeof x?.repo === 'string' && typeof x?.hidden === 'boolean', 'body must be { "repo": "owner/name", "hidden": true | false }')
      return b ? attempt(() => service.setShippedHidden(b.repo, b.hidden)) : true
    }

    if (req.method === 'PUT' && path === '/api/dev/shipped/groups') {
      const b = await body((x) => Array.isArray(x?.groups), 'body must be { "groups": [{ "name": "Work", "repos": ["owner/name"] }] }')
      return b ? attempt(() => service.setShippedGroups(b.groups)) : true
    }

    if (runs && req.method === 'GET' && path === '/api/dev/runs') {
      return attempt(async () => ({ runs: await runs.list() }))
    }

    const runPath = /^\/api\/dev\/runs\/([a-z0-9-]{1,64})$/.exec(path)
    if (runs && runPath && req.method === 'PUT') {
      const marks = (x) => Array.isArray(x?.incidents) && x.incidents.every((t) => typeof t === 'string') && typeof x.resolved === 'boolean'
      const b = await body((x) => typeof x?.archived === 'boolean' || marks(x), 'body must be { "archived": true | false } or { "incidents": ["text"], "resolved": true | false }', MAX_INCIDENTS_BODY)
      if (!b) return true
      return attempt(() => (marks(b) ? runs.setIncidentsResolved(runPath[1], b.incidents, b.resolved) : runs.setArchived(runPath[1], b.archived)))
    }

    const toggle = /^\/api\/dev\/repos\/([^/]+)\/([^/]+)\/ai-review$/.exec(path)
    if (toggle && req.method === 'PUT') {
      const b = await body((x) => typeof x?.enabled === 'boolean', 'body must be { "enabled": true | false }')
      const repo = b && repoOf(toggle)
      return repo ? attempt(() => service.setAiReview(repo, b.enabled)) : true
    }

    const review = /^\/api\/dev\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/review$/.exec(path)
    if (review && req.method === 'POST') {
      const repo = repoOf(review)
      return repo ? attempt(() => service.dispatchReview(repo, Number(review[3]))) : true
    }
    return false
  }
}
