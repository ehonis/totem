import { tideGeometry } from './geometry'
import type { Layout } from './geometry'
import { gradientPainter } from './gradient'
import { sceneHash } from './scenes'
import type { Scene } from './scenes'
import { buildTide, drawTide } from './tide'

const FRAME_MS = 1000 / 30
// A gradient costs per pixel, so a very large window draws a little softer instead of slower.
const MAX_GRADIENT_PIXELS = 2.4e6

interface Painter {
  resize(width: number, height: number, scale: number, layout: Layout): void
  paint(time: number): void
}

function tidePainter(ctx: CanvasRenderingContext2D, [a, b]: readonly string[]): Painter {
  let geometry: ReturnType<typeof tideGeometry>
  let cache: ReturnType<typeof buildTide>
  return {
    resize(width, height, scale, layout) {
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      geometry = tideGeometry(width, height, layout)
      cache = buildTide(geometry)
    },
    paint: (time) => drawTide(ctx, geometry, time, cache, { a, b }),
  }
}

/** WebGL2 on a real GPU. On the processor a gradient would cost a core, so that counts as none;
    asked on a spare canvas, since one that has given out a WebGL context never gives a 2D one. */
let hasGpu: boolean | undefined
function gpuContext(canvas: HTMLCanvasElement) {
  if (!window.WebGL2RenderingContext) return null
  if (hasGpu === undefined) {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true })
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    const renderer = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : ''
    hasGpu = !!gl && !/swiftshader|llvmpipe|software|basic render/i.test(renderer)
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return hasGpu ? canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'low-power' }) : null
}

export function startScenery(canvas: HTMLCanvasElement, scene: Scene, threadId: string) {
  const gl = scene.name === 'tide' ? null : gpuContext(canvas)
  const ctx = !gl && window.CanvasRenderingContext2D ? canvas.getContext('2d') : null
  if (!gl && !ctx) return
  const makePainter = (): Painter | undefined => {
    if (gl && scene.name !== 'tide') return gradientPainter(gl, scene)
    // With no GPU the chat gets Tide in the gradient's strong colours.
    return ctx ? tidePainter(ctx, scene.name === 'tide' ? scene.colors : [scene.colors[2], scene.colors[3]]) : undefined
  }
  let painter = makePainter()
  // A driver that refuses the shader: this chat stays plain, the next ones get Tide.
  if (gl && !painter && !gl.isContextLost()) hasGpu = false

  const root = document.documentElement
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let onScreen = !window.IntersectionObserver
  let dirty = true
  let raf = 0
  let lastFrame = 0
  let nextFrame = 0
  let ambient = 40 + (sceneHash(threadId) % 600) // chats that share a scene are not in step
  let painterKey = ''
  let lastRatio = 0

  const paused = () =>
    !painter ||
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
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      if (dirty || ratio !== lastRatio) {
        const rect = canvas.getBoundingClientRect()
        const width = Math.round(rect.width)
        const height = Math.round(rect.height)
        const layout = canvas.dataset.layout === 'chat' ? 'chat' : 'empty'
        const scale = gl ? Math.min(ratio, Math.sqrt(MAX_GRADIENT_PIXELS / Math.max(1, width * height))) : ratio
        const key = `${layout}/${width}/${height}/${scale}`
        if (width && height && key !== painterKey) {
          canvas.width = Math.round(width * scale)
          canvas.height = Math.round(height * scale)
          painter?.resize(width, height, scale, layout)
          painterKey = key
        }
        lastRatio = ratio
        dirty = false
      }

      if (lastFrame && !still()) ambient += Math.min(0.1, (now - lastFrame) / 1000)
      lastFrame = now
      nextFrame = Math.max(now - 0.5, nextFrame) + FRAME_MS
      if (painterKey) painter?.paint(ambient)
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
  // The GPU can drop the context (a driver reset, a long sleep). It comes back empty.
  const lost = (event: Event) => {
    event.preventDefault()
    painter = undefined
  }
  const restored = () => {
    painter = makePainter()
    painterKey = ''
    invalidate()
  }
  canvas.addEventListener('webglcontextlost', lost)
  canvas.addEventListener('webglcontextrestored', restored)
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
    canvas.removeEventListener('webglcontextlost', lost)
    canvas.removeEventListener('webglcontextrestored', restored)
    // Browsers keep only so many contexts, and the next chat makes its own canvas.
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
