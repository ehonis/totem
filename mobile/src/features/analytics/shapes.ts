// A chart's shapes as SVG paths, one for each colour, so a year of days is a handful of elements.
// The scale, gutter and column widths are web/src/analytics/Charts.tsx's. Pure.
import { amount, isWhole, ticks } from '../../lib/analytics/report'
import type { Mark } from './words'

const TOP = 8
const at = (n: number) => Number(n.toFixed(1))

export interface Frame {
  gutter: number
  step: number
  /** The plot's top and bottom. */
  top: number
  bottom: number
  bar: number
  ticks: { at: number; text: string; base: boolean }[]
  x: (i: number) => number
  y: (v: number) => number
}

export function frameOf({ marks, unit, stacked, most, count, width, height, letter }: {
  marks: Mark[]; unit: string; stacked: boolean; most?: number; count: number; width: number; height: number
  /** The axis labels' size. */
  letter: number
}): Frame {
  const values = marks.flatMap((m) => m.values.filter((v): v is number => v !== null))
  const sums = Array.from({ length: count }, (_, i) => marks.reduce((n, m) => n + (m.values[i] ?? 0), 0))
  const peak = most ?? Math.max(0, ...(stacked ? sums : values))
  // A column's length is its amount, so columns start at nothing. A line of readings far above it need not.
  const lowest = stacked || most || !values.length ? 0 : Math.min(...values)
  const scale = ticks(peak, isWhole(unit) && values.every(Number.isInteger), lowest < 0 || lowest > peak / 2 ? lowest : 0)
  const text = (t: number) => amount(t, unit).replace(/\.00$/, '')
  const gutter = Math.ceil(Math.max(...scale.map((t) => text(t).length)) * letter * .62 + 10)
  const step = Math.max(40, width - gutter) / count
  const bottom = height - letter * 1.9
  const [first, last] = [scale[0], scale[scale.length - 1]]
  const y = (v: number) => TOP + (bottom - TOP) * (1 - (v - first) / (last - first))
  return {
    gutter, step, top: TOP, bottom, y,
    bar: Math.min(24, Math.max(1, step - (step > 7 ? 2 : step > 3 ? 1 : 0))),
    ticks: scale.map((t) => ({ at: y(t), text: text(t), base: t === Math.max(0, first) })),
    x: (i) => gutter + (i + .5) * step,
  }
}

/** Stacked columns, the top one's corners rounded; the column still filling up is a path of its own, to be drawn paler. */
export function columnPaths(marks: Mark[], frame: Frame, running: number | null) {
  const { x, y, bar } = frame
  const out = marks.map((m) => ({ id: m.id, color: m.color, d: '', running: '' }))
  const count = marks[0]?.values.length ?? 0
  for (let i = 0; i < count; i++) {
    const parts = marks.flatMap((m, n) => m.values[i] ? [{ n, v: m.values[i]! }] : [])
    let under = 0
    parts.forEach(({ n, v }, k) => {
      const base = y(under) - (k && bar > 3 ? 2 : 0)
      under += v
      const h = Math.max(1, base - y(under))
      const r = k === parts.length - 1 ? Math.min(4, bar / 2, h) : 0
      const d = `M${at(x(i) - bar / 2)} ${at(base)}v${at(r - h)}q0 ${at(-r)} ${at(r)} ${at(-r)}h${at(bar - 2 * r)}q${at(r)} 0 ${at(r)} ${at(r)}v${at(h - r)}z`
      if (i === running) out[n].running += d
      else out[n].d += d
    })
  }
  return out
}

/** A line, broken where nothing was recorded, and the days with no neighbour, which need a dot to be seen. */
export function linePath(values: Mark['values'], { x, y }: Frame) {
  return {
    d: values.map((v, i) => v === null ? '' : `${values[i - 1] == null ? 'M' : 'L'}${at(x(i))} ${at(y(v))}`).join(''),
    alone: values.flatMap((v, i) => v !== null && values[i - 1] == null && values[i + 1] == null ? [i] : []),
  }
}

/** Slanted lines across a box, for days with nothing recorded. */
export function hatch(left: number, right: number, top: number, bottom: number, gap = 8): string {
  const height = bottom - top
  let d = ''
  // Each line rises from the foot; its ends are cut to the box.
  for (let foot = left - height + gap / 2; foot < right; foot += gap) {
    const from = Math.max(foot, left)
    const to = Math.min(foot + height, right)
    if (to > from) d += `M${at(from)} ${at(bottom - (from - foot))}L${at(to)} ${at(bottom - (to - foot))}`
  }
  return d
}

/** A line's days in the width of a word: one unit a day, 20 tall. */
export function sparkPaths(values: Mark['values'], recorded: (i: number) => boolean, { most, full }: { most?: number; full?: number } = {}) {
  const top = most ?? Math.max(1, ...values.map((v) => v ?? 0))
  const out = { base: '', bars: '', full: '' }
  values.forEach((v, i) => {
    if (v !== null || recorded(i)) out.base += `M${i} 19h1v1h-1z`
    if (!v) return
    const h = at(Math.max(1, Math.min(1, v / top) * 18))
    out[full !== undefined && v >= full ? 'full' : 'bars'] += `M${i + .08} 19v${-h}h.84v${h}z`
  })
  return out
}

/**
 * The height a report keeps for itself. Before anything was drawn in it that is `guess`, and then the
 * most it has needed (`had`). A single day also has `day`, what a finished day usually takes: today is
 * nearly always shorter, and the reports under it would move on the first step back.
 */
export function roomOf({ had, drawn, guess, day, fontScale }: { had?: number; drawn: boolean; guess: number; day?: number; fontScale: number }): number {
  const scale = Math.min(1.6, fontScale)
  return day ? Math.max(had ?? 0, day * scale) : had ?? (drawn ? 0 : guess * scale)
}
