import { describe, expect, it } from 'vitest'
import { chatScene } from './scenes'

describe('a chat\'s background', () => {
  const scenes = Array.from({ length: 4000 }, (_, i) => chatScene(`chat-${i}`))

  it('is about as likely to be any one of them, going either way', () => {
    const counts = new Map<string, number>()
    for (const { name, mirrored } of scenes) counts.set(name + mirrored, (counts.get(name + mirrored) || 0) + 1)
    expect(counts.size).toBe(8)
    for (const n of counts.values()) expect(n).toBeGreaterThan(400)
  })

  it('has colours of its own that are there again the next time', () => {
    expect(new Set(scenes.map((s) => s.colors.join())).size).toBeGreaterThan(3900)
    for (const color of scenes.flatMap((s) => s.colors)) expect(color).toMatch(/^#[0-9a-f]{6}$/)
    expect(chatScene('chat-7')).toEqual(scenes[7])
  })
})
