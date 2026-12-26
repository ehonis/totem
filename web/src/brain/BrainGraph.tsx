import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowsPointingOutIcon, Hi, MinusIcon, PlusIcon } from '../icons'
import { prefersStill } from '../landing'
import { placeLabels, type Label, type LabelAsk } from './labels'
import { dotAt, explain, fitView, follow, screenRadius, tick, type BrainGraph as Graph, type Dot, type View } from './layout'

/** How much of the drawing's right side the open note covers (brain.css has the same two numbers). */
const READER = 480
const READER_BESIDE = 700
export const readerCover = (width: number) => (width >= READER_BESIDE ? READER : 0)

const KINDS = [['folder', 'Folder'], ['note', 'Note'], ['topic', 'Section or tag'], ['person', 'Person']] as const
const short = (s: string) => (s.length > 28 ? `${s.slice(0, 27).trimEnd()}…` : s)
const MIN_SCALE = 0.15
const MAX_SCALE = 4
/** Settling gets this much of a frame before the page has its turn. */
const SLICE_MS = 12
const GLIDE_MS = 180

interface Props {
  graph: Graph
  /** The open note, and the note under the pointer or the focus in the list. */
  selected: Dot | null
  lit: Dot | null
  /** While the list is narrowed, the dots of the notes it shows; the rest step back. */
  shown: Set<Dot> | null
  reading: boolean
  onPick: (dot: Dot) => void
}

/**
 * The notes as a drawing. It is laid out before it is first drawn, so nothing swarms on the
 * way in, and from then on a frame is drawn only when something changed.
 */
export default function BrainGraph(props: Props) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(props)
  latest.current = props
  const drawing = useRef<ReturnType<typeof start> | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const { graph, selected, lit, shown, reading } = props

  useEffect(() => {
    if (!box.current || !canvas.current) return undefined
    const d = start(box.current, canvas.current, graph, latest, setTip)
    drawing.current = d
    return () => { drawing.current = null; d.stop() }
  }, [graph])
  useEffect(() => { drawing.current?.redraw() }, [lit, shown])
  useEffect(() => { drawing.current?.uncover() }, [selected, reading])

  const notes = graph.dots.filter((d) => d.type === 'note').length
  return (
    <div className="brain-graph" ref={box}>
      <canvas ref={canvas} role="img" aria-label={`How your ${notes} ${notes === 1 ? 'note connects' : 'notes connect'}. The list opens the same notes.`} />
      {tip && <DotTip {...tip} />}
      <ul className="brain-legend" aria-hidden>
        {KINDS.map(([type, name]) => <li key={type}><i className={`brain-dot ${type}`} />{name}</li>)}
      </ul>
      <div className="brain-zoom" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => drawing.current?.zoom(1 / 1.4)}><Hi icon={MinusIcon} size={16} /></button>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => drawing.current?.zoom(1.4)}><Hi icon={PlusIcon} size={16} /></button>
        <button type="button" aria-label="Show the whole graph" title="Show the whole graph" onClick={() => drawing.current?.fit()}><Hi icon={ArrowsPointingOutIcon} size={16} /></button>
      </div>
    </div>
  )
}

interface Tip { dot: Dot; x: number; y: number; r: number }

/** What the dot under the pointer is. Above it, or below when there is no room. */
function DotTip({ dot, x, y, r }: Tip) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const me = el.current, box = me?.parentElement
    if (!me || !box) return
    const w = me.offsetWidth, h = me.offsetHeight
    me.style.left = `${Math.max(8, Math.min(box.clientWidth - w - 8, x - w / 2))}px`
    me.style.top = `${y - r - h - 8 >= 8 ? y - r - h - 8 : y + r + 8}px`
  }, [dot, x, y, r])
  return (
    <div className="brain-tip" ref={el} role="tooltip">
      <strong>{dot.label}</strong>
      <span>{explain(dot)}</span>
    </div>
  )
}

function start(box: HTMLElement, canvas: HTMLCanvasElement, graph: Graph, props: { current: Props }, setTip: (tip: Tip | null) => void) {
  const ctx = canvas.getContext('2d')
  const size = { width: 0, height: 0 }
  /** Device pixels to a CSS pixel, as the canvas was last sized for. */
  let ratio = 1
  let view: View = { x: 0, y: 0, scale: 1 }
  let raf = 0
  let settled = false
  /** He has moved or zoomed it, so a new size no longer fits it again. */
  let touched = false
  let over: Dot | null = null
  let drag: { dot: Dot | null; x: number; y: number; moved: number } | null = null
  let glide: { from: View; to: View; at: number } | null = null
  const widths = new Map<string, number>()
  const family = getComputedStyle(box).fontFamily || 'sans-serif'

  /** The width no open note covers. */
  const open = () => size.width - (props.current.reading ? readerCover(size.width) : 0)
  const wide = () => size.width / size.height || 1
  const wake = () => { if (!raf) raf = requestAnimationFrame(frame) }

  function frame(now: number) {
    raf = 0
    if ((window.devicePixelRatio || 1) !== ratio) resize()
    // Hidden (a narrow page shows only the list): it is laid out when it first has a size.
    if (!ctx || !size.width || !size.height) return
    if (!settled) {
      const until = performance.now() + SLICE_MS
      do { settled = !tick(graph, wide()) } while (!settled && performance.now() < until)
      if (!settled) { wake(); return }
      view = inSight(fitView(graph, size))
    }
    let moving = false
    if (glide) {
      const t = Math.min(1, Math.max(0, (now - glide.at) / GLIDE_MS))
      const e = 1 - (1 - t) ** 3
      const { from, to } = glide
      view = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, scale: from.scale + (to.scale - from.scale) * e }
      if (t < 1) moving = true
      else glide = null
    }
    if (!prefersStill() && tick(graph, wide())) moving = true
    draw()
    if (moving) wake()
  }

  function go(to: View) {
    if (!settled || prefersStill()) { glide = null; view = to } else glide = { from: view, to, at: performance.now() }
    over = null
    setTip(null)
    wake()
  }

  /** The view moved so the open note's dot is in sight, beside the note rather than under it; the same view when it is. */
  function inSight(now: View): View {
    const { selected } = props.current
    if (!selected || !settled || !size.width) return now
    const room = open()
    const x = selected.x * now.scale + now.x, y = selected.y * now.scale + now.y
    const inset = Math.min(70, room / 4)
    if (x >= inset && x <= room - inset && y >= 40 && y <= size.height - 40) return now
    const dx = Math.min(room - inset, Math.max(inset, x)) - x
    const dy = Math.min(size.height - 60, Math.max(60, y)) - y
    return { ...now, x: now.x + dx, y: now.y + dy }
  }
  function uncover() {
    const now = glide?.to ?? view, to = inSight(now)
    if (to === now) wake()
    else go(to)
  }

  function draw() {
    if (!ctx) return
    const { selected, lit, shown } = props.current
    const css = getComputedStyle(box)
    const color = (name: string, other: string) => css.getPropertyValue(name).trim() || other
    const paint: Record<string, string> = { folder: color('--accent-2', '#7c5cff'), note: color('--accent', '#5b8cff'), topic: color('--green', '#3fb950'), person: color('--amber', '#e3b341') }
    const text = color('--text', '#e6e8ee'), ground = color('--bg', '#0f1115')
    const at = (d: Dot) => [d.x * view.scale + view.x, d.y * view.scale + view.y] as const
    const main = drag?.dot ?? over ?? lit
    const bright = main ? (d: Dot) => d === main || main.near.has(d) : shown ? (d: Dot) => shown.has(d) : () => true

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, size.width, size.height)

    const lines = (some: (a: Dot, b: Dot) => boolean, alpha: number, width: number, stroke: string) => {
      ctx.globalAlpha = alpha
      ctx.lineWidth = width
      ctx.strokeStyle = stroke
      ctx.beginPath()
      const line = (a: Dot, b: Dot) => {
        if (!some(a, b)) return
        ctx.moveTo(...at(a))
        ctx.lineTo(...at(b))
      }
      for (const { source, target } of graph.edges) line(source, target)
      for (const d of graph.dots) if (d.home) line(d.home, d)
      ctx.stroke()
    }
    lines((a, b) => !main || (a !== main && b !== main), main || shown ? 0.07 : 0.15, 1, text)
    if (main) lines((a, b) => a === main || b === main, 0.8, 1.4, paint[main.type])

    for (const d of graph.dots) {
      const [x, y] = at(d)
      const r = screenRadius(d, view.scale)
      if (x < -r || y < -r || x > size.width + r || y > size.height + r) continue
      ctx.globalAlpha = bright(d) ? (d.home && d !== main ? 0.75 : 1) : 0.2
      ctx.fillStyle = paint[d.type]
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fill()
      if (d !== selected && d !== main) continue
      ctx.globalAlpha = 1
      ctx.lineWidth = 2
      ctx.strokeStyle = text
      ctx.beginPath()
      ctx.arc(x, y, r + 3, 0, Math.PI * 2)
      ctx.stroke()
    }

    for (const l of names(main, selected, bright)) {
      ctx.globalAlpha = bright(l.dot) ? 1 : 0.4
      ctx.font = font(l.size, l.dot)
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 4
      ctx.strokeStyle = ground
      ctx.strokeText(l.text, l.left, (l.top + l.bottom) / 2)
      ctx.fillStyle = text
      ctx.fillText(l.text, l.left, (l.top + l.bottom) / 2)
    }
    ctx.globalAlpha = 1
  }

  const font = (px: number, d: Dot) => `${d.type === 'folder' ? 600 : 400} ${px}px ${family}`

  /** The names there is room for: what he points at, then folders, people and notes, longest notes first. */
  function names(main: Dot | null, selected: Dot | null, bright: (d: Dot) => boolean): (Label & { dot: Dot })[] {
    const byId = new Map<string, Dot>()
    const asks: (LabelAsk & { rank: number })[] = []
    for (const d of graph.dots) {
      const pointed = d === main || d === selected
      const beside = !!main && main.near.has(d)
      // The tip already says the name of the dot under the pointer.
      if (d === over && !drag) continue
      if (d.home && !pointed && !beside && view.scale < 1.5) continue
      if (!pointed && !bright(d) && d.type !== 'folder') continue
      const kind = d.type === 'folder' ? 20 : d.type === 'person' ? 12 : d.home ? 0 : d.type === 'note' ? 5 + d.r / 10 : 3
      byId.set(d.id, d)
      asks.push({
        id: d.id, text: short(d.label), size: d.type === 'folder' || pointed ? 13 : 12,
        x: d.x * view.scale + view.x, y: d.y * view.scale + view.y,
        near: screenRadius(d, view.scale) + (d === selected || d === main ? 4 : 0),
        clear: Math.max(screenRadius(d, view.scale), d.reach * view.scale) + 2,
        must: pointed || d.type === 'folder',
        rank: pointed ? 100 : beside ? 50 + kind : kind,
      })
    }
    asks.sort((a, b) => b.rank - a.rank)
    // A name may lie over a dot that has stepped back.
    const spots = graph.dots.filter(bright).map((d) => ({ x: d.x * view.scale + view.x, y: d.y * view.scale + view.y, r: screenRadius(d, view.scale) + 1 }))
    const measure = (text: string, px: number, id: string) => {
      const f = font(px, byId.get(id)!), key = `${f}|${text}`
      let w = widths.get(key)
      if (w === undefined) { ctx!.font = f; w = ctx!.measureText(text).width; widths.set(key, w) }
      return w
    }
    return placeLabels(asks, spots, measure, { width: open(), height: size.height }).map((l) => ({ ...l, dot: byId.get(l.id)! }))
  }

  function resize() {
    const width = box.clientWidth, height = box.clientHeight
    const now = window.devicePixelRatio || 1
    // The observer's first word is the size it already has.
    if (width === size.width && height === size.height && now === ratio) return
    size.width = width
    size.height = height
    ratio = now
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    if (settled && !touched && width && height) { glide = null; view = inSight(fitView(graph, size)); over = null; setTip(null) }
    // A new size clears the canvas; drawn now, it never shows empty.
    if (settled && width && height) draw()
    else wake()
  }

  const place = (e: MouseEvent) => {
    const b = canvas.getBoundingClientRect()
    return { x: e.clientX - b.left, y: e.clientY - b.top }
  }
  function point(x: number, y: number) {
    const dot = settled ? dotAt(graph, view, x, y) : null
    canvas.style.cursor = dot ? 'pointer' : 'grab'
    if (dot === over) return
    over = dot
    setTip(dot && { dot, x: dot.x * view.scale + view.x, y: dot.y * view.scale + view.y, r: screenRadius(dot, view.scale) })
    wake()
  }
  function onDown(e: PointerEvent) {
    if (e.button || !settled) return
    const { x, y } = place(e)
    drag = { dot: dotAt(graph, view, x, y), x, y, moved: 0 }
    canvas.setPointerCapture?.(e.pointerId)
  }
  function onMove(e: PointerEvent) {
    const { x, y } = place(e)
    if (!drag) { if (e.pointerType !== 'touch') point(x, y); return }
    const dx = x - drag.x, dy = y - drag.y
    drag.moved += Math.abs(dx) + Math.abs(dy)
    drag.x = x
    drag.y = y
    if (drag.moved < 5) return
    touched = true
    glide = null
    canvas.style.cursor = 'grabbing'
    if (over) { over = null; setTip(null) }
    // A section goes where its note goes, so it is the note that is held.
    const dot = drag.dot?.home ?? drag.dot
    if (dot) {
      dot.held = true
      dot.x += dx / view.scale
      dot.y += dy / view.scale
      follow(graph)
      // The dots about it make way, unless he asked for less motion.
      if (!prefersStill()) graph.heat = Math.max(graph.heat, 0.12)
    } else view = { ...view, x: view.x + dx, y: view.y + dy }
    wake()
  }
  function onUp(e: PointerEvent) {
    if (!drag) return
    const { dot, moved } = drag
    drag = null
    for (const d of graph.bodies) d.held = false
    if (moved < 5 && dot && e.type === 'pointerup') props.current.onPick(dot)
    const { x, y } = place(e)
    if (e.type === 'pointerup' && e.pointerType !== 'touch') point(x, y)
    wake()
  }
  const onLeave = () => { if (over && !drag) { over = null; setTip(null); wake() } }
  /** The point stays where it is while the rest grows round it. */
  const scaled = (from: View, by: number, x: number, y: number): View => {
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, from.scale * by))
    return { x: x - (x - from.x) * (scale / from.scale), y: y - (y - from.y) * (scale / from.scale), scale }
  }
  function onWheel(e: WheelEvent) {
    e.preventDefault()
    if (!settled) return
    touched = true
    glide = null
    const { x, y } = place(e)
    const by = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY
    view = scaled(view, Math.exp(-Math.max(-120, Math.min(120, by)) * (e.ctrlKey ? 0.01 : 0.002)), x, y)
    over = null
    setTip(null)
    point(x, y)
    wake()
  }

  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onUp)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  const sizes = new ResizeObserver(resize)
  sizes.observe(box)
  // Settings can change the colours while the page is behind it.
  const theme = new MutationObserver(() => { if (settled) wake() })
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-background', 'style'] })
  // A window moved to a sharper or a coarser screen keeps its size, so nothing else says it.
  let density: MediaQueryList | undefined
  function onDensity() {
    density?.removeEventListener('change', onDensity)
    density = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    density?.addEventListener('change', onDensity)
    resize()
  }
  onDensity()

  return {
    redraw: wake,
    uncover,
    zoom(by: number) { touched = true; go(scaled(glide?.to ?? view, by, size.width / 2, size.height / 2)) },
    fit() { touched = false; go(fitView(graph, size)) },
    stop() {
      cancelAnimationFrame(raf)
      sizes.disconnect()
      theme.disconnect()
      density?.removeEventListener('change', onDensity)
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('pointerleave', onLeave)
      canvas.removeEventListener('wheel', onWheel)
    },
  }
}
