import { describe, expect, it } from 'vitest'
import { CHAT_GLOWS } from '../glow'
import { chatScene } from './scenes'

describe('a chat\'s background', () => {
  const scenes = Array.from({ length: 4000 }, (_, i) => chatScene(`chat-${i}`))

  it('is about as likely to be any one of them', () => {
    const counts = new Map<string, number>()
    for (const { name } of scenes) counts.set(name, (counts.get(name) || 0) + 1)
    expect([...counts.keys()].sort()).toEqual(['chrome', 'silk', 'sunrise', 'tide'])
    for (const n of counts.values()) expect(n).toBeGreaterThan(800)
  })

  it('gives Tide every glow pair', () => {
    expect(new Set(scenes.filter((s) => s.name === 'tide').map((s) => s.colors.join())).size).toBe(CHAT_GLOWS.length)
  })
})
