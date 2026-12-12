export function artifactKind(mime: string, name = '') {
  const type = (mime || '').split(';')[0].trim().toLowerCase()
  if (/spreadsheet|ms-excel/.test(type) || /\.(xlsx?|xlsm|ods|ots)$/i.test(name)) return 'sheet'
  if (/wordprocessing|msword|opendocument\.text/.test(type) || /\.(docx?|docm|odt|ott)$/i.test(name)) return 'doc'
  if (/presentation|powerpoint/.test(type) || /\.(pptx?|pptm|odp|otp)$/i.test(name)) return 'slides'
  if (/^application\/(zip|x-zip-compressed|x-tar)$/.test(type) || /\.(zip|jar|epub|tar)$/i.test(name)) return 'archive'
  if (/^audio\//.test(type) || /\.(mp3|m4a|wav|flac|ogg|oga|opus|aac)$/i.test(name)) return 'audio'
  if (/^video\//.test(type) || /\.(mp4|m4v|mov|webm|ogv|mkv|avi)$/i.test(name)) return 'video'
  if (/markdown/.test(type) || /\.(mdx?|markdown)$/i.test(name)) return 'markdown'
  if (type === 'text/html' || /\.html?$/i.test(name)) return 'html'
  if (/csv|tab-separated/.test(type) || /\.(csv|tsv)$/i.test(name)) return 'table'
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  if (/^image\//.test(type) || /\.(png|jpe?g|gif|webp|svg|avif|ico|bmp|heic|heif)$/i.test(name)) return 'image'
  if (/^text\/|json|xml|javascript|yaml/.test(type)) return 'text'
  if (/\.(txt|log|jsonl?|ya?ml|xml|toml|ini|jsx?|tsx?|[cm]js|py|rb|sh|rs|go|swift|java|sql|css|scss|cpp|c|h|diff|patch)$/i.test(name)) return 'text'
  return 'binary'
}

export const TEXT_LIMIT = 1024 * 1024
export const ARCHIVE_LIMIT = 32 * TEXT_LIMIT

const HEX_LIMIT = 4096
const MAX_ENTRIES = 1000
const MAX_ROWS = 2000
const MAX_COLUMNS = 200
const MAX_CELLS = 20000

export function textOrHexDump(bytes: Uint8Array, detectBinary: boolean) {
  const truncated = bytes.length > TEXT_LIMIT
  bytes = bytes.subarray(0, TEXT_LIMIT)
  const text = new TextDecoder().decode(bytes)
  const sample = truncated ? text.slice(0, -1) : text
  if (!detectBinary || !/[\x00-\x08\x0e-\x1f\ufffd]/.test(sample)) return { text, binary: false, truncated }
  const lines: string[] = []
  for (let offset = 0; offset < Math.min(bytes.length, HEX_LIMIT); offset += 16) {
    const row = Array.from(bytes.subarray(offset, offset + 16))
    const hex = row.map(b => b.toString(16).padStart(2, '0')).join(' ')
    const ascii = row.map(b => b >= 32 && b < 127 ? String.fromCharCode(b) : '.').join('')
    lines.push([offset.toString(16).padStart(8, '0'), hex.padEnd(47), ascii].join('  '))
  }
  return { text: lines.join('\n'), binary: true, truncated: bytes.length > HEX_LIMIT }
}

export function archiveEntries(bytes: Uint8Array) {
  const entries: { name: string; size: number }[] = []
  const decoder = new TextDecoder()
  const field = (at: number, length: number) => decoder.decode(bytes.subarray(at, at + length)).split('\0')[0]
  const invalid = () => new Error('Couldn’t read this archive’s directory.')
  if (bytes.length >= 1024 && bytes.subarray(0, 1024).every(b => b === 0)) return { entries, truncated: false }
  if (field(257, 5) === 'ustar') {
    let nextName = ''
    let offset = 0
    while (bytes[offset] && entries.length < MAX_ENTRIES) {
      const size = parseInt(field(offset + 124, 12), 8)
      if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > bytes.length) throw invalid()
      const type = field(offset + 156, 1)
      // GNU long names and POSIX local headers describe the following member.
      if (type === 'L') nextName = field(offset + 512, Math.min(size, 4096))
      else if (type === 'x') {
        const records = field(offset + 512, Math.min(size, 65536))
        nextName = /^\d+ path=(.+)$/m.exec(records)?.[1] || nextName
      } else if (type !== 'g' && type !== 'K') {
        const prefix = field(offset + 345, 155)
        const name = field(offset, 100)
        entries.push({ name: nextName || (prefix ? prefix + '/' + name : name), size })
        nextName = ''
      }
      offset += 512 + Math.ceil(size / 512) * 512
    }
    return { entries, truncated: !!bytes[offset] }
  }

  // ZIP's end record precedes a comment of at most 65535 bytes.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u32 = (at: number) => view.getUint32(at, true)
  const u16 = (at: number) => view.getUint16(at, true)
  let end = bytes.length - 22
  const min = Math.max(0, end - 65535)
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  if (end < min) throw invalid()
  const count = u16(end + 10)
  let offset = u32(end + 16)
  for (let i = 0; i < Math.min(MAX_ENTRIES, count); i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) throw invalid()
    const length = u16(offset + 28)
    const next = offset + 46 + length + u16(offset + 30) + u16(offset + 32)
    if (next > end) throw invalid()
    entries.push({ name: field(offset + 46, Math.min(length, 1024)), size: u32(offset + 24) })
    offset = next
  }
  return { entries, truncated: count > MAX_ENTRIES }
}

export function parseDelimited(text: string, sep: string, partial = false) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let cells = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === sep || c === '\n') {
      row.push(cell)
      cell = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
      if (++cells >= MAX_CELLS || rows.length >= MAX_ROWS || row.length >= MAX_COLUMNS) {
        if (row.length) rows.push(row)
        return { rows, truncated: c === sep || i < text.length - 1 }
      }
    } else if (c !== '\r') cell += c
  }
  if (!partial && (cell || row.length)) { row.push(cell); rows.push(row) }
  return { rows, truncated: false }
}

export const SIZE_ERROR = 'Document and archive previews are limited to 32 MB.'

/** Keep one extra byte to detect truncation even when the server ignores Range. */
export async function readPreviewBytes(response: Response, limit: number, refusal: (status: number) => string) {
  if (response.status === 416 && response.headers.get('content-range') === 'bytes */0') return new Uint8Array()
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(refusal(response.status))
  }
  const range = response.headers.get('content-range') || ''
  const length = response.headers.get('content-length')
  const total = response.status === 206 ? Number(/\/(\d+)$/.exec(range)?.[1]) : Number(length)
  const whole = limit === ARCHIVE_LIMIT
  if (whole && total > limit) {
    await response.body?.cancel()
    throw new Error(SIZE_ERROR)
  }
  if (!response.body) {
    if (length === null || Number(length) > limit) throw new Error('Couldn’t read a bounded preview of this file.')
    return new Uint8Array(await response.arrayBuffer())
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size <= limit) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, limit + 1 - size)
      chunks.push(chunk)
      size += chunk.length
    }
  } finally {
    await reader.cancel()
  }
  if (whole && size > limit) throw new Error(SIZE_ERROR)
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}
