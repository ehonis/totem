export const TAU = Math.PI * 2

export function clamp(x: number, a = 0, b = 1) {
  return Math.min(b, Math.max(a, x))
}

export function mix(a: number, b: number, k: number) {
  return a + (b - a) * k
}

export function hash(x: number, y: number, seed: number) {
  let n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 75937)
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

export function noise(x: number, y: number, seed: number) {
  const i = Math.floor(x),
    j = Math.floor(y),
    s = x - i,
    t = y - j
  const u = s * s * (3 - 2 * s),
    v = t * t * (3 - 2 * t)
  return mix(mix(hash(i, j, seed), hash(i + 1, j, seed), u), mix(hash(i, j + 1, seed), hash(i + 1, j + 1, seed), u), v)
}

export const toRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

export function rgba(color: string, alpha: number) {
  return `rgba(${toRgb(color).join(',')},${clamp(alpha).toFixed(3)})`
}
