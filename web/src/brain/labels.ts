/**
 * Which names the Brain graph shows, and where. Names are placed most important first, each
 * beside its dot where it covers no other name and no dot; one with no such place is left
 * out, and is still in the list and on hover. Everything is in screen px.
 */

export interface LabelAsk {
  id: string
  text: string
  size: number
  /** Its dot's place, how far out the dot goes, and how far the sections round it go. */
  x: number
  y: number
  near: number
  clear: number
  /** Shown even over dots; never over another name. */
  must?: boolean
}
export interface Box { left: number; top: number; right: number; bottom: number }
export interface Label extends Box { id: string; text: string; size: number }
export interface Spot { x: number; y: number; r: number }

const CELL = 48
const GAP = 3

/** Things in a coarse grid, so a name is only checked against what is near it. */
function grid<T>(box: (t: T) => Box) {
  const cells = new Map<string, T[]>()
  const over = (b: Box, see: (key: string) => boolean | void) => {
    for (let x = Math.floor(b.left / CELL); x <= Math.floor(b.right / CELL); x++) {
      for (let y = Math.floor(b.top / CELL); y <= Math.floor(b.bottom / CELL); y++) if (see(`${x},${y}`)) return true
    }
    return false
  }
  return {
    add(t: T) { over(box(t), (k) => { const c = cells.get(k); if (c) c.push(t); else cells.set(k, [t]) }) },
    hits: (b: Box, test: (t: T) => boolean) => over(b, (k) => !!cells.get(k)?.some(test)),
    all(b: Box, test: (t: T) => boolean) {
      const found = new Set<T>()
      over(b, (k) => { for (const t of cells.get(k) ?? []) if (test(t)) found.add(t) })
      return [...found]
    },
  }
}

export const overlaps = (a: Box, b: Box, gap = 0) => a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap

export function placeLabels(asks: LabelAsk[], dots: Spot[], measure: (text: string, size: number, id: string) => number, area: { width: number; height: number }): Label[] {
  const names = grid<Label>((l) => l)
  const spots = grid<Spot>((d) => ({ left: d.x - d.r, right: d.x + d.r, top: d.y - d.r, bottom: d.y + d.r }))
  for (const d of dots) spots.add(d)
  const placed: Label[] = []
  for (const ask of asks) {
    if (ask.x < 0 || ask.y < 0 || ask.x > area.width || ask.y > area.height) continue
    const w = measure(ask.text, ask.size, ask.id), h = ask.size * 1.25
    const at = (left: number, top: number): Label => ({ id: ask.id, text: ask.text, size: ask.size, left, top, right: left + w, bottom: top + h })
    // Against the dot when nothing is there, else past the ring of sections round it.
    const tries = [ask.near + 4, ask.clear + 4].flatMap((off) => [
      at(ask.x + off, ask.y - h / 2), at(ask.x - off - w, ask.y - h / 2), at(ask.x - w / 2, ask.y + off - 1), at(ask.x - w / 2, ask.y - off + 1 - h),
    ])
      .filter((b) => b.left >= 2 && b.top >= 2 && b.right <= area.width - 2 && b.bottom <= area.height - 2)
      .filter((b) => !names.hits({ left: b.left - GAP, right: b.right + GAP, top: b.top - GAP, bottom: b.bottom + GAP }, (l) => overlaps(l, b, GAP)))
    /** How much of the dots a name there would hide. */
    const covered = (b: Box) => spots.all(b, (d) => {
      const dx = d.x - Math.min(b.right, Math.max(b.left, d.x)), dy = d.y - Math.min(b.bottom, Math.max(b.top, d.y))
      return dx * dx + dy * dy < d.r * d.r
    }).reduce((sum, d) => sum + d.r, 0)
    let label: Label | undefined, least = Infinity
    for (const b of tries) {
      const n = covered(b)
      if (n < least) { label = b; least = n }
      if (!n) break
    }
    if (least && !ask.must) continue
    if (!label) continue
    names.add(label)
    placed.push(label)
  }
  return placed
}
