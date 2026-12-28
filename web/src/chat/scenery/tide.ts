import { TAU, clamp, hash, mix, noise, rgba, toRgb } from './math'
import type { Palette, tideGeometry } from './geometry'

type Geometry = ReturnType<typeof tideGeometry>
type Tide = ReturnType<typeof buildTide>

export function buildTide(g: Geometry) {
  const size = g.pitch,
    cols = Math.ceil(g.W / size),
    rows = Math.ceil(g.H / size)
  const n = cols * rows,
    random = new Float32Array(n),
    level = new Float32Array(n),
    cloud = new Float32Array(n),
    twinkle = new Float32Array(n)
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col
      random[i] = hash(col, row, 81)
      level[i] = hash(col, row, 4)
      cloud[i] = noise(col / 6, row / 5, 3) * 0.68 + noise(col / 3, row / 3, 7) * 0.32
      twinkle[i] = hash(col, row, 6) * TAU
    }
  return {
    size,
    cols,
    rows,
    random,
    level,
    cloud,
    twinkle,
    crest: new Float32Array(cols),
    back: new Float32Array(cols),
  }
}
/** A swell that leans the way it travels: a long back and a steep face. */
const roller = (a: number) => Math.sin(a - 0.5 * Math.sin(a))

export function drawTide(ctx: CanvasRenderingContext2D, g: Geometry, t: number, C: Tide, P: Palette, mirrored: boolean) {
  const { W, H, lift } = g,
    { size, cols, rows } = C
  ctx.clearRect(0, 0, W, H)
  const A = toRgb(P.a),
    B = toRgb(P.b)
  const wash = (x: number, color: string, opacity: number) => {
    ctx.save()
    ctx.translate(x * W, H * 1.05)
    ctx.scale(W * 0.68, H * 0.96)
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    grad.addColorStop(0, rgba(color, opacity))
    grad.addColorStop(0.5, rgba(color, opacity * 0.4))
    grad.addColorStop(1, rgba(color, 0))
    ctx.fillStyle = grad
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  wash(0.04, P.a, 0.13)
  wash(0.96, P.b, 0.13)
  // Two layers of water rolling one way. Lengths are in px, so a wave keeps its size in any
  // window; the parts of a layer travel at their own speeds, so crests catch each other, rise and
  // flatten instead of bobbing in place. A big one takes about 14 s to pass a point.
  for (let col = 0; col < cols; col++) {
    const x = ((mirrored ? cols - 1 - col : col) + 0.5) * size
    C.crest[col] =
      0.25 + 0.13 * roller(x / 150 - t * 0.46) * (1 + 0.45 * Math.sin(x / 520 - t * 0.23)) + 0.04 * Math.sin(x / 61 - t * 0.74 + 1.1) + 0.012 * Math.sin(x / 24 - t * 1.3)
    C.back[col] = 0.37 + 0.12 * roller(x / 215 - t * 0.27 + 2.4) + 0.045 * Math.sin(x / 92 - t * 0.44)
  }
  const pixel = Math.max(1, Math.round(size * 0.63))
  const line = (d: number) => Math.exp(-Math.abs(d) * 16)
  for (let row = 0; row < rows; row++) {
    const v = ((row + 0.5) * size) / H
    const y = H - (row + 0.5) * size
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col
      const x = (col + 0.5) * size,
        u = x / W
      const edge = Math.pow(Math.abs(u * 2 - 1), 1.6)
      const seaTop = Math.max(C.back[col], C.crest[col]) + lift
      if (v > seaTop + 0.01) continue
      const falloff = clamp((0.82 + 0.24 * edge - v) * 1.55)
      const mask = falloff * falloff * (3 - 2 * falloff)
      const value = line(C.crest[col] + lift - v) + 0.72 * line(C.back[col] + lift - v)
      const lv = C.level[i]
      if (C.random[i] > 0.44 + 0.6 * value) continue
      let alpha = (0.036 + value * 0.5) * (0.42 + lv * 0.87) * mask * (1 + 0.32 * Math.sin(t * 0.9 + C.twinkle[i]))
      const p = clamp(u * 1.34 - 0.17 + (C.cloud[i] - 0.5) * 0.5)
      const w = 0.03 + 0.12 * lv
      const r = mix(mix(A[0], B[0], p), 245, w)
      const green = mix(mix(A[1], B[1], p), 245, w)
      const b = mix(mix(A[2], B[2], p), 245, w)
      if (alpha < 0.012) continue
      ctx.globalAlpha = clamp(alpha)
      ctx.fillStyle = 'rgb(' + (r | 0) + ',' + (green | 0) + ',' + (b | 0) + ')'
      ctx.fillRect(Math.round(x - pixel / 2), Math.round(y - pixel / 2), pixel, pixel)
    }
  }
  ctx.globalAlpha = 1
}
