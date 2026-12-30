// Serving a file from the Messages or Photos library to the dashboard.
//
// Anyone who can text the owner chooses these files, so they are treated as
// hostile: only image, audio, video and PDF types the browser draws itself are
// sent inline, everything else (SVG and HTML included) is a download, and every
// answer but a PDF carries a sandboxing CSP so nothing in it runs as Totem.
//
// Formats a browser cannot play are converted once into the cache: HEIC/HEIF
// and TIFF into JPEG with `sips` (and the KTX previews Messages keeps of files
// macOS has moved to iCloud), CAF/AMR voice notes into AAC with `afconvert`
// (both ship with macOS), and a profile picture into a small PNG. A conversion writes to a temporary name
// and renames, at most two run at once, and the cache key includes the
// source's size and mtime, so an edited file is converted again.
//
// Files are streamed, with Range support so video and audio can seek.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

const INLINE = /^(image\/(jpeg|png|gif|webp|avif|bmp)|video\/(mp4|quicktime|x-m4v|webm)|audio\/(mp4|x-m4a|aac|mpeg|mp3|wav|x-wav|ogg|webm)|application\/pdf)$/i

// Magic bytes for files Messages stores without a mime type (link-preview
// pictures, stickers).
export function sniffMime(head) {
  const b = Buffer.isBuffer(head) ? head : Buffer.from(head || [])
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg'
  if (b.toString('latin1', 1, 4) === 'PNG') return 'image/png'
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (b.toString('latin1', 4, 8) === 'ftyp') {
    const brand = b.toString('latin1', 8, 12)
    if (/^(heic|heix|mif1|msf1|hevc|heim|heis)$/.test(brand)) return 'image/heic'
    if (/^avi[fs]$/.test(brand)) return 'image/avif'
    if (brand === 'qt  ') return 'video/quicktime'
    if (/^M4A /.test(brand)) return 'audio/x-m4a'
    return 'video/mp4'
  }
  if (b.toString('latin1', 0, 4) === 'caff') return 'audio/x-caf'
  if (b.toString('latin1', 0, 5) === '#!AMR') return 'audio/amr'
  if (b.toString('latin1', 0, 4) === '%PDF') return 'application/pdf'
  return null
}

const CONVERT = [
  { test: /^image\/(heic|heif|tiff)$/i, ext: 'jpg', mime: 'image/jpeg', cmd: (src, out) => ['sips', ['-s', 'format', 'jpeg', '-Z', '2048', src, '--out', out]] },
  // Its own size: -Z would blow a 750-pixel preview up to 2048.
  { test: /^image\/ktx$/i, ext: 'jpg', mime: 'image/jpeg', cmd: (src, out) => ['sips', ['-s', 'format', 'jpeg', src, '--out', out]] },
  { test: /^audio\/x-caf$/i, ext: 'm4a', mime: 'audio/x-m4a', cmd: (src, out) => ['afconvert', ['-f', 'm4af', '-d', 'aac', src, out]] },
]

// A profile picture is drawn at 72 pixels at most and can be an 11 MB PNG.
// Written as a PNG: a clear background would turn black as a JPEG.
const AVATAR = { ext: 'avatar.png', mime: 'image/png', cmd: (src, out) => ['sips', ['-s', 'format', 'png', '-Z', '288', src, '--out', out]] }

export function createMedia({ cacheDir, exec = execFile, maxJobs = 2 }: { cacheDir?: string | null; exec?: (...args: any[]) => any; maxJobs?: number } = {}) {
  let running = 0
  const queue = []
  const inflight = new Map()
  const failures = new Map()

  const slot = () => new Promise<void>((resolve) => {
    if (running < maxJobs) { running++; resolve() } else queue.push(resolve)
  })
  const release = () => { const next = queue.shift(); if (next) next(); else running-- }

  function run(cmd, args) {
    return new Promise<void>((resolve, reject) => exec(cmd, args, { timeout: 60_000 }, (err) => (err ? reject(err) : resolve())))
  }

  async function headOf(path) {
    const fh = await open(path, 'r')
    try {
      const buf = Buffer.alloc(16)
      const { bytesRead } = await fh.read(buf, 0, 16, 0)
      return buf.subarray(0, bytesRead)
    } finally {
      await fh.close()
    }
  }

  // { path, mime, size } of what should go to the browser.
  async function prepare(file) {
    const st = await stat(file.path)
    let mime = file.mime || sniffMime(await headOf(file.path)) || 'application/octet-stream'
    const rule = file.avatar ? AVATAR : CONVERT.find((r) => r.test.test(mime)) || (/\.(heic|heif)$/i.test(file.path) ? CONVERT[0] : null)
    if (!rule || !cacheDir) return { path: file.path, mime, size: st.size }
    const key = createHash('sha1').update(`${file.path}\0${st.size}\0${st.mtimeMs}`).digest('hex')
    const out = join(cacheDir, 'converted', `${key}.${rule.ext}`)
    if (!existsSync(out)) {
      // A file that would not convert is not tried again for a while; the page shows its fallback.
      const failedAt = failures.get(out)
      if (failedAt && Date.now() - failedAt < 10 * 60_000) throw Object.assign(new Error('This file could not be converted for the browser.'), { status: 415 })
      if (!inflight.has(out)) {
        inflight.set(out, (async () => {
          await slot()
          const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.${rule.ext}`
          try {
            await mkdir(join(cacheDir, 'converted'), { recursive: true })
            const [cmd, args] = rule.cmd(file.path, tmp)
            await run(cmd, args)
            await rename(tmp, out)
          } catch (e) {
            failures.set(out, Date.now())
            throw e
          } finally {
            await rm(tmp, { force: true }).catch(() => {})
            release()
          }
        })().finally(() => inflight.delete(out)))
      }
      await inflight.get(out)
    }
    mime = rule.mime
    return { path: out, mime, size: (await stat(out)).size }
  }

  // Answer a GET or HEAD for a library file.
  async function serve(req, res, file, { name = null, download = false } = {}) {
    const ready = await prepare(file)
    const inline = !download && INLINE.test(ready.mime)
    const filename = String(name || basename(file.path)).replace(/["\r\n\\]/g, '').replace(/[^\x20-\x7e]/g, '_')
    const headers = {
      'content-type': inline ? ready.mime : (INLINE.test(ready.mime) ? ready.mime : 'application/octet-stream'),
      // A preview gives way to the original at the same address once it is back from iCloud.
      'cache-control': file.preview ? 'private, no-cache' : `private, max-age=${file.avatar ? 3600 : 86400}`,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(String(name || basename(file.path)))}`,
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
    }
    // Chrome will not show a PDF in a sandboxed document; it has no script to run here anyway.
    if (ready.mime !== 'application/pdf') headers['content-security-policy'] = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'"

    const size = ready.size
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers?.range || ''))
    let start = 0
    let end = size - 1
    let status = 200
    if (range && size > 0) {
      if (range[1] === '' && range[2] !== '') { start = Math.max(0, size - Number(range[2])) } else {
        start = Number(range[1] || 0)
        if (range[2] !== '') end = Math.min(size - 1, Number(range[2]))
      }
      if (start > end || start >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` })
        return res.end()
      }
      status = 206
      headers['content-range'] = `bytes ${start}-${end}/${size}`
    }
    headers['content-length'] = size ? end - start + 1 : 0
    res.writeHead(status, headers)
    if (req.method === 'HEAD' || !size) return res.end()
    // Headers are out: a read error can only end the response, never become a second answer.
    await new Promise<void>((resolve) => {
      const stream = createReadStream(ready.path, { start, end })
      stream.on('error', () => { res.destroy(); resolve() })
      res.on('close', () => { stream.destroy(); resolve() })
      stream.pipe(res)
    })
  }

  return { prepare, serve }
}
