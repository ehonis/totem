// After each dashboard build (the Vite plugin below):
//
// 1. Keep the last builds' files a while. web/dist is not emptied (vite.config.ts),
//    because a deploy builds minutes before the bridge restarts, and a window opened
//    on the old build fetches its pages' chunks by their old names until it reloads
//    (pages.ts, newBuild.ts). A hashed file in assets/ that this build did not write
//    is removed once it is a week old, with its compressed copies.
// 2. Write a brotli (.br) and a gzip (.gz) copy beside every text file, which the
//    bridge sends to a client that takes it (http/static.ts). Done once here, at
//    full strength, rather than on every request; a file whose copies are already
//    newer than it (a kept file from an earlier build) is skipped. Only for a build
//    someone will be served (`wantsCopies`): it is most of the build's CPU time.
import { statSync } from 'node:fs'
import { readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { COMPRESSIBLE, SIDECARS } from '../http/static.ts'

const brotli = promisify(brotliCompress)
const gz = promisify(gzip)

// Below this a copy saves less than its own response headers.
const MIN_BYTES = 1024
// Brotli's best setting takes ~40 s on the 14 MB ONNX runtime and gains 12% over 9.
const BIG_BYTES = 4 * 1024 * 1024
/** How long a file an earlier build wrote stays in assets/ after a build stops writing it. */
export const KEEP_OLD_MS = 7 * 24 * 60 * 60 * 1000

async function* files(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* files(path)
    else if (entry.isFile()) yield path
  }
}

const mtime = (path: string): Promise<number> => stat(path).then((s) => s.mtimeMs, () => -1)
const isSidecar = (path: string): boolean => SIDECARS.some((suffix) => path.endsWith(suffix))

/**
 * Removes the files in `<dir>/assets` that this build did not write (`written`:
 * paths relative to `dir`, as the bundle names them) and that are older than
 * `maxAgeMs`, each with its compressed copies. Returns the paths it removed.
 */
export async function pruneOldAssets(dir: string, written: Set<string>, { maxAgeMs = KEEP_OLD_MS, now = Date.now() }: { maxAgeMs?: number, now?: number } = {}): Promise<string[]> {
  const assets = join(dir, 'assets')
  const removed: string[] = []
  let entries: import('node:fs').Dirent[]
  try { entries = await readdir(assets, { withFileTypes: true }) } catch { return removed }
  for (const entry of entries) {
    if (!entry.isFile() || isSidecar(entry.name)) continue
    if (written.has(`assets/${entry.name}`)) continue
    const path = join(assets, entry.name)
    if (now - (await mtime(path)) < maxAgeMs) continue
    await rm(path, { force: true })
    for (const suffix of SIDECARS) await rm(path + suffix, { force: true })
    removed.push(`assets/${entry.name}`)
  }
  // A copy whose file is gone (removed above, or by hand) is never left behind.
  for (const entry of await readdir(assets, { withFileTypes: true })) {
    if (!entry.isFile() || !isSidecar(entry.name)) continue
    const base = SIDECARS.reduce((name, suffix) => (name.endsWith(suffix) ? name.slice(0, -suffix.length) : name), entry.name)
    if ((await mtime(join(assets, base))) < 0) await rm(join(assets, entry.name), { force: true })
  }
  return removed
}

/** Compresses every eligible file under `dir` whose copies are missing or older; returns how many it wrote. */
export async function precompressDir(dir: string): Promise<number> {
  const jobs: Promise<void>[] = []
  for await (const path of files(dir)) {
    if (!COMPRESSIBLE.has(extname(path))) continue
    const { size, mtimeMs } = await stat(path)
    if (size < MIN_BYTES) continue
    const copies = await Promise.all(SIDECARS.map((suffix) => mtime(path + suffix)))
    if (copies.every((t) => t >= mtimeMs)) continue
    jobs.push((async () => {
      const data = await readFile(path)
      const quality = data.length > BIG_BYTES ? 9 : constants.BROTLI_MAX_QUALITY
      const [br, gzipped] = await Promise.all([
        brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
        gz(data, { level: 9 }),
      ])
      // Only where it is smaller; the bridge then sends the file itself, and an
      // older copy of it must not stay to be mistaken for this one.
      for (const [suffix, packed] of [['.br', br], ['.gz', gzipped]] as [string, Buffer][]) {
        if (packed.length < data.length) {
          // Written aside, stamped, then renamed, so a request mid-build never reads half
          // a copy, nor one that looks older than its file.
          const tmp = `${path}${suffix}.tmp`
          await writeFile(tmp, packed)
          // Never older than the file it encodes (a file stamped ahead of the clock, a
          // filesystem with coarse times): a millisecond past it, since a Date rounds
          // the file's sub-millisecond time down.
          if ((await mtime(tmp)) < mtimeMs) await utimes(tmp, new Date(), new Date(Math.ceil(mtimeMs) + 1))
          await rename(tmp, path + suffix)
        } else {
          await rm(path + suffix, { force: true })
        }
      }
    })())
  }
  await Promise.all(jobs)
  return jobs.length
}

/**
 * Whether this build gets compressed copies. Not in a linked git worktree (there `.git` is a
 * file): that is where a change is worked on and checked, and the bridge sends the plain
 * files just as well. An install, a clone or a Docker image gets them. TOTEM_PRECOMPRESS=1
 * or 0 decides it outright; CI's build job sets 0.
 */
export function wantsCopies(repoRoot: string, setting = process.env.TOTEM_PRECOMPRESS): boolean {
  if (setting === '1' || setting === '0') return setting === '1'
  try { return !statSync(join(repoRoot, '.git')).isFile() } catch { return true }
}

/** The Vite plugin: prunes old assets, then precompresses, once the build is written. */
export function precompress(repoRoot: string) {
  let outDir = 'dist'
  const written = new Set<string>()
  return {
    name: 'totem-precompress',
    apply: 'build' as const,
    configResolved(config) { outDir = config.build.outDir.startsWith('/') ? config.build.outDir : join(config.root, config.build.outDir) },
    writeBundle(_options, bundle) { for (const name of Object.keys(bundle)) written.add(name) },
    async closeBundle(error) {
      // A failed build wrote nothing new: prune against nothing would take the live files.
      if (error || !written.size) return
      await pruneOldAssets(outDir, written)
      if (wantsCopies(repoRoot)) await precompressDir(outDir)
      else console.log('No .br/.gz copies: this build is not for serving (TOTEM_PRECOMPRESS=1 makes them)')
    },
  }
}
