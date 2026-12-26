// search/notes.ts — which files are notes, and reading one by its path.
//
// The notes repo is a folder of Markdown. What is inside it is decided on the real
// file: `../notes-other/x.md` and a link that leads out of the folder are both refused,
// whether the caller is the dashboard, an agent or the search index. A link to another
// file inside the folder is followed, and goes by its own path, not its target's.
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, normalize, relative, sep } from 'node:path'

type Include = (rel: string) => boolean

/** `full` is in the folder `root`, not in one beside it whose name starts the same. */
const inside = (root: string, full: string) => full.startsWith(root.endsWith(sep) ? root : root + sep)

const refused = (status: number, message: string) => Object.assign(new Error(message), { status })
const gone = () => refused(404, 'This note is no longer there.')
const unreadable = () => refused(422, 'This note can’t be read.')

/** Every note under `dir`. Hidden files, linked folders, and links that lead out of the folder or nowhere, are left out. */
export async function walkNotes(dir: string, out: string[] = [], root = dir): Promise<string[]> {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return out }
  for (const ent of entries) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue
    const full = join(dir, ent.name)
    if (ent.isDirectory()) await walkNotes(full, out, root)
    else if (/\.md$/i.test(ent.name) && (!ent.isSymbolicLink() || await leadsInside(root, full).catch(() => false))) out.push(full)
  }
  return out
}

/** Where `full` really is, or where it would be made, is under the real `root`. */
async function leadsInside(root: string, full: string): Promise<boolean> {
  const top = await realpath(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  // No notes yet: the folder is made with the first one.
  if (!top) return true
  for (let at = full; ; at = dirname(at)) {
    const real = await realpath(at).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
    if (real) return real === top || inside(top, real)
    // Missing, or a link to nowhere: writing through that one would make its target.
    if (await lstat(at).then((s) => s.isSymbolicLink(), () => false)) return false
    if (dirname(at) === at) return false
  }
}

/**
 * The file a caller's note path names. Throws unless it is a `.md` file in the folder
 * that `include` lets through. `include` sees the path with its `..` folded, not where a
 * link inside the folder leads.
 */
export async function notePath(root: string, relPath: string, include: Include = () => true): Promise<string> {
  const top = normalize(root)
  const full = normalize(join(top, String(relPath ?? '')))
  const invalid = () => refused(400, 'invalid path')
  if (full.includes('\0') || !inside(top, full) || !/\.md$/i.test(full) || !include(relative(top, full))) throw invalid()
  let ok: boolean
  try { ok = await leadsInside(top, full) } catch (e) { throw plain(e) }
  if (!ok) throw invalid()
  return full
}

/** The file system's own error names the file's place on this machine; these say what the reader can use. */
function plain(e: any) {
  if (['ENOENT', 'ENOTDIR'].includes(e?.code)) return gone()
  if (e?.code === 'ENAMETOOLONG') return refused(400, 'invalid path')
  return unreadable()
}

/** One note's text, by its path in the folder. */
export async function readNote(root: string, relPath: string, include?: Include): Promise<{ path: string; markdown: string }> {
  const full = await notePath(root, relPath, include)
  try {
    return { path: relPath, markdown: await readFile(full, 'utf8') }
  } catch (e) {
    throw plain(e)
  }
}
