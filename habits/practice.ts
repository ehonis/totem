import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJson } from '../dev/http.ts'
import { sameToken } from '../home/voice/http.ts'
import type { createHabitFile } from './store.ts'

export const PRACTICE_PATH = '/api/habits/spanish/practice'
type Practice = { sessionId: string; date: string; minutes: number }

// Round-trip the ISO string directly. Date.UTC treats years 00–99 as 1900–1999.
export function validDate(day: unknown) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const date = new Date(day)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
}

function validPractice(body): body is Practice {
  return body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 3
    && typeof body.sessionId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(body.sessionId)
    && validDate(body.date)
    && Number.isInteger(body.minutes) && body.minutes >= 1 && body.minutes <= 15
}

export function createPracticeHandler(token: string, record: (input: Practice) => ReturnType<typeof recordPractice>) {
  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (!token) return send(404, { error: 'not_found' })
    if (req.method !== 'POST') return send(405, { error: 'post_only' })
    const given = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1]
    if (!given || !sameToken(given, token)) return send(401, { error: 'unauthorized' })
    try {
      const { body, tooLarge } = await readJson(req, 4096)
      if (tooLarge) {
        res.setHeader('connection', 'close')
        return send(413, { error: 'body_too_large' })
      }
      if (!validPractice(body)) return send(400, { error: 'invalid_practice' })
      const result = await record(body)
      send(result.code, result.body)
    } catch {
      send(500, { error: 'practice_unavailable' })
    }
  }
}

// Called inside the same queue slot as an ordinary log. Look up the ID first:
// a manual correction or even a retired habit cannot invalidate an earlier receipt.
export async function recordPractice(
  file: ReturnType<typeof createHabitFile>,
  { sessionId, date, minutes }: Practice,
  today: string,
  target: (raw: any) => string | null,
  audit: (id: string, status: 'ok' | 'uncertain') => void,
) {
  const raw = await file.read()
  const receipt = { source: 'habla', sessionId, date, minutes }
  const key = `${receipt.source}:${sessionId}`
  const saved = file.receipt(key)
  if (saved !== undefined) {
    if (saved.date !== date || saved.minutes !== minutes) return { code: 409, body: { error: 'conflict' } }
    await file.confirmReceipt(raw, key)
    return { code: 200, body: { status: 'already_recorded', receipt } }
  }
  if (date > today) return { code: 400, body: { error: 'future_date' } }
  const id = target(raw)
  if (!id) return { code: 422, body: { error: 'incompatible_habit' } }

  // Patch the original document so unrelated fields, including a full note,
  // never pass through the ordinary editor's trimming and normalization.
  const entries = raw.entries ?? {}
  const day = entries[date] ?? {}
  const entry = Object.hasOwn(day, id) ? day[id] : { count: 0 }
  if ([entries, day, entry].some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('Invalid habit entries')
  }
  const prior = typeof entry.value === 'string' ? Number(entry.value) : entry.value ?? 0
  if (!Number.isFinite(prior) || prior < 0 || prior > Number.MAX_SAFE_INTEGER - minutes) {
    return { code: 422, body: { error: 'invalid_metric' } }
  }
  day[id] = { ...entry, value: prior + minutes }
  entries[date] = day
  try {
    await file.write({
      ...raw, entries,
      practiceReceipts: { ...raw.practiceReceipts, [key]: receipt },
    }, { durable: true })
  } catch (error) {
    // The store publishes this new receipt at rename, before directory sync.
    if (file.receipt(key) === receipt) audit(id, 'uncertain')
    throw error
  }
  audit(id, 'ok')
  return { code: 200, body: { status: 'recorded', receipt } }
}
