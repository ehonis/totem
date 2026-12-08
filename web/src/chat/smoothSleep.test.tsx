import React from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSmoothText } from './smooth'

// The streaming reply releases words a few per frame (smooth.ts). Once it has shown
// everything it has, the frame loop sleeps until more text arrives, instead of waking
// every frame for nothing for as long as the reply runs.

let frames: Array<(t: number) => void> = []
let clock = 0
beforeEach(() => {
  frames = []
  clock = 0
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => { frames.push(fn); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => { vi.unstubAllGlobals() })

/** Run one frame, 16 ms after the last. */
function frame() {
  const due = frames
  frames = []
  clock += 16
  act(() => { for (const fn of due) fn(clock) })
}

let shown = ''
function Reply({ text }: { text: string }) {
  shown = useSmoothText(text, true)
  return null
}

it('sleeps once caught up and wakes when the text grows', () => {
  const { rerender } = render(<Reply text="" />)
  frame()
  expect(frames).toHaveLength(0)
  rerender(<Reply text="one two three four five six seven eight nine ten" />)
  expect(frames).toHaveLength(1)
  for (let i = 0; i < 200 && frames.length; i++) frame()
  expect(shown).toBe('one two three four five six seven eight nine ten')
  expect(frames).toHaveLength(0)
  rerender(<Reply text="one two three four five six seven eight nine ten eleven twelve" />)
  expect(frames).toHaveLength(1)
  for (let i = 0; i < 200 && frames.length; i++) frame()
  expect(shown).toBe('one two three four five six seven eight nine ten eleven twelve')
  expect(frames).toHaveLength(0)
})

it('releases words at the same pace after a sleep as a loop that kept running', () => {
  // Twenty words land at once: at 0.45 s to clear the backlog, the first 16 ms frame shows 0.016 × 20 / 0.45 → 0
  // words (credit carries), and the words then come a frame at a time, never all at once.
  const text = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')
  const { rerender } = render(<Reply text="" />)
  frame()
  rerender(<Reply text={text} />)
  const seen: number[] = []
  for (let i = 0; i < 200 && frames.length; i++) { frame(); seen.push(shown.split(' ').filter(Boolean).length) }
  expect(seen[0]).toBeLessThan(3)
  expect(seen[seen.length - 1]).toBe(20)
  for (let i = 1; i < seen.length; i++) expect(seen[i] - seen[i - 1]).toBeLessThanOrEqual(2)
})
