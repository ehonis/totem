// How a brand mark is coloured on its white tile. Shared: mobile/src/lib/connections/ink.ts
// is this file, byte for byte.

/** The brand's own colour, or dark ink when it is too light to read on white. */
export function markInk(hex: string): string {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.7 ? '#1c1d22' : `#${hex}`
}

/** The hue behind a letter, for a connection with no logo: always the same for one id. */
export function letterHue(id = ''): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360
  return h
}
