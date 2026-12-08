// What the composer's `$` menu says about each destination (destinations.ts), and
// the question "New folder …" asks before anything is made. Pure, so the web's
// menu (Composer.tsx, NewFolderConfirm.tsx) and the iPhone app's read the same
// words: copied byte for byte to mobile/src/lib/chat/destinationRows.ts, checked
// by mobile/src/lib/chat/destinations.shared.test.mjs.
import type { Destination } from './destinations'
import type { Project } from './types'
import { dueLabel } from '../work/groups.ts'

export type NewFolder = Extract<Destination, { kind: 'new-folder' }>

/** One-step picks that change how the chat starts or what the box is, grouped first. */
const QUICK = new Set<Destination['kind']>(['new-task', 'ghost', 'leave-ghost', 'pin'])
/** Picks that leave the draft where it is, so a file still uploading doesn't hold them. */
const STAYS = new Set<Destination['kind']>(['new-task', 'model', 'pin', 'snooze'])
export const stays = (d: Destination) => STAYS.has(d.kind) || (d.kind === 'leave-ghost' && d.started)

/** Why a pick that moves the draft must wait ('' when it need not): its files are still on their way. */
export const placeHeldBy = (uploading: boolean, failed: boolean) => (uploading ? 'Waiting for uploads' : failed ? 'Retry or remove failed uploads first' : '')

/**
 * The `$` menu's rows in order: the places, then the `$` skills the term matches. A
 * skill named exactly as typed (`$morning`) comes before the offer to make a folder
 * by that name, which then ends the menu.
 */
export function menuRows<C extends { cmd: string }>(places: readonly Destination[], skills: readonly C[], term: string) {
  const dest = (d: Destination) => ({ kind: 'dest' as const, d })
  const cmd = (c: C) => ({ kind: 'cmd' as const, c })
  const exact = !!term && skills.some((c) => c.cmd.toLowerCase() === `$${term.toLowerCase()}`)
  if (!exact) return [...places.map(dest), ...skills.map(cmd)]
  const folder = (d: Destination) => d.kind === 'new-folder'
  return [...places.filter((d) => !folder(d)).map(dest), ...skills.map(cmd), ...places.filter(folder).map(dest)]
}

/** The heading a row sits under; a new heading starts wherever it changes. */
export function destGroup(d: Destination) {
  if (QUICK.has(d.kind)) return 'Quick actions'
  if (d.kind === 'snooze') return 'Send it, back later'
  if (d.kind === 'model') return 'Start on a model'
  if (d.kind === 'new-folder') return 'Make a folder'
  if (d.kind === 'task') return 'Start it for a task'
  return 'Start it in'
}

/** A row's name: `New folder “Taxx”`, `Snooze · Tomorrow`, else the place's, task's or model's own. */
export function destTitle(d: Destination) {
  if (d.kind === 'new-folder') return `New ${d.parent ? 'folder' : 'project'} “${d.name}”`
  if (d.kind === 'snooze') return `Snooze · ${d.name}`
  return d.name
}

/**
 * The row's second line. `here`: the project or folder the new chat is in now;
 * `forTask`: it is being started for a task; `sheetName`: the shared sheet's title.
 */
export function destDesc(d: Destination, { sheetName = '', here, forTask = false, now = new Date() }: { sheetName?: string; here?: Project; forTask?: boolean; now?: Date } = {}) {
  if (d.kind === 'new-task') return here ? `Type it here, filed in ${here.name}, then chat about it` : 'Type it here, then start a chat for it'
  if (d.kind === 'ghost') return here || forTask ? 'Not kept: moves to Home, gone at midnight' : 'Not kept: gone at midnight, or as soon as you settle it'
  if (d.kind === 'leave-ghost') return d.started ? 'Kept after midnight, like any other chat' : 'Kept: an ordinary chat at Home'
  if (d.kind === 'new-folder') return d.parent ? `New folder in ${d.parent.name}, then start the chat in it` : 'New project, then start the chat in it'
  if (d.kind === 'model') return d.note ? `${d.provider.name} · ${d.note}` : d.provider.name
  if (d.kind === 'pin') return 'Pinned to the top of your chats once it starts'
  if (d.kind === 'snooze') return `Sends now; stays in Snoozed until ${d.when}, even once answered`
  if (d.kind === 'home') return 'Chats in no project'
  if (d.kind === 'project') return d.parent ? `Folder in ${d.parent.name}` : 'Project'
  const due = d.task.dueDate ? dueLabel(d.task.dueDate, now) : null
  const where = d.task.kind === 'sheet' ? sheetName || 'Shared sheet' : 'Task'
  return due ? `${where} · ${due.text}` : where
}

// --- "New folder …" asks first -------------------------------------------------

/** The name as it will be made: trimmed, runs of spaces as one, at most 80 characters. */
export const cleanFolderName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, 80)

/** A place already called that, where the new one would go (a folder beside it, or a project). */
export function sameNamed(projects: readonly Project[], d: NewFolder, name: string) {
  const want = cleanFolderName(name).toLowerCase()
  if (!want) return undefined
  return projects.find((p) => (p.parentId ?? null) === (d.parent?.id ?? null) && p.name.trim().toLowerCase() === want)
}

/**
 * The question a picked "New folder …" row asks, for the name as it stands:
 * "Create folder “Taxx” in Acme?", or, named like a place already there,
 * "“Harbor” is already in Acme. Start the chat there?" with Start there for Create.
 * `ready`: the button can go (a name, and no files still on their way).
 */
export function folderQuestion(d: NewFolder, name: string, existing: Project | undefined, held = '') {
  const what: 'folder' | 'project' = d.parent ? 'folder' : 'project'
  const shown = cleanFolderName(name)
  const question = existing
    ? `“${existing.name}” is already ${d.parent ? `in ${d.parent.name}` : 'a project'}. Start the chat there?`
    : shown
    ? `Create ${what} “${shown}”${d.parent ? ` in ${d.parent.name}` : ''}?`
    : `Name the new ${what}`
  return { what, shown, question, action: existing ? 'Start there' : 'Create', label: `${what === 'folder' ? 'Folder' : 'Project'} name`, ready: !!shown && !held }
}

/**
 * What Create hands on: the place already called that (Start there), else the
 * folder or project to make under the cleaned name. Null for an empty name.
 */
export function folderPick(projects: readonly Project[], d: NewFolder, name: string): Destination | null {
  const clean = cleanFolderName(name)
  if (!clean) return null
  const existing = sameNamed(projects, d, clean)
  if (!existing) return { ...d, name: clean }
  const parent = existing.parentId ? projects.find((p) => p.id === existing.parentId) : undefined
  return { kind: 'project', key: `p:${existing.id}`, name: existing.name, project: existing, ...(parent ? { parent } : {}) }
}
