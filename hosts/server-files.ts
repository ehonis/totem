// Totem's own files, for an agent running on another computer (docs/agent-hosts.md).
//
// An agent on the owner's laptop cannot open the server's memory, a project's
// memory file or this chat's earlier files with its own tools: they are on the
// server. These tools, on the run's own endpoint (/agent-mcp), give it exactly
// what a local run's path rules give a local agent (`allowWrite` and
// `readOnlyPaths` in bridge.ts), and nothing more: reads under `read` roots,
// writes under `write` roots, never a `.git` folder, never through a symlink out.
// `fetchHere` copies a server file to the computer the agent runs on.

import { lstat, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'

export const SERVER_READ = 'server_read'
export const SERVER_WRITE = 'server_write'
export const SERVER_EDIT = 'server_edit'
export const SERVER_LIST = 'server_list'
export const SERVER_FETCH = 'server_fetch'
export const SERVER_FILE_TOOL_NAMES = Object.freeze([SERVER_READ, SERVER_WRITE, SERVER_EDIT, SERVER_LIST, SERVER_FETCH])

const READ_TEXT_MAX = 256 * 1024
const WRITE_MAX = 1024 * 1024
const IMAGE_MAX = 5 * 1024 * 1024
const LIST_MAX = 500
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

const path = { type: 'string', description: 'Absolute path on Totem\'s server, as the prompt names it.' }
const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const rw = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }

export const SERVER_FILE_DESCRIPTORS = Object.freeze([
  { name: SERVER_READ, title: 'Read a file on Totem\'s server', annotations: { title: 'Read a file on Totem\'s server', ...ro },
    description: 'Read a text file (or look at an image) on Totem\'s server: the owner\'s memory, a project\'s memory or files, this chat\'s earlier files. Your own file tools cannot see these paths.',
    inputSchema: { type: 'object', properties: { path, offset: { type: 'integer', minimum: 1, description: 'First line to read (1-based).' }, limit: { type: 'integer', minimum: 1, description: 'How many lines.' } }, required: ['path'] } },
  { name: SERVER_LIST, title: 'List a folder on Totem\'s server', annotations: { title: 'List a folder on Totem\'s server', ...ro },
    description: 'List a folder on Totem\'s server (the owner\'s memory, this chat\'s earlier files).',
    inputSchema: { type: 'object', properties: { path, depth: { type: 'integer', minimum: 1, maximum: 3, description: 'How many levels down (default 1).' } }, required: ['path'] } },
  { name: SERVER_WRITE, title: 'Write a file on Totem\'s server', annotations: { title: 'Write a file on Totem\'s server', ...rw },
    description: 'Create or replace a text file on Totem\'s server, only where the prompt says you may keep notes (memory files).',
    inputSchema: { type: 'object', properties: { path, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: SERVER_EDIT, title: 'Edit a file on Totem\'s server', annotations: { title: 'Edit a file on Totem\'s server', ...rw },
    description: 'Replace one exact piece of text in a file on Totem\'s server (read it first). old_string must appear exactly once unless replace_all is true.',
    inputSchema: { type: 'object', properties: { path, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] } },
  { name: SERVER_FETCH, title: 'Copy a file from Totem\'s server here', annotations: { title: 'Copy a file from Totem\'s server here', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: 'Copy a file from Totem\'s server (a project file, a spreadsheet, a PDF) to the computer you are running on, to open it with your own tools. Answers with the path here.',
    inputSchema: { type: 'object', properties: { path }, required: ['path'] } },
])

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) })

const inside = (root, p) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep)

async function real(p) { try { return await realpath(p) } catch { return null } }

/** Where an existing path, or the nearest existing folder above a new one, really is. */
async function resolveTarget(p) {
  let cur = resolve(p)
  const rest = []
  for (let i = 0; i < 40; i++) {
    const r = await real(cur)
    if (r) return { real: rest.length ? join(r, ...rest.reverse()) : r, exists: rest.length === 0 }
    const up = dirname(cur)
    if (up === cur) return null
    rest.push(basename(cur))
    cur = up
  }
  return null
}

const unreadable = (p) => new Error(`${p} is there but could not be read, so it was left as it is. Tell the owner.`)

export function createServerFiles({ read = [], write = [], fetchHere = null } = {}) {
  // Roots are compared by their real paths, resolved once per call (they may not exist yet).
  const rootsOf = async (list) => (await Promise.all(list.filter((p) => typeof p === 'string' && isAbsolute(p)).map(async (p) => (await resolveTarget(p))?.real))).filter(Boolean)

  async function check(p, mode) {
    if (typeof p !== 'string' || !isAbsolute(p) || p.includes('\0') || p.length > 2000) throw new Error('Give an absolute path on Totem\'s server.')
    const target = await resolveTarget(p)
    if (!target) throw new Error(`${p} is not on Totem's server.`)
    if (target.real.split(sep).includes('.git')) throw new Error('A .git folder is not open to agents.')
    const roots = await rootsOf(mode === 'write' ? write : [...read, ...write])
    if (!roots.some((r) => inside(r, target.real))) {
      throw new Error(mode === 'write'
        ? `${p} is not a place you may write on Totem's server. Notes go in the memory files the prompt names; files you make for the owner go in the folder on this computer the prompt names.`
        : `${p} is not open to you on Totem's server. Only the paths the prompt names are.`)
    }
    return target
  }

  async function readTool({ path: p, offset, limit }) {
    const t = await check(p, 'read')
    const st = await stat(t.real).catch(() => null)
    if (!st) return text(`${p} does not exist.`, true)
    if (st.isDirectory()) return text(`${p} is a folder; use ${SERVER_LIST}.`, true)
    const mime = IMAGE_MIME[extname(t.real).toLowerCase()]
    if (mime) {
      if (st.size > IMAGE_MAX) return text(`${p} is too large to look at here (${Math.round(st.size / 1024)} KB). Copy it with ${SERVER_FETCH}.`, true)
      return { content: [{ type: 'image', data: (await readFile(t.real)).toString('base64'), mimeType: mime }] }
    }
    if (st.size > 8 * READ_TEXT_MAX && !offset) return text(`${p} is ${Math.round(st.size / 1024)} KB. Read part of it with offset and limit, or copy it here with ${SERVER_FETCH}.`, true)
    const buf = await readFile(t.real)
    if (buf.subarray(0, 8000).includes(0)) return text(`${p} is not a text file. Copy it here with ${SERVER_FETCH} to open it with your own tools.`, true)
    let lines = buf.toString('utf8').split('\n')
    const from = Math.max(1, Number(offset) || 1)
    lines = lines.slice(from - 1, limit ? from - 1 + Number(limit) : undefined)
    let out = lines.join('\n')
    let cut = ''
    if (Buffer.byteLength(out) > READ_TEXT_MAX) { out = out.slice(0, READ_TEXT_MAX); cut = `\n\n[cut at ${READ_TEXT_MAX / 1024} KB: read on with offset]` }
    return text(`${out}${cut}`)
  }

  async function listTool({ path: p, depth = 1 }) {
    const t = await check(p, 'read')
    const st = await stat(t.real).catch(() => null)
    if (!st?.isDirectory()) return text(`${p} is not a folder.`, true)
    const lines = []
    const walk = async (dir, d, prefix) => {
      if (lines.length >= LIST_MAX) return
      let names = []
      try { names = await readdir(dir, { withFileTypes: true }) } catch { return }
      names.sort((a, b) => a.name.localeCompare(b.name))
      for (const e of names) {
        if (lines.length >= LIST_MAX) return
        if (e.name === '.git') continue
        if (e.isDirectory()) {
          lines.push(`${prefix}${e.name}/`)
          if (d < Math.min(3, Number(depth) || 1)) await walk(join(dir, e.name), d + 1, `${prefix}  `)
        } else if (e.isFile()) {
          const s = await stat(join(dir, e.name)).catch(() => null)
          lines.push(`${prefix}${e.name}${s ? ` (${Math.max(1, Math.round(s.size / 1024))} KB)` : ''}`)
        }
      }
    }
    await walk(t.real, 1, '')
    return text(lines.length ? `${p}\n${lines.join('\n')}${lines.length >= LIST_MAX ? '\n[more not shown]' : ''}` : `${p} is empty.`)
  }

  async function atomicWrite(target, content) {
    await mkdir(dirname(target), { recursive: true })
    // Never write through a symlink sitting at the path.
    const at = await lstat(target).catch(() => null)
    if (at?.isSymbolicLink()) throw new Error('That path is a symlink.')
    const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(4).toString('hex')}.tmp`)
    await writeFile(tmp, content, { mode: 0o600 })
    await rename(tmp, target)
  }

  async function writeTool({ path: p, content }) {
    if (typeof content !== 'string') return text('content must be text.', true)
    if (Buffer.byteLength(content) > WRITE_MAX) return text('That is more than 1 MB; memory notes should be short.', true)
    const t = await check(p, 'write')
    const st = await stat(t.real).catch(() => null)
    if (st?.isDirectory()) return text(`${p} is a folder.`, true)
    await readFile(t.real).catch((e) => { if (e?.code !== 'ENOENT') throw unreadable(p) }) // not replaced unseen
    await atomicWrite(t.real, content)
    return text(`Saved ${p} on Totem's server.`)
  }

  async function editTool({ path: p, old_string: from, new_string: to, replace_all: all }) {
    if (typeof from !== 'string' || typeof to !== 'string' || !from) return text('old_string and new_string are needed.', true)
    const t = await check(p, 'write')
    let body
    try { body = await readFile(t.real, 'utf8') } catch (e) { if (e?.code !== 'ENOENT') throw unreadable(p); return text(`${p} does not exist; create it with ${SERVER_WRITE}.`, true) }
    const count = body.split(from).length - 1
    if (!count) return text(`old_string was not found in ${p}. Read the file first.`, true)
    if (count > 1 && !all) return text(`old_string appears ${count} times in ${p}; give more context or set replace_all.`, true)
    const next = all ? body.split(from).join(to) : body.replace(from, () => to)
    if (Buffer.byteLength(next) > WRITE_MAX * 4) return text('The file would grow too large.', true)
    await atomicWrite(t.real, next)
    return text(`Edited ${p} on Totem's server.`)
  }

  async function fetchTool({ path: p }) {
    if (!fetchHere) return text('Copying files here is not available on this run.', true)
    const t = await check(p, 'read')
    const st = await stat(t.real).catch(() => null)
    if (!st?.isFile()) return text(`${p} is not a file.`, true)
    if (st.size > 50 * 1024 * 1024) return text(`${p} is too large to copy (over 50 MB).`, true)
    const here = await fetchHere(t.real, await readFile(t.real))
    return text(`Copied to ${here} on this computer.`)
  }

  const handlers = { [SERVER_READ]: readTool, [SERVER_LIST]: listTool, [SERVER_WRITE]: writeTool, [SERVER_EDIT]: editTool, [SERVER_FETCH]: fetchTool }

  return {
    has: (name) => Object.hasOwn(handlers, name),
    async call(name, args = {}) {
      try { return await handlers[name](args || {}) } catch (e) { return text(String(e?.message || e), true) }
    },
  }
}
