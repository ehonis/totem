// Which background a chat draws, picked from its id: random across chats, the same every
// time one is opened, nothing stored. Changing this list reshuffles the existing chats.
import { chatGlow } from '../glow'

/** Dark end to dark end. */
type ColorList = readonly [string, string, string, string, string, string]
export interface GradientScene {
  name: 'sunrise' | 'chrome' | 'silk'
  colors: ColorList
}
export type Scene = { name: 'tide'; colors: readonly [string, string] } | GradientScene

const LISTS = {
  sunset: ['#22050a', '#8a1220', '#e8382c', '#ff8f2b', '#ffddb0', '#22050a'],
  cobalt: ['#050817', '#0b1f86', '#1f4bff', '#8db0ff', '#edf2ff', '#050817'],
} satisfies Record<string, ColorList>

const GRADIENTS: Array<{ name: GradientScene['name']; lists: Array<keyof typeof LISTS> }> = [
  { name: 'sunrise', lists: ['sunset'] },
  { name: 'chrome', lists: ['cobalt'] },
  { name: 'silk', lists: ['sunset', 'cobalt'] },
]

/** FNV-1a like chatGlow's, then mixed. Plain, it is chatGlow's own number, and the chats that
    got Tide would share a few of the glow pairs. */
export function sceneHash(id: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

export function chatScene(id: string): Scene {
  const hash = sceneHash(id)
  const slot = hash % (GRADIENTS.length + 1)
  const gradient = GRADIENTS[slot - 1]
  if (!gradient) {
    const { a, b } = chatGlow(id)
    return { name: 'tide', colors: [a, b] }
  }
  const pick = Math.floor(hash / (GRADIENTS.length + 1)) % gradient.lists.length
  return { name: gradient.name, colors: LISTS[gradient.lists[pick]] }
}
