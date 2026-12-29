// home/alarms/store.ts — Totem's mirror of the alarms: data/home-alarms.json.
//
// The mirror holds each alarm's full spec (what the editor shows) and the little the
// engine must remember across a restart: which automations Totem created in HA (the
// only ones a re-sync may delete), the last away days written, and, per alarm, the
// last ring HA reported, when it was armed, and the backup's attempts and ring, so
// nothing rings twice.
// Written whole, atomically (temp file + rename), 0600.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const empty = () => ({ version: 1, alarms: [], installed: [], awayDays: null, rings: {}, meta: {} })

export function createAlarmStore({ file, log = () => {} }: { file: string; log?: (msg: string) => void }) {
  if (!file) throw new TypeError('createAlarmStore requires file')
  let data = empty()
  let unreadable = false

  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    data = {
      ...empty(),
      alarms: Array.isArray(parsed?.alarms) ? parsed.alarms.filter((a) => a && typeof a.id === 'string') : [],
      installed: Array.isArray(parsed?.installed) ? parsed.installed.filter((id) => typeof id === 'string') : [],
      awayDays: typeof parsed?.awayDays === 'string' ? parsed.awayDays : null,
      rings: parsed?.rings && typeof parsed.rings === 'object' && !Array.isArray(parsed.rings) ? parsed.rings : {},
      meta: parsed?.meta && typeof parsed.meta === 'object' && !Array.isArray(parsed.meta) ? parsed.meta : {},
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // A hand edit that no longer parses is not overwritten: writes refuse until it is fixed.
      unreadable = true
      log(`home alarms: ${file} is not valid JSON (${e.message}); alarms are read-only until it is fixed`)
    }
  }

  function save() {
    if (unreadable) throw Object.assign(new Error(`${file} is not valid JSON; fix or remove it first`), { status: 500, code: 'mirror_unreadable' })
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, file)
  }

  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))

  return {
    list: () => clone(data.alarms),
    get: (id) => clone(data.alarms.find((a) => a.id === id) || null),
    /** Commit a spoken list and arm all its backups in the same file replacement. */
    addMany(alarms, armedAt, spentIds) {
      const before = data
      data = clone(data)
      data.alarms = data.alarms.filter((a) => !spentIds.includes(a.id))
      for (const id of spentIds) delete data.rings[id]
      for (const alarm of alarms) {
        data.alarms.push(clone(alarm))
        data.rings[alarm.id] = { armedAt }
      }
      try { save() } catch (e) { data = before; throw e }
    },
    /** One file replacement, so a cancel is never half saved. */
    cancelMany(deleted, replaced, armedAt) {
      const before = data
      data = clone(data)
      data.alarms = data.alarms.filter((a) => !deleted.includes(a.id)).map((a) => clone(replaced.find((r) => r.id === a.id) || a))
      for (const id of deleted) delete data.rings[id]
      for (const a of replaced) data.rings[a.id] = { ...(data.rings[a.id] || {}), armedAt }
      try { save() } catch (e) { data = before; throw e }
    },
    /** Insert or replace by id. */
    put(alarm) {
      const i = data.alarms.findIndex((a) => a.id === alarm.id)
      if (i >= 0) data.alarms[i] = clone(alarm)
      else data.alarms.push(clone(alarm))
      save()
    },
    remove(id) {
      const before = data.alarms.length
      data.alarms = data.alarms.filter((a) => a.id !== id)
      delete data.rings[id]
      if (data.alarms.length !== before) save()
    },
    installed: () => [...data.installed],
    setInstalled(ids) {
      const next = [...new Set(ids)].sort()
      if (next.join() === [...data.installed].sort().join()) return
      data.installed = next
      save()
    },
    awayDays: () => data.awayDays,
    setAwayDays(value) { data.awayDays = value; save() },
    /** Engine bookkeeping that is not about one alarm: { lastBedtime }. */
    meta: () => ({ ...data.meta }),
    setMeta(patch) { data.meta = { ...data.meta, ...patch }; save() },
    /** Per alarm: { armedAt, haRangAt, handled, backupRang, backupTries: { day, n } }. */
    rings: (id) => ({ ...(data.rings[id] || {}) }),
    setRings(id, patch) { data.rings[id] = { ...(data.rings[id] || {}), ...patch }; save() },
  }
}
