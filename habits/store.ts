import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

type DayEdit = { id: string; digest: string; replay: boolean }

// Keep only a fingerprint of the request, including its habit and date. A
// reordered JSON object is the same edit, including inside the breakdown.
function fingerprint(args: object) {
  const json = JSON.stringify(args, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
  return createHash('sha256').update(json).digest('base64url')
}

// The bridge serializes each read/change/write in queueHabitsWrite. Receipts
// belong to the file, outside the editable habit definitions and day entries.
// Keep them through deletes, normalized saves and hand edits that omit the map.
export function createHabitFile(path: string, warn: (message: string) => void) {
  let receipts = {}
  let dayEdits: Record<string, string> = {}
  const dir = dirname(path)

  async function read() {
    let raw
    try {
      raw = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      raw = {}
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid habits file')
    const saved = raw.practiceReceipts
    if (saved !== undefined && (!saved || typeof saved !== 'object' || Array.isArray(saved))) {
      throw new Error('Invalid practice receipts')
    }
    receipts = { ...saved, ...receipts }
    const edits = raw.dayEditReceipts
    if (edits !== undefined && (!edits || typeof edits !== 'object' || Array.isArray(edits))) {
      throw new Error('Invalid day edit receipts')
    }
    dayEdits = { ...edits, ...dayEdits }
    return raw
  }

  // Called after read() in the write queue. Bind the ID only at rename so a
  // rejected request or failed commit can still be corrected and retried.
  function prepareDayEdit(args): DayEdit | undefined {
    const id = args.editId
    if (id === undefined) return
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) {
      throw Object.assign(new Error('Invalid day edit ID'), { status: 400 })
    }
    const digest = fingerprint(args)
    const replay = Object.hasOwn(dayEdits, id)
    if (replay && dayEdits[id] !== digest) {
      throw Object.assign(new Error('The previous edit was saved. Refresh and reopen this day to make another change.'), { status: 409 })
    }
    return { id, digest, replay }
  }

  // Open before the commit point. After rename an ordinary delta is final,
  // even if syncing or closing the directory fails. Practice has an idempotent
  // retry and requires a successful sync, including on replay after a restart.
  async function commit(durable: boolean, replace?: () => Promise<void>) {
    const directory = process.platform === 'win32' ? null : await open(dir, 'r')
    try {
      await replace?.()
      try {
        await directory?.sync()
      } catch (error) {
        if (durable) throw error
        warn('Habit edit committed but directory sync failed')
      }
    } finally {
      await directory?.close().catch(() => warn('Could not close the habits directory'))
    }
  }

  async function write(state, { durable = false, edit }: { durable?: boolean; edit?: DayEdit } = {}) {
    const next = { ...state.practiceReceipts, ...receipts }
    const nextEdits = edit ? { ...dayEdits, [edit.id]: edit.digest } : dayEdits
    const document = { ...state, updatedAt: new Date().toISOString() }
    if (Object.keys(next).length) document.practiceReceipts = next
    if (Object.keys(nextEdits).length) document.dayEditReceipts = nextEdits
    await mkdir(dir, { recursive: true })
    await commit(durable, async () => {
      const tmp = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(tmp, JSON.stringify(document, null, 2), { mode: 0o600, flush: true })
        await rename(tmp, path)
        receipts = next
        dayEdits = nextEdits
      } catch (error) {
        await rm(tmp, { force: true })
        throw error
      }
    })
  }

  async function confirmReceipt(raw, key: string) {
    // A hand edit may have omitted a known receipt. Restore it before
    // acknowledging it, or a restart would permit a second addition.
    if (!Object.hasOwn(raw.practiceReceipts ?? {}, key)) return write(raw, { durable: true })
    await commit(true)
  }

  return { read, write, prepareDayEdit, receipt: (key: string) => receipts[key], confirmReceipt }
}
