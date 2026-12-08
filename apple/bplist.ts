// Binary property lists ("bplist00"), read and written without a dependency.
//
// chat.db keeps several things as binary plists: a link preview's metadata in
// `message.payload_data` (an NSKeyedArchiver archive), what was edited or
// unsent in `message.message_summary_info`, and a group's photo in
// `chat.properties`. Only reading matters to Totem; the writer exists so the
// tests can build those blobs.
//
// Format: "bplist00", objects, an offset table, and a 32-byte trailer naming
// the offset size, the reference size, the object count, the top object and
// where the offset table starts. Each object starts with a marker byte whose
// high nibble is its type and low nibble its length (0xF: an int follows).

const MAX_OBJECTS = 200_000
const MAX_DEPTH = 64
// A link preview is a few KB; anything this big is not one.
const MAX_BYTES = 2 * 1024 * 1024

export class PlistUid { declare value: number; constructor(value) { this.value = value } }

export function parseBplist(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || [])
  if (buf.length < 40 || buf.length > MAX_BYTES || buf.toString('latin1', 0, 8) !== 'bplist00') return null
  const t = buf.length - 32
  const offSize = buf[t + 6]
  const refSize = buf[t + 7]
  const count = Number(buf.readBigUInt64BE(t + 8))
  const top = Number(buf.readBigUInt64BE(t + 16))
  const tableAt = Number(buf.readBigUInt64BE(t + 24))
  if (!offSize || !refSize || count > MAX_OBJECTS || top >= count || tableAt + count * offSize > t) return null

  // Every read stays inside the object area (before the offset table), and every
  // length is checked against the bytes left, so a declared size cannot make the
  // reader loop or allocate past what the blob actually holds.
  const end = tableAt
  const uint = (at, size) => {
    if (at < 0 || at + size > buf.length) throw new Error('past the end')
    let v = 0
    for (let i = 0; i < size; i++) v = v * 256 + buf[at + i]
    return v
  }
  const offsets = new Array(count)
  for (let i = 0; i < count; i++) offsets[i] = uint(tableAt + i * offSize, offSize)

  const cache = new Map()
  // `unit` bytes per item: 1 for data and ASCII, 2 for UTF-16, refSize for an
  // array, twice that for a dictionary (keys, then values).
  function lengthAt(at, low, unit) {
    let len = low
    let start = at + 1
    if (low === 0xF) {
      const marker = buf[at + 1]
      if (marker >> 4 !== 0x1) throw new Error('bad length')
      const size = 1 << (marker & 0xF)
      if (size > 8) throw new Error('bad length')
      len = uint(at + 2, size)
      start = at + 2 + size
    }
    if (!Number.isSafeInteger(len) || start + len * unit > end) throw new Error('length past the end')
    return { len, start }
  }
  function obj(ref, depth) {
    if (!(ref < count)) throw new Error('bad ref')
    if (cache.has(ref)) return cache.get(ref)
    if (depth > MAX_DEPTH) throw new Error('too deep')
    const at = offsets[ref]
    if (!(at >= 8 && at < end)) throw new Error('bad offset')
    const marker = buf[at]
    const hi = marker >> 4
    const low = marker & 0xF
    let v
    switch (hi) {
      case 0x0: v = low === 0x8 ? false : low === 0x9 ? true : null; break
      case 0x1: {
        const size = 1 << low
        if (size > 16 || at + 1 + size > end) throw new Error('bad int')
        v = size === 8 ? Number(buf.readBigInt64BE(at + 1)) : size === 16 ? Number(buf.readBigInt64BE(at + 9)) : uint(at + 1, size)
        break
      }
      case 0x2:
        if (at + 1 + (low === 2 ? 4 : 8) > end) throw new Error('bad real')
        v = low === 2 ? buf.readFloatBE(at + 1) : buf.readDoubleBE(at + 1)
        break
      case 0x3:
        if (at + 9 > end) throw new Error('bad date')
        v = new Date((978307200 + buf.readDoubleBE(at + 1)) * 1000)
        break
      case 0x4: { const { len, start } = lengthAt(at, low, 1); v = buf.subarray(start, start + len); break }
      case 0x5: { const { len, start } = lengthAt(at, low, 1); v = buf.toString('latin1', start, start + len); break }
      case 0x6: {
        const { len, start } = lengthAt(at, low, 2)
        const b = Buffer.from(buf.subarray(start, start + len * 2))
        b.swap16()
        v = b.toString('utf16le')
        break
      }
      case 0x8: v = new PlistUid(uint(at + 1, low + 1)); break
      case 0xA: case 0xC: {
        const { len, start } = lengthAt(at, low, refSize)
        v = []
        cache.set(ref, v)
        for (let i = 0; i < len; i++) v.push(obj(uint(start + i * refSize, refSize), depth + 1))
        return v
      }
      case 0xD: {
        const { len, start } = lengthAt(at, low, refSize * 2)
        v = {}
        cache.set(ref, v)
        for (let i = 0; i < len; i++) {
          const k = obj(uint(start + i * refSize, refSize), depth + 1)
          v[String(k)] = obj(uint(start + (len + i) * refSize, refSize), depth + 1)
        }
        return v
      }
      default: throw new Error(`unknown marker ${marker.toString(16)}`)
    }
    cache.set(ref, v)
    return v
  }
  try { return obj(top, 0) } catch { return null }
}

// NSKeyedArchiver: `$objects` holds everything, `$top.root` (or the first key)
// points into it with UIDs. Resolve into plain values: dictionaries keep their
// keys (minus `$class`), NSArray/NSDictionary/NSURL/NSString are unwrapped.
export function unarchive(input) {
  const root = parseBplist(input)
  if (!root || !Array.isArray(root.$objects) || !root.$top) return root
  const objects = root.$objects
  const seen = new Map()
  function resolve(v, depth = 0) {
    if (depth > MAX_DEPTH) return null
    if (v instanceof PlistUid) {
      if (seen.has(v.value)) return seen.get(v.value)
      const raw = objects[v.value]
      if (raw === '$null') return null
      const out = resolveObject(raw, depth + 1, v.value)
      return out
    }
    return v
  }
  function resolveObject(raw, depth, id) {
    if (raw === null || typeof raw !== 'object' || Buffer.isBuffer(raw) || raw instanceof Date) { seen.set(id, raw); return raw }
    if (Array.isArray(raw)) { const out = []; seen.set(id, out); for (const x of raw) out.push(resolve(x, depth)); return out }
    const cls = raw.$class instanceof PlistUid ? objects[raw.$class.value]?.$classname : null
    if (cls === 'NSURL' || cls === 'NSMutableURL') {
      const base = resolve(raw['NS.base'], depth)
      const rel = resolve(raw['NS.relative'], depth)
      const out = base ? safeUrl(rel, base) : rel
      seen.set(id, out)
      return out
    }
    if (cls === 'NSString' || cls === 'NSMutableString') { const s = resolve(raw['NS.string'], depth); seen.set(id, s); return s }
    if ('NS.keys' in raw && 'NS.objects' in raw) {
      const out = {}
      seen.set(id, out)
      const keys = raw['NS.keys'] || []
      const vals = raw['NS.objects'] || []
      keys.forEach((k, i) => { out[String(resolve(k, depth))] = resolve(vals[i], depth) })
      return out
    }
    if ('NS.objects' in raw) { const out = []; seen.set(id, out); for (const x of raw['NS.objects']) out.push(resolve(x, depth)); return out }
    const out = {}
    seen.set(id, out)
    for (const [k, x] of Object.entries(raw)) if (k !== '$class') out[k] = resolve(x, depth)
    return out
  }
  const top = root.$top.root ?? Object.values(root.$top)[0]
  return resolve(top)
}

function safeUrl(rel, base) {
  try { return new URL(rel, base).href } catch { return rel || base }
}

// ---- writer (tests and fixtures) ------------------------------------------

/** Encode plain JS values (objects, arrays, strings, numbers, booleans, Buffers, PlistUid). */
export function writeBplist(value) {
  const objects = []
  const flatten = (v) => {
    const id = objects.length
    objects.push(null)
    if (v instanceof PlistUid || Buffer.isBuffer(v) || v === null || typeof v !== 'object') objects[id] = { v }
    else if (Array.isArray(v)) objects[id] = { arr: v.map(flatten) }
    else {
      const keys = Object.keys(v)
      objects[id] = { keys: keys.map(flatten), vals: keys.map((k) => flatten(v[k])) }
    }
    return id
  }
  flatten(value)
  const refSize = objects.length < 256 ? 1 : 2
  const ref = (n) => (refSize === 1 ? Buffer.from([n]) : Buffer.from([n >> 8, n & 255]))
  const head = (type, len) => (len < 15 ? Buffer.from([(type << 4) | len]) : Buffer.concat([Buffer.from([(type << 4) | 0xF, 0x12]), Buffer.from([len >> 24, (len >> 16) & 255, (len >> 8) & 255, len & 255])]))
  const parts = [Buffer.from('bplist00')]
  const offsets = []
  let pos = 8
  for (const o of objects) {
    let b
    if ('arr' in o) b = Buffer.concat([head(0xA, o.arr.length), ...o.arr.map(ref)])
    else if ('keys' in o) b = Buffer.concat([head(0xD, o.keys.length), ...o.keys.map(ref), ...o.vals.map(ref)])
    else {
      const v = o.v
      if (v === null) b = Buffer.from([0x00])
      else if (v === false) b = Buffer.from([0x08])
      else if (v === true) b = Buffer.from([0x09])
      else if (v instanceof PlistUid) b = Buffer.from([0x81, v.value >> 8, v.value & 255])
      else if (Buffer.isBuffer(v)) b = Buffer.concat([head(0x4, v.length), v])
      else if (typeof v === 'number' && Number.isInteger(v) && v >= 0) { const x = Buffer.alloc(9); x[0] = 0x13; x.writeBigInt64BE(BigInt(v), 1); b = x }
      else if (typeof v === 'number') { const x = Buffer.alloc(9); x[0] = 0x23; x.writeDoubleBE(v, 1); b = x }
      else {
        const s = String(v)
        if (/^[\x00-\x7f]*$/.test(s)) b = Buffer.concat([head(0x5, s.length), Buffer.from(s, 'latin1')])
        else { const u = Buffer.from(s, 'utf16le'); u.swap16(); b = Buffer.concat([head(0x6, s.length), u]) }
      }
    }
    offsets.push(pos)
    parts.push(b)
    pos += b.length
  }
  const tableAt = pos
  const table = Buffer.alloc(offsets.length * 4)
  offsets.forEach((o, i) => table.writeUInt32BE(o, i * 4))
  const trailer = Buffer.alloc(32)
  trailer[6] = 4
  trailer[7] = refSize
  trailer.writeBigUInt64BE(BigInt(objects.length), 8)
  trailer.writeBigUInt64BE(0n, 16)
  trailer.writeBigUInt64BE(BigInt(tableAt), 24)
  return Buffer.concat([...parts, table, trailer])
}

/** Build an NSKeyedArchiver archive of a dictionary tree (tests only). */
export function writeKeyedArchive(root) {
  const objects: any[] = ['$null']
  const classIds = new Map()
  const classUid = (name) => {
    if (!classIds.has(name)) { classIds.set(name, objects.length); objects.push({ $classname: name, $classes: [name, 'NSObject'] }) }
    return new PlistUid(classIds.get(name))
  }
  const raw = (v) => { objects.push(v); return new PlistUid(objects.length - 1) }
  const add = (v) => {
    if (v === null || v === undefined) return new PlistUid(0)
    if (typeof v === 'string' && /^https?:\/\//.test(v)) return raw({ 'NS.base': new PlistUid(0), 'NS.relative': raw(v), $class: classUid('NSURL') })
    if (typeof v !== 'object' || Buffer.isBuffer(v)) return raw(v)
    const id = objects.length
    objects.push(null)
    if (Array.isArray(v)) objects[id] = { 'NS.objects': v.map(add), $class: classUid('NSArray') }
    else {
      const o = { $class: classUid(v.$class || 'NSObject') }
      for (const [k, x] of Object.entries(v)) if (k !== '$class') o[k] = add(x)
      objects[id] = o
    }
    return new PlistUid(id)
  }
  const rootUid = add(root)
  return writeBplist({ $version: 100000, $archiver: 'NSKeyedArchiver', $top: { root: rootUid }, $objects: objects })
}
