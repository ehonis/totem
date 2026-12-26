/**
 * Where the Brain graph's dots go, worked out before anything is drawn.
 *
 * Folders, notes, people and what several notes share are bodies: pushed apart, pulled
 * together by their links, cooled until they stop. A section or a tag of one note is no
 * body. It has one link and nothing to say about how notes relate, and there are many, so it
 * sits on a ring round its note. That keeps a few hundred notes to a few hundred bodies.
 */

export interface Dot {
  id: string
  type: string
  label: string
  path?: string
  /** Its own radius, and how far its ring of sections reaches. */
  r: number
  reach: number
  x: number
  y: number
  vx: number
  vy: number
  /** The note it sits round, and where on the ring. */
  home?: Dot
  dx: number
  dy: number
  /** Everything one link away. */
  near: Set<Dot>
  /** Held by the pointer. */
  held?: boolean
}
export interface Edge { source: Dot; target: Dot; length: number }
export interface BrainGraph { dots: Dot[]; bodies: Dot[]; edges: Edge[]; heat: number }

const RADIUS: Record<string, number> = { folder: 9, note: 5, person: 6, topic: 4 }
/** The folder the bridge files a note outside any folder under; the list calls it this too. */
const LOOSE = 'folder:root'
const LEAF = 2.6
const RING = 15
const RING_GAP = 9

const list = (x: unknown): any[] => (Array.isArray(x) ? x : [])

export function buildGraph(data: any): BrainGraph {
  const byId = new Map<string, Dot>()
  for (const n of list(data?.nodes)) {
    if (!n || n.id == null || byId.has(n.id)) continue
    const type = RADIUS[n.type] ? n.type : 'topic'
    // A longer note is a bigger dot, up to twice across.
    const r = RADIUS[type] + (type === 'note' ? Math.min(5, Math.max(0, (Number(n.val) || 3) - 3) * 0.55) : 0)
    byId.set(n.id, { id: n.id, type, label: n.id === LOOSE ? 'Other notes' : String(n.label ?? n.id), path: n.path, r, reach: r, x: 0, y: 0, vx: 0, vy: 0, dx: 0, dy: 0, near: new Set() })
  }
  const pairs: [Dot, Dot][] = []
  for (const l of list(data?.links)) {
    const a = byId.get(l?.source), b = byId.get(l?.target)
    if (!a || !b || a === b || a.near.has(b)) continue
    a.near.add(b)
    b.near.add(a)
    pairs.push([a, b])
  }
  const dots = [...byId.values()]
  for (const d of dots) {
    if (d.type !== 'topic' || d.near.size !== 1) continue
    const [note] = d.near
    if (note.type === 'note') d.home = note
  }
  ring(dots)
  const bodies = dots.filter((d) => !d.home)
  const edges = pairs.filter(([a, b]) => !a.home && !b.home).map(([source, target]) => ({
    source, target, length: source.reach + target.reach + (source.type === 'folder' || target.type === 'folder' ? 34 : 60),
  }))
  scatter(bodies)
  const graph = { dots, bodies, edges, heat: 1 }
  follow(graph)
  return graph
}

/** Each note's sections, evenly round it, on as many rings as they need. */
function ring(dots: Dot[]) {
  const leaves = new Map<Dot, Dot[]>()
  for (const d of dots) if (d.home) leaves.set(d.home, [...(leaves.get(d.home) ?? []), d])
  for (const [note, all] of leaves) {
    let radius = note.r + RING
    for (let i = 0; i < all.length;) {
      const row = all.slice(i, i + Math.max(6, Math.floor((2 * Math.PI * radius) / 13)))
      row.forEach((d, k) => {
        const angle = -Math.PI / 2 + (k / row.length) * 2 * Math.PI + (radius % 1)
        d.r = d.reach = LEAF
        d.dx = Math.cos(angle) * radius
        d.dy = Math.sin(angle) * radius
      })
      note.reach = radius + LEAF
      i += row.length
      radius += RING_GAP
    }
  }
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/** A start near the end: folders round the middle, each with its notes about it. The same graph always starts the same. */
function scatter(bodies: Dot[]) {
  const folders = bodies.filter((d) => d.type === 'folder')
  const spread = 60 + 26 * Math.sqrt(bodies.length)
  folders.forEach((f, i) => {
    const angle = (i / folders.length) * 2 * Math.PI
    f.x = Math.cos(angle) * (folders.length > 1 ? spread : 0)
    f.y = Math.sin(angle) * (folders.length > 1 ? spread : 0)
  })
  const placed = new Map<Dot, number>()
  bodies.filter((d) => d.type !== 'folder').forEach((d, i) => {
    const hub = [...d.near].find((x) => x.type === 'folder')
    const n = (hub ? placed.get(hub) ?? 0 : i) + 1
    if (hub) placed.set(hub, n)
    const out = (hub ? 22 : 34) * Math.sqrt(n)
    d.x = (hub?.x ?? 0) + Math.cos(n * GOLDEN) * out
    d.y = (hub?.y ?? 0) + Math.sin(n * GOLDEN) * out
  })
}

/** Below this a dot moves less than anyone can see, and the graph is still. */
const COLD = 0.006

/** One step. `wide` is the drawing's width over its height, so the graph fills the shape it is given. */
export function tick(graph: BrainGraph, wide = 1): boolean {
  const { bodies, edges } = graph
  if (graph.heat <= COLD) return false
  const heat = graph.heat
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j]
      let dx = a.x - b.x, dy = a.y - b.y
      if (!dx && !dy) { dx = 0.1 * (i + 1); dy = 0.1 }
      const d = Math.sqrt(dx * dx + dy * dy)
      const room = a.reach + b.reach + 12
      const f = (heat * 90 * room) / (d * d * d)
      a.vx += dx * f; a.vy += dy * f
      b.vx -= dx * f; b.vy -= dy * f
      // Two dots on each other step straight apart, however cool the graph is.
      if (d < room) {
        const part = ((room - d) * 0.3) / d
        if (!a.held) { a.x += dx * part; a.y += dy * part }
        if (!b.held) { b.x -= dx * part; b.y -= dy * part }
      }
    }
  }
  for (const { source, target, length } of edges) {
    const dx = target.x - source.x, dy = target.y - source.y
    const d = Math.sqrt(dx * dx + dy * dy) || 1
    // A hub's many links share its weight, or they would fling it about.
    const f = (heat * 0.35 * (d - length)) / d / Math.sqrt(Math.min(source.near.size, target.near.size) || 1)
    const lean = source.near.size / (source.near.size + target.near.size)
    source.vx += dx * f * (1 - lean); source.vy += dy * f * (1 - lean)
    target.vx -= dx * f * lean; target.vy -= dy * f * lean
  }
  // Many bodies pull each other in enough; a full pull on each would pack them onto one another.
  const pull = heat * 0.045 * Math.min(1, 7 / Math.sqrt(bodies.length))
  const shape = Math.sqrt(Math.min(2.2, Math.max(0.45, wide)))
  for (const d of bodies) {
    if (d.held) { d.vx = d.vy = 0; continue }
    d.vx = (d.vx - (d.x * pull) / shape) * 0.6
    d.vy = (d.vy - d.y * pull * shape) * 0.6
    const speed = Math.hypot(d.vx, d.vy)
    const most = speed > 40 ? 40 / speed : 1
    d.x += d.vx * most
    d.y += d.vy * most
  }
  graph.heat *= 0.975
  follow(graph)
  return graph.heat > COLD
}

/** The sections go where their notes went. */
export function follow({ dots }: BrainGraph) {
  for (const d of dots) if (d.home) { d.x = d.home.x + d.dx; d.y = d.home.y + d.dy }
}

export interface View { x: number; y: number; scale: number }
export interface Size { width: number; height: number }

/** The whole graph in the middle of the drawing, with room at its sides for names. */
export function fitView({ bodies }: BrainGraph, { width, height }: Size): View {
  if (!bodies.length || !width || !height) return { x: width / 2, y: height / 2, scale: 1 }
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const d of bodies) {
    left = Math.min(left, d.x - d.reach); right = Math.max(right, d.x + d.reach)
    top = Math.min(top, d.y - d.reach); bottom = Math.max(bottom, d.y + d.reach)
  }
  const scale = Math.max(0.15, Math.min(1.25, (width - Math.min(160, width * 0.2)) / (right - left), (height - 110) / (bottom - top)))
  return { x: width / 2 - ((left + right) / 2) * scale, y: height / 2 - ((top + bottom) / 2) * scale, scale }
}

/** On screen: dots keep a size that can be seen and clicked however far out he zooms. */
export const screenRadius = (d: Pick<Dot, 'r'>, scale: number) => d.r * Math.min(1.8, Math.max(0.62, scale))

/** The dot under a point of the drawing, a few px of grace round it. The nearest, so a crowd is no trouble. */
export function dotAt({ dots }: BrainGraph, view: View, x: number, y: number): Dot | null {
  let best: Dot | null = null, least = Infinity
  for (const d of dots) {
    const away = Math.hypot(d.x * view.scale + view.x - x, d.y * view.scale + view.y - y) - screenRadius(d, view.scale)
    if (away <= 5 && away < least) { best = d; least = away }
  }
  return best
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** What a dot is, in words, for the line under its name. */
export function explain(d: Dot): string {
  const notes = [...d.near].filter((x) => x.type === 'note')
  const where = notes.length === 1 ? notes[0].label : count(notes.length, 'note')
  if (d.type === 'folder') return `Folder, ${count(notes.length, 'note')}`
  if (d.type === 'note') {
    const folder = [...d.near].find((x) => x.type === 'folder' && x.id !== LOOSE)
    return folder ? `Note in ${folder.label}` : 'Note'
  }
  if (d.type === 'person') return notes.length ? `Person, in ${where}` : 'Person'
  if (d.id.startsWith('section:')) return `Section of ${where}`
  return d.label.startsWith('#') ? `Tag in ${where}` : `Linked from ${where}`
}
