export type Layout = 'empty' | 'chat'
export interface Palette {
  a: string
  b: string
}

export function tideGeometry(W: number, H: number, layout: Layout) {
  const pitch = (W < 460 ? 9 : 11) * 0.67
  const lift = W < 580 && layout === 'chat' ? 0.12 : 0
  return { W, H, pitch, lift }
}
