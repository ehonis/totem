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
export function drawTide(ctx: CanvasRenderingContext2D, g: Geometry, t: number, C: Tide, P: Palette) {
  const { W, H, lift } = g,
    { size, cols, rows } = C
  ctx.fillStyle = '#0b0b0c'
  ctx.fillRect(0, 0, W, H)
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
  wash(0.04, P.a, 0.1)
  wash(0.96, P.b, 0.1)
  const phase = (t * TAU) / 18
  for (let col = 0; col < cols; col++) {
    const u = ((col + 0.5) * size) / W
    C.crest[col] =
      0.26 +
      0.15 * Math.cos(u * 5.9 + 0.4 + 0.38 * Math.sin(phase)) +
      0.1 * Math.sin(u * 10.8 + 0.4 - 0.62 * Math.sin(phase)) +
      0.056 * Math.sin(phase - 6.28 * u) +
      0.018 * Math.sin(u * 31 - phase * 2)
    C.back[col] =
      0.18 + 0.17 * Math.cos(u * 6.4 + 1.85 + 0.55 * Math.sin(phase * 0.8)) + 0.22 * u + 0.038 * Math.sin(phase + 9 * u)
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
      const seaTop = C.back[col] + lift
      if (v > seaTop + 0.01) continue
      const falloff = clamp((0.82 + 0.24 * edge - v) * 1.55)
      const mask = falloff * falloff * (3 - 2 * falloff)
      const value = line(C.crest[col] + lift - v) + 0.72 * line(seaTop - v)
      const lv = C.level[i]
      if (C.random[i] > 0.44 + 0.6 * value) continue
      let alpha = (0.032 + value * 0.425) * (0.42 + lv * 0.87) * mask * (1 + 0.32 * Math.sin(t * 0.9 + C.twinkle[i]))
      const p = clamp(u * 1.34 - 0.17 + (C.cloud[i] - 0.5) * 0.5)
      const w = 0.08 + 0.19 * lv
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
