// A chat's background: which one, its colours, which way it travels and where in it the chat
// starts. All of it is random but drawn from the chat's id, so it is the same every time the
// chat is opened, with nothing stored.

const SCENES = ['tide', 'sunrise', 'chrome', 'silk'] as const
export interface Scene {
  name: (typeof SCENES)[number]
  /** Six sRGB hex colours, dark end to dark end. Tide takes the third and fourth. */
  colors: readonly [string, string, string, string, string, string]
  mirrored: boolean
  /** Seconds into its own movement. */
  start: number
}

/** FNV-1a, then mixed: similar ids land far apart. */
function sceneHash(id: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** Mulberry32: the same row of random numbers for the same seed. */
function randoms(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }
}

/** OKLCH to sRGB hex, with less chroma where the screen cannot show as much. */
function oklch(L: number, C: number, hue: number): string {
  const a = C * Math.cos((hue * Math.PI) / 180), b = C * Math.sin((hue * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  if (C > 0.001 && rgb.some((v) => v < 0 || v > 1)) return oklch(L, C * 0.95, hue)
  return '#' + rgb.map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0')).join('')
}

/** A random hue running on to one 15 to 140 degrees round the wheel, dark to pale. It never
    starts in the yellows, whose dark shades are olive; it can still brighten into them. */
function colorList(random: () => number): Scene['colors'] {
  const hue = 145 + random() * 280
  const swing = (15 + random() * 125) * (random() < 0.5 ? -1 : 1)
  // Yellow is at its strongest when light and blue when dark; one lightness for all makes mud.
  const strong = (h: number) => 0.63 + 0.12 * Math.cos(((h - 110) * Math.PI) / 180)
  const third = hue + swing * 0.25, fourth = hue + swing * 0.75
  const dark = oklch(0.16, 0.04, hue)
  return [dark, oklch(strong(hue) * 0.64, 0.24, hue), oklch(strong(third), 0.26, third), oklch(Math.min(0.77, strong(fourth) + 0.1), 0.24, fourth), oklch(0.92, 0.08, hue + swing), dark]
}

export function chatScene(id: string): Scene {
  const hash = sceneHash(id)
  const random = randoms(hash)
  return { name: SCENES[hash % SCENES.length], colors: colorList(random), mirrored: random() < 0.5, start: random() * 10000 }
}
