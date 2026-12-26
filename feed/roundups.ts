import { cardType, cardTypes } from './cards/index.ts'
import type { FeedItem } from './cards/index.ts'
import type { FeedSource } from './sources.ts'

/** Every composed card records the items it used, even after the source is switched off. */
function history(db: any) {
  const used = new Set<string>()
  const last = new Map<string, number>()
  const composed = cardTypes().filter((t) => t.compose).map((t) => t.type)
  const rows = db.prepare('SELECT rowid, data FROM cards WHERE type IN (' + composed.map(() => '?').join(', ') + ') ORDER BY rowid')
  for (const row of rows.iterate(...composed)) {
    let data
    try { data = JSON.parse(row.data) } catch { continue }
    for (const line of data.lines || []) if (line.itemId) used.add(line.itemId)
    if (data.sourceId) last.set(data.sourceId, row.rowid)
  }
  return { used, last }
}

export function selectRoundups(db: any, sources: FeedSource[], day: string, at: number, rowToItem: (row: any) => FeedItem): Record<string, unknown>[] {
  const { used, last } = history(db)
  const out = []
  const topics = []
  for (const source of sources) {
    if (!source.roundup) continue
    const def = cardType(source.roundup.type || 'roundup')
    if (!def?.compose) continue
    // A once-a-day card (trending, the newsletter digest) that today already has is not made again.
    if (source.roundup.oncePerDay && db.prepare(`
      SELECT 1 FROM cards c JOIN editions e ON e.id = c.edition_id
      WHERE e.day_key = ? AND c.type = ? AND json_extract(c.data, '$.sourceId') = ? LIMIT 1
    `).get(day, def.type, source.id)) continue
    const maxAge = source.maxAgeDays * 86_400_000
    const rows = db.prepare(
      'SELECT * FROM items WHERE source_id = ? AND kind = ? AND COALESCE(published_at, fetched_at) >= ? ORDER BY COALESCE(published_at, fetched_at) DESC',
    ).iterate(source.id, source.itemKind, at - maxAge)
    const items: FeedItem[] = []
    for (const row of rows) {
      if (!used.has(row.id)) items.push(rowToItem(row))
      if (items.length === 60) break
    }
    if (source.roundup.order) items.sort(source.roundup.order)
    // One story per desk in turn, like the pushed roundup.
    const desks = new Map<string, FeedItem[]>()
    for (const i of items) {
      const k = i.data.outlet || ''
      if (!desks.has(k)) desks.set(k, [])
      desks.get(k).push(i)
    }
    const queues = [...desks.values()]
    const interleaved: FeedItem[] = []
    for (let n = 0; queues.some((q) => q.length > n); n += 1) for (const q of queues) if (q[n]) interleaved.push(q[n])
    const data: any = def.compose(interleaved.slice(0, source.roundup.lines * 3))
    if (!data || data.lines.length < (source.roundup.minLines ?? 2)) continue
    const lines = data.lines.slice(0, source.roundup.lines)
    const card = { ...data, type: def.type, lines, sourceId: source.id }
    if (def.type === 'roundup') {
      const cover = lines.find((line) => items.some((item) => item.id === line.itemId && item.data.image))
      if (cover) card.coverItem = cover.itemId
    }
    if (source.topic) topics.push({ ...card, label: source.label, ...source.topic })
    else out.push(card)
  }
  topics.sort((a, b) => (last.get(a.sourceId) || 0) - (last.get(b.sourceId) || 0))
  const personal = topics.filter((t) => !t.discovery).slice(0, 3)
  const discovery = topics.filter((t) => t.discovery).slice(0, 1)
  return [...personal, ...discovery, ...out]
}
