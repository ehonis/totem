// chat/projects.ts — chat projects: a shared home for related chats.
//
// A project is what Claude and ChatGPT call one: chats that share a default
// account and model, standing instructions, a set of files, and a memory. Every
// chat in a project is told about all of it, so nothing has to be uploaded or
// explained twice. What the chats share is deliberate and small:
//
//   instructions — written by the owner, sent with every turn.
//   memory       — a Markdown file the agent keeps up to date (decisions, facts,
//                  preferences learned in the project). The owner can edit it too.
//   files        — uploads (chat/uploads.ts ids). Anything attached in a project
//                  chat and every document the agent makes in one is added here.
//
// Chats do not read each other's transcripts; the memory is how one chat's
// conclusions reach the next.
//
// Folders: a project may sit inside one top-level project (`parentId`; one level
// only). A folder is a project in every other way, with its own instructions,
// memory and files. Its chats also read the parent's, but write only to the
// folder's, so a side topic never leaks into the main project. The owner moves
// what should be shared up by hand: memory entries (moveMemoryEntries) and files.
//
// Archiving: a project or folder is never deleted. Archiving one (`archivedAt`)
// puts it away whole, with its files, memory and chats, and a project's folders
// go with it; Settings → Archive brings it back as it was. `list()` is what is in
// use (archived ones and the folders of an archived project left out), so every
// picker, the chats panel and the agents' tools pass over it; `get()` still reads
// it, so a chat inside one keeps its context if the owner opens it from search.
//
// Layout: <dir>/<id>/project.json + <dir>/<id>/memory.md. The memory is a file,
// not a field, because the agent edits it with its own file tools.
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const validProjectId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)
const validUploadId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id)

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)

const FILE_SOURCES = new Set(['upload', 'chat', 'agent'])
const FILE_KINDS = new Set(['image', 'file', 'text'])

const LEGACY_PRESETS = new Set(['auto', 'instant', 'thinking'])

function normalizeModelSettings(settings) {
  if (!settings || typeof settings !== 'object') return null
  // Auto, Instant and Thinking are gone; a choice saved under one of them never
  // named the model, so drop it and let the chat fall back to the default.
  if (LEGACY_PRESETS.has(settings.preset)) return null
  const out = {}
  for (const key of ['modelId', 'speed', 'effort', 'context', 'access']) {
    if (typeof settings[key] === 'string' && settings[key].length <= 80) out[key] = settings[key]
  }
  return Object.keys(out).length ? out : null
}

export function normalizeProjectFile(f) {
  if (!f || typeof f !== 'object' || !validUploadId(f.id)) return null
  const out: Record<string, any> = {
    id: f.id,
    name: str(f.name, 200) || 'file',
    mime: str(f.mime, 120) || 'application/octet-stream',
    size: num(f.size),
    kind: FILE_KINDS.has(f.kind) ? f.kind : 'file',
    source: FILE_SOURCES.has(f.source) ? f.source : 'upload',
    addedAt: num(f.addedAt) || Date.now(),
  }
  // The chat it came from, so the Files tab can say "from Plan the launch".
  if (typeof f.threadId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(f.threadId)) out.threadId = f.threadId
  return out
}

function normalizeProject(raw, id) {
  const now = Date.now()
  const out: Record<string, any> = {
    id,
    name: str(raw?.name, 80).trim() || 'Untitled project',
    instructions: str(raw?.instructions, 8000),
    files: Array.isArray(raw?.files) ? raw.files.map(normalizeProjectFile).filter(Boolean).slice(0, 500) : [],
    createdAt: num(raw?.createdAt) || now,
    updatedAt: num(raw?.updatedAt) || now,
  }
  // One of chat/thread-icons.ts's names.
  if (typeof raw?.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(raw.icon)) out.icon = raw.icon
  // An uploaded picture (a chat/uploads.ts id) worn instead of the icon.
  if (validUploadId(raw?.image)) out.image = raw.image
  if (typeof raw?.provider === 'string' && /^[a-z0-9_-]{1,80}$/i.test(raw.provider)) out.provider = raw.provider
  if (validProjectId(raw?.parentId) && raw.parentId !== id) out.parentId = raw.parentId
  if (num(raw?.archivedAt)) out.archivedAt = num(raw.archivedAt)
  const ms = normalizeModelSettings(raw?.modelSettings)
  if (ms) out.modelSettings = ms
  return out
}

const EDITABLE = ['name', 'instructions', 'icon', 'image', 'provider', 'modelSettings']

/**
 * The account and model a new chat in this project or folder starts on: the
 * folder's own default, else its parent project's; null when neither has one,
 * and the chat takes the default in Settings → Providers. A project's default is its
 * `provider` (with `modelSettings` for that account); `usable` passes over an
 * account that is no longer enabled. projectDefault in web/src/chat/store.ts
 * (and the app's copy) is the browser's twin; keep them in step.
 */
export function projectModelDefault(projects, projectId, { usable = () => true }: { usable?: (provider: string) => boolean } = {}) {
  const own = projectId ? (projects || []).find((p) => p.id === projectId) : null
  if (!own) return null
  const parent = own.parentId ? projects.find((p) => p.id === own.parentId) : null
  for (const p of [own, parent]) {
    if (p?.provider && usable(p.provider)) return { provider: p.provider, modelSettings: p.modelSettings || null }
  }
  return null
}

// A memory file as entries: each top-level bullet (with its indented lines) or
// paragraph, under the heading it sits beneath. web/src/chat/memoryEntries.ts is
// the browser's twin; keep the two in step.
export function memoryEntries(text) {
  const lines = String(text || '').split('\n')
  const out = []
  let heading = ''
  let cur = null
  const close = (end) => { if (cur) { cur.end = end; cur.text = lines.slice(cur.start, end).join('\n').trimEnd(); out.push(cur); cur = null } }
  lines.forEach((line, i) => {
    if (/^#{1,6}\s/.test(line)) { close(i); heading = line.trim(); return }
    if (!line.trim()) { close(i); return }
    const bullet = /^\s{0,1}([-*+]|\d+[.)])\s/.test(line)
    if (cur && (!bullet || /^\s{2,}/.test(line))) return
    close(i)
    cur = { heading, start: i }
  })
  close(lines.length)
  return out
}

/**
 * Move entries (matched by their text) from one memory file's text to another's.
 * An entry lands under the same heading in the target, which is made if missing;
 * a heading left with nothing under it in the source goes. Returns both texts.
 */
export function moveMemoryEntries(fromText, toText, texts) {
  const want = new Set((texts || []).map((t) => String(t).trimEnd()))
  const picked = memoryEntries(fromText).filter((e) => want.has(e.text))
  if (!picked.length) return { from: fromText, to: toText, moved: 0 }
  const src = String(fromText || '').split('\n')
  for (const e of [...picked].reverse()) src.splice(e.start, e.end - e.start)
  // A heading this move emptied goes too (the next thing under it is another heading or the end).
  const emptied = new Set(picked.map((e) => e.heading).filter(Boolean))
  const kept = src.filter((line, i) => {
    if (!emptied.has(line.trim())) return true
    const next = src.slice(i + 1).find((l) => l.trim())
    return !!next && !/^#{1,6}\s/.test(next)
  })
  const from = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()

  const dst = String(toText || '').replace(/\s+$/, '').split('\n').filter((l, i, a) => a.length > 1 || l)
  for (const heading of [...new Set(picked.map((e) => e.heading))]) {
    const block = picked.filter((e) => e.heading === heading).map((e) => e.text)
    const at = heading ? dst.findIndex((l) => l.trim() === heading) : -1
    if (heading && at < 0) {
      if (dst.length) dst.push('')
      dst.push(heading, ...block)
    } else if (!heading) {
      // Unheaded entries go at the top, before the first heading.
      const first = dst.findIndex((l) => /^#{1,6}\s/.test(l))
      if (first < 0) dst.push(...block)
      else dst.splice(first, 0, ...block, '')
    } else {
      let end = at + 1
      while (end < dst.length && !/^#{1,6}\s/.test(dst[end])) end++
      while (end > at + 1 && !dst[end - 1].trim()) end--
      dst.splice(end, 0, ...block)
    }
  }
  return { from, to: dst.join('\n').trim(), moved: picked.length }
}

export function createProjectStore({ dir }: { dir?: string } = {}) {
  if (!dir) throw new TypeError('createProjectStore requires dir')
  const folder = (id) => join(dir, id)
  const memoryPath = (id) => join(folder(id), 'memory.md')

  // One writer per project: a turn adding its documents and the owner removing
  // a file both read-modify-write project.json.
  const locks = new Map()
  function withLock(id, fn) {
    const prev = locks.get(id) || Promise.resolve()
    const next = prev.then(fn, fn)
    const settled = next.catch(() => {})
    locks.set(id, settled)
    settled.then(() => { if (locks.get(id) === settled) locks.delete(id) })
    return next
  }

  const missing = (e) => e?.code === 'ENOENT' || e?.code === 'ENOTDIR' // ENOTDIR: a stray file beside the projects
  const unreadable = (id, why) => Object.assign(new Error(`The files of project ${id} could not be read, so they were left as they are: ${why}`), { code: 'PROJECT_UNREADABLE' })

  // Null only when there is no such project; one that is there but cannot be read throws.
  async function rawRead(id) {
    if (!validProjectId(id)) return null
    let raw
    try { raw = JSON.parse(await readFile(join(folder(id), 'project.json'), 'utf8')) } catch (e) {
      if (missing(e)) return null
      throw unreadable(id, e?.message || e)
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.files ?? [])) throw unreadable(id, 'it does not hold a project')
    return raw
  }

  async function rawWrite(project) {
    await mkdir(folder(project.id), { recursive: true })
    const tmp = join(folder(project.id), `project.${randomUUID()}.tmp`)
    await writeFile(tmp, JSON.stringify(project, null, 2))
    await rename(tmp, join(folder(project.id), 'project.json'))
    return project
  }

  async function get(id) {
    const raw = await rawRead(id)
    return raw ? normalizeProject(raw, id) : null
  }

  /**
   * Every project and folder, archived ones included. One that cannot be read is left
   * out, or fails the list when `every` is set, for a caller that must not miss one.
   */
  async function listAll({ every = false }: { every?: boolean } = {}) {
    let names = []
    try { names = await readdir(dir) } catch (e) {
      if (e?.code === 'ENOENT') return []
      throw e
    }
    const out = []
    for (const name of names) {
      try {
        const p = await get(name)
        if (p) out.push(p)
      } catch (e) { if (every) throw e }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  /** The projects and folders in use: not archived, nor inside an archived project. */
  async function list() {
    const all = await listAll()
    return all.filter((p) => !archivedIn(all, p))
  }

  /** A project or folder that is in use, or null (missing or archived). */
  async function active(id) {
    const p = await get(id)
    if (!p || p.archivedAt) return null
    if (p.parentId && (await get(p.parentId))?.archivedAt) return null
    return p
  }

  async function create(body: Record<string, any> = {}) {
    const id = randomUUID().replace(/-/g, '').slice(0, 20)
    const now = Date.now()
    // A folder's parent is fixed when it is made (the caller checks it is top-level).
    const project = normalizeProject({ ...Object.fromEntries(EDITABLE.map((k) => [k, body[k]])), parentId: body.parentId, createdAt: now, updatedAt: now }, id)
    await rawWrite(project)
    await writeFile(memoryPath(id), '')
    return project
  }

  function update(id, fn) {
    if (!validProjectId(id)) throw Object.assign(new Error('bad project id'), { status: 400 })
    return withLock(id, async () => {
      const raw = await rawRead(id)
      if (!raw) throw Object.assign(new Error('project not found'), { status: 404 })
      const project = normalizeProject(raw, id)
      const out = await fn(project)
      project.updatedAt = Date.now()
      await rawWrite(normalizeProject(project, id))
      return out === undefined ? normalizeProject(project, id) : out
    })
  }

  /** Owner edits. `null`/'' clears provider, model settings, icon and image. */
  const patch = (id, body = {}) => update(id, (p) => {
    for (const key of EDITABLE) {
      if (!(key in body)) continue
      if (body[key] === null || body[key] === '') delete p[key]
      else p[key] = body[key]
    }
  })

  /** Add files (deduplicated by upload id). Returns the ones that were new. */
  const addFiles = (id, files) => update(id, (p) => {
    const have = new Set(p.files.map((f) => f.id))
    const added = []
    for (const f of files || []) {
      const file = normalizeProjectFile({ addedAt: Date.now(), ...f })
      if (!file || have.has(file.id)) continue
      have.add(file.id)
      p.files.push(file)
      added.push(file)
    }
    return added
  })

  /** Remove files from the project. Returns the removed entries. */
  const removeFiles = (id, ids) => update(id, (p) => {
    const drop = new Set(ids)
    const removed = p.files.filter((f) => drop.has(f.id))
    p.files = p.files.filter((f) => !drop.has(f.id))
    return removed
  })

  /** The whole memory file, however long: the owner saves it, and entries move between folders, from this. */
  async function readMemory(id) {
    if (!validProjectId(id)) return ''
    try { return await readFile(memoryPath(id), 'utf8') } catch (e) {
      if (missing(e)) return ''
      throw unreadable(id, e?.message || e)
    }
  }

  async function writeMemory(id, text) {
    if (!(await rawRead(id))) throw Object.assign(new Error('project not found'), { status: 404 })
    await readMemory(id) // throws when what is there cannot be read, so it is not replaced unseen
    await writeFile(memoryPath(id), String(text || ''))
  }

  /** Put a project (with its folders) or a folder away. Refused when it is not in use. */
  async function archive(id) {
    if (!(await active(id))) throw Object.assign(new Error((await get(id)) ? 'that is already archived' : 'project not found'), { status: (await get(id)) ? 409 : 404 })
    return update(id, (p) => { p.archivedAt = Date.now() })
  }

  /** Bring an archived project or folder back. A folder whose project is archived waits for the project. */
  async function restore(id) {
    const p = await get(id)
    if (!p) throw Object.assign(new Error('project not found'), { status: 404 })
    if (!p.archivedAt) throw Object.assign(new Error('that is not archived'), { status: 409 })
    if (p.parentId && (await get(p.parentId))?.archivedAt) throw Object.assign(new Error('its project is archived; restore the project first'), { status: 409 })
    return update(id, (x) => { delete x.archivedAt })
  }

  /** Every upload id any project holds (archived ones too), so thread cleanup and the orphan sweep leave them be. */
  async function fileIds() {
    const ids = new Set()
    for (const p of await listAll({ every: true })) {
      for (const f of p.files) ids.add(f.id)
      if (p.image) ids.add(p.image)
    }
    return ids
  }

  return { list, listAll, get, active, create, patch, update, addFiles, removeFiles, readMemory, writeMemory, memoryPath, archive, restore, fileIds }
}

/** Is this project put away: archived itself, or a folder of an archived project? */
export function archivedIn(projects, p) {
  if (!p) return false
  if (p.archivedAt) return true
  const parent = p.parentId ? projects.find((x) => x.id === p.parentId) : null
  return !!parent?.archivedAt
}
