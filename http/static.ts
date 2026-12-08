// Static files for the built dashboard (web/dist). The build writes a brotli and a
// gzip copy beside every text asset (web/precompress.ts), and a client that takes
// one gets it: the main chunk is ~3 MB as written and well under 1 MB on the wire,
// which is most of a cold start over Tailscale. Nothing is compressed here, so a
// request never costs the bridge's one thread more than a read.
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
}

// What the build precompresses (web/precompress.ts reads these two lists from
// here). Never images, fonts or models: they are compressed already.
export const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.map', '.wasm'])
/** The copies' suffixes, by coding. */
const CODINGS = [['br', '.br'], ['gzip', '.gz']]
export const SIDECARS = CODINGS.map(([, suffix]) => suffix)

/** The weight (q) Accept-Encoding gives `coding`: 0 when refused or not named. */
export function encodingWeight(header, coding) {
  const weights = new Map()
  for (const part of String(header || '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';').map((p) => p.trim())
    const q = params.find((p) => p.startsWith('q='))
    const w = q ? Number(q.slice(2)) : 1
    if (name && !weights.has(name)) weights.set(name, Number.isFinite(w) ? w : 0)
  }
  return (weights.has(coding) ? weights.get(coding) : weights.get('*')) || 0
}

/** Whether an Accept-Encoding header takes `coding` (and does not refuse it with q=0). */
export function acceptsEncoding(header, coding) {
  return encodingWeight(header, coding) > 0
}

/**
 * The file to send for `filePath`: the precompressed copy the client weighs highest
 * (brotli on a tie: ~20% smaller than gzip on the dashboard's JS), when the copy is
 * at least as new as the file (a copy left by an older build is never served for a
 * newer file), else the next, else the file itself.
 */
export async function pickEncoding(filePath, acceptEncoding) {
  if (!COMPRESSIBLE.has(extname(filePath))) return { path: filePath, encoding: null }
  const ranked = CODINGS
    .map(([coding, suffix], order) => ({ coding, suffix, order, q: encodingWeight(acceptEncoding, coding) }))
    .filter((c) => c.q > 0)
    .sort((a, b) => b.q - a.q || a.order - b.order)
  let source = null
  for (const { coding, suffix } of ranked) {
    try {
      source ??= await stat(filePath)
      const copy = await stat(filePath + suffix)
      if (copy.isFile() && copy.mtimeMs >= source.mtimeMs) return { path: filePath + suffix, encoding: coding }
    } catch {
      // No copy (or no file): try the next coding, then the plain file.
    }
  }
  return { path: filePath, encoding: null }
}

/** Reads `file` as `pickEncoding` chose and writes it with `headers`. Throws when the file is missing. */
async function sendFile(req, res, filePath, headers) {
  const { path, encoding } = await pickEncoding(filePath, req.headers['accept-encoding'])
  const data = await readFile(path)
  res.writeHead(200, {
    ...headers,
    // Every compressible answer varies by Accept-Encoding, even a plain one, so a
    // cache never hands the brotli copy to a client that asked for none.
    ...(COMPRESSIBLE.has(extname(filePath)) ? { vary: 'accept-encoding' } : {}),
    ...(encoding ? { 'content-encoding': encoding } : {}),
  })
  return res.end(data)
}

/** A handler for GET/HEAD of the dashboard's files under `webDir`, with the SPA fallback. */
export function createStaticHandler({ webDir }) {
  return async function serveStatic(req, res) {
    let urlPath
    try {
      urlPath = decodeURIComponent(req.url.split('?')[0])
    } catch {
      // A malformed escape (`/%E0%A4%A`) is the client's mistake, not a missing page.
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('bad request')
    }
    if (urlPath === '/') urlPath = '/index.html'
    const root = normalize(webDir).replace(/\/+$/, '')
    const filePath = normalize(join(root, urlPath))
    // Inside the web dir, not merely sharing its prefix (`dist-old/` beside `dist/`).
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'forbidden' }))
    }
    // Vite's /assets/ names are content-hashed and the voice model never changes
    // under its name, so both can be cached for good — without this, the 14 MB
    // ONNX runtime and the 8 MB turn model were fetched on every voice session.
    const immutable = urlPath.startsWith('/assets/') || urlPath.startsWith('/models/')
    try {
      // A precompressed copy is never a file of its own: /assets/x.js.br is the plain
      // name plus a suffix, served only as an encoding of /assets/x.js.
      // Either case: the deploy host's disk is case-insensitive (`x.js.BR` is `x.js.br`).
      if (/\.(br|gz)$/i.test(filePath)) throw new Error('not a page')
      if (!(await stat(filePath)).isFile()) throw new Error('not a file')
      return await sendFile(req, res, filePath, {
        'content-type': MIME[extname(filePath)] || 'application/octet-stream',
        ...(immutable ? { 'cache-control': 'public, max-age=31536000, immutable' } : { 'cache-control': 'no-cache' }),
      })
    } catch {
      // Only extension-less paths are client-side routes. Falling back to
      // index.html for a missing /icons/foo.png instead hands the browser an
      // HTML page under a 200, which is how a missing Home Screen icon shows up
      // as a silent screenshot-instead-of-logo rather than a visible 404.
      if (extname(filePath)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('not found')
      }
      // SPA fallback so client-side routes resolve to index.html.
      try {
        // no-cache like / itself: an open window reloads into /chat or /overview, and
        // a cached copy of this page names the bundle from before the last deploy.
        return await sendFile(req, res, join(root, 'index.html'), { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' })
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('dashboard not built — run: cd web && pnpm install && pnpm run build')
      }
    }
  }
}
