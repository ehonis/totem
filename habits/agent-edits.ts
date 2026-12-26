import { randomUUID } from 'node:crypto'
import { validDate } from './practice.ts'

type Edit = { action: 'log' | 'create' | 'update' | 'reorder'; id?: string; [key: string]: any }

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid habit edit. No habit changes saved.')
}

const id = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v)
const numberOrClear = (v: unknown) => v === null || Number.isFinite(v)
const object = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v)

// No arbitrary routes, credentials, imports, linked-app fields or history deletion.
function validate(edit: Edit) {
  check(object(edit))
  const keys = Object.keys(edit)
  const only = (...allowed: string[]) => keys.every(k => k === 'action' || allowed.includes(k))
  if (edit.action === 'log') {
    check(id(edit.id) && validDate(edit.date) && keys.length > 3)
    check(only('id', 'date', 'count', 'delta', 'note', 'skipped', 'value', 'parts', 'complete'))
    if ('delta' in edit) check(Number.isInteger(edit.delta) && Math.abs(edit.delta) <= 999 && !('count' in edit))
    if ('count' in edit) check(Number.isInteger(edit.count) && edit.count >= 0 && edit.count <= 999)
    if ('note' in edit) check(typeof edit.note === 'string' && edit.note.length <= 500)
    if ('skipped' in edit) check(typeof edit.skipped === 'boolean')
    if ('complete' in edit) check(typeof edit.complete === 'boolean')
    if ('value' in edit) check(numberOrClear(edit.value))
    if ('parts' in edit) {
      check(object(edit.parts) && Object.entries(edit.parts).every(([k, v]) => id(k) && numberOrClear(v)))
    }
    return
  }
  if (edit.action === 'reorder') {
    check(only('ids') && Array.isArray(edit.ids) && edit.ids.every(id))
    return
  }
  check(edit.action === 'create' || edit.action === 'update')
  check(only('name', 'description', 'target', 'cadence', 'when', 'parentId', 'id', 'archived'))
  if (edit.action === 'create') check('name' in edit && !('id' in edit) && !('archived' in edit))
  else check(id(edit.id) && keys.length > 2)
  if ('name' in edit) check(typeof edit.name === 'string' && edit.name.trim() && edit.name.length <= 80)
  if ('description' in edit) check(typeof edit.description === 'string' && edit.description.length <= 300)
  if ('target' in edit) check(Number.isInteger(edit.target) && edit.target >= 1 && edit.target <= 50)
  if ('archived' in edit) check(typeof edit.archived === 'boolean')
  if ('when' in edit) check(['any', 'morning', 'night'].includes(edit.when))
  if ('parentId' in edit) check(edit.parentId === null || id(edit.parentId))
}

// Only a final answer from the specific writable run given this marker can
// request an edit. A transcript, old answer or ordinary chat has no such grant.
export function habitReply(save: (edits: Edit[]) => Promise<string[]>) {
  const marker = `HABIT_EDITS_${randomUUID()}:`
  const rules =
    'Read the file for ids. Send habit changes only through this reply. Never edit the file or contact the API. ' +
    'Only for habits the owner reported, include one line, using this exact prefix and a JSON array: ' +
    `${marker} [{"action":"log","id":"read","date":"YYYY-MM-DD","delta":1}]. ` +
    'Use the local day it happened, never a future date. Only send changed fields. Use delta for count changes, ' +
    'note for a comment, skipped for a skip, complete for a group. Set count, value or parts only for explicit totals or clears. ' +
    'Skip linked and WHOOP-filled habits. ' +
    'For explicit definition requests use action create with name, update with id and changed fields ' +
    '(name, description, cadence, target, when, parentId or archived), or reorder with ids. ' +
    'Omit the line when there are no edits or you need clarification. The bridge confirms what it saved.'

  async function finish(reply: string) {
    const lines = reply.split(/\r?\n/)
    const requests = lines.filter(line => line.trim().startsWith('HABIT_EDITS_'))
    if (!requests.length) {
      check(!reply.includes(marker))
      return reply
    }
    check(requests.length === 1 && requests[0].trim().startsWith(marker) && !/^\s*NEED_INPUT:/im.test(reply))
    const raw = requests[0].trim().slice(marker.length)
    check(raw.length <= 16_384)
    let edits: Edit[]
    try { edits = JSON.parse(raw) } catch { throw new Error('Unreadable habit edits. No habit changes saved.') }
    check(Array.isArray(edits) && edits.length > 0 && edits.length <= 32)
    for (const edit of edits) validate(edit)
    const answer = lines.filter(line => line !== requests[0]).join('\n').trim()
    const saved = await save(edits)
    return [`Saved habit changes for ${saved.join(', ')}.`, answer].filter(Boolean).join('\n')
  }
  return { rules, finish, hasMarker: (reply: string) => reply.includes(marker) }
}
