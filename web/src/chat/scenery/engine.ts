import { tideGeometry } from './geometry'
import type { Layout, Palette } from './geometry'
import { buildTide, drawTide } from './tide'

const FRAME_MS = 1000 / 30
type Paint = (time: number) => void

function makePainter(ctx: CanvasRenderingContext2D, palette: Palette, width: number, height: number, layout: Layout): Paint {
  const geometry = tideGeometry(width, height, layout)
  const cache = buildTide(geometry)
  return (time) => drawTide(ctx, geometry, time, cache, palette)
}

export function startScenery(canvas: HTMLCanvasElement, palette: Palette) {
  if (!window.CanvasRenderingContext2D) return
  const context = canvas.getContext('2d')
  if (!context) return
  const ctx = context

  const root = document.documentElement
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let onScreen = !window.IntersectionObserver
  let dirty = true
  let raf = 0
  let lastFrame = 0
  let nextFrame = 0
  let ambient = 40
  let painter: Paint | undefined
  let painterKey = ''
  let lastScale = 0

  const paused = () =>
    !onScreen ||
    document.hidden ||
    root.classList.contains('glow-paused') ||
    root.classList.contains('window-resizing') ||
    document.body.classList.contains('panel-resizing')
  const still = () => motion.matches || root.classList.contains('reduce-motion')

  function reconcile() {
    if (paused() || (!dirty && still())) {
      if (raf) cancelAnimationFrame(raf)
      raf = lastFrame = nextFrame = 0
    } else if (!raf) {
      raf = requestAnimationFrame(frame)
    }
  }

  function invalidate() {
    dirty = true
    reconcile()
  }

  function frame(now: number) {
    raf = 0
    if (paused()) {
      reconcile()
      return
    }
    if (now >= nextFrame - 0.5) {
      const scale = Math.min(window.devicePixelRatio || 1, 2)
      if (dirty || scale !== lastScale) {
        const rect = canvas.getBoundingClientRect()
        const width = Math.round(rect.width)
        const height = Math.round(rect.height)
        const layout = canvas.dataset.layout === 'chat' ? 'chat' : 'empty'
        const key = `${layout}/${width}/${height}/${scale}`
        if (width && height && key !== painterKey) {
          canvas.width = Math.round(width * scale)
          canvas.height = Math.round(height * scale)
          ctx.setTransform(scale, 0, 0, scale, 0, 0)
          painter = makePainter(ctx, palette, width, height, layout)
          painterKey = key
        }
        lastScale = scale
        dirty = false
      }

      if (lastFrame && !still()) ambient += Math.min(0.1, (now - lastFrame) / 1000)
      lastFrame = now
      nextFrame = Math.max(now - 0.5, nextFrame) + FRAME_MS
      painter?.(ambient)
    }
    reconcile()
  }

  const intersection =
    window.IntersectionObserver &&
    new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting
      if (onScreen && !still()) invalidate()
      else reconcile()
    })
  intersection?.observe(canvas)
  const resize = window.ResizeObserver && new ResizeObserver(invalidate)
  resize?.observe(canvas)
  const mutations = new MutationObserver((records) => {
    if (records.some((record) => record.target === canvas)) invalidate()
    else reconcile()
  })
  mutations.observe(root, { attributeFilter: ['class'] })
  mutations.observe(document.body, { attributeFilter: ['class'] })
  mutations.observe(canvas, { attributeFilter: ['data-layout'] })
  window.addEventListener('resize', invalidate)
  document.addEventListener('visibilitychange', reconcile)
  motion.addEventListener('change', reconcile)
  reconcile()

  return () => {
    if (raf) cancelAnimationFrame(raf)
    intersection?.disconnect()
    resize?.disconnect()
    mutations.disconnect()
    window.removeEventListener('resize', invalidate)
    document.removeEventListener('visibilitychange', reconcile)
    motion.removeEventListener('change', reconcile)
  }
}
