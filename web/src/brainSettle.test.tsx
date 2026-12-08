// The Brain graph's loop sleeps once nothing on it will visibly move again (#390's review):
// a node held only by weak gravity drifts at a tiny speed for a long time, so "slow" is not
// "still". Asleep, the graph is where a loop that never stopped (main's) would leave it, and
// it wakes on focus, hover, drag, zoom and resize.
import React from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

// One note and its folder on one spring: the pair swings through a turning point, where one frame is slow but the spring is still pulling.
const PAIR = { nodes: [{ id: 0, label: 'One note', type: 'note' }, { id: 1, label: 'Folder', type: 'folder' }], links: [{ source: 0, target: 1, kind: 'contains' }] }
const SMALL = { nodes: Array.from({ length: 5 }, (_, id) => ({ id, label: String(id), type: 'note' })), links: [[0, 1], [0, 3], [1, 4]].map(([source, target]) => ({ source, target, kind: 'contains' })) }
// A bigger seeded graph: 40 notes, folders and people, a few links each, some loose.
let seed = 384
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const BIG = {
  nodes: Array.from({ length: 40 }, (_, id) => ({ id, label: String(id), type: ['note', 'folder', 'person', 'topic'][id % 4] })),
  links: Array.from({ length: 45 }, () => ({ source: Math.floor(rand() * 40), target: Math.floor(rand() * 40), kind: rand() < 0.5 ? 'contains' : 'mentions' })).filter((l) => l.source !== l.target),
}
const graph = vi.hoisted(() => ({ nodes: [] as unknown[], links: [] as unknown[] }))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getBrain: async () => ({ nodes: graph.nodes.map((n) => ({ ...(n as object) })), links: graph.links.map((l) => ({ ...(l as object) })) }),
}))
const { default: BrainView } = await import('./components/BrainView')

for (const [name, g] of [['one note and its folder', PAIR], ['five nodes, one left loose', SMALL], ['forty nodes', BIG]] as const) it(`settles at equilibrium and wakes on focus, hover, drag, zoom and resize (${name})`, async () => {
  graph.nodes = g.nodes
  graph.links = g.links
  const queue = new Map<number, FrameRequestCallback>()
  let serial = 0
  let now = 0
  let resize: ResizeObserverCallback
  let positions: [number, number][] = []
  const transform = vi.fn()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { queue.set(++serial, cb); return serial })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { queue.delete(id) })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const noop = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    save: noop, restore: noop, beginPath: noop, fill: noop, stroke: noop, fillText: noop,
    scale: transform, translate: noop, moveTo: noop, lineTo: noop,
    clearRect: () => { positions = [] },
    arc: (x: number, y: number) => { positions.push([x, y]) },
  } as unknown as CanvasRenderingContext2D)
  const view = render(<BrainView onAuthError={noop} />)
  try {
    const canvas = await waitFor(() => {
      const canvas = view.container.querySelector('canvas')
      expect(canvas).toBeTruthy()
      // The canvas can be in the page before the effect that starts the loop has run.
      expect(queue.size).toBeGreaterThan(0)
      return canvas!
    })
    const frame = () => {
      const frames = [...queue.values()]
      queue.clear()
      now += 16
      for (const cb of frames) cb(now)
    }
    let frames = 0
    // The forty-node graph sleeps after about 6,100 frames: a loop that kept running for minutes fails here.
    while (queue.size && frames < 8000) { frame(); frames++ }
    expect(frames).toBeGreaterThan(0)
    expect(queue.size).toBe(0)
    const before = positions.map(([x, y]) => [x, y])
    const requireWake = (event: () => void) => {
      event()
      expect(queue.size).toBeGreaterThan(0)
      frame()
    }
    requireWake(() => window.dispatchEvent(new Event('focus')))
    const [hoverX, hoverY] = positions[0]
    requireWake(() => window.dispatchEvent(new MouseEvent('mousemove', { clientX: hoverX, clientY: hoverY })))
    requireWake(() => canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, clientY: 10 })))
    window.dispatchEvent(new MouseEvent('mouseup'))
    requireWake(() => canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })))
    expect(transform.mock.calls.some(([scale]) => scale > 1)).toBe(true)
    requireWake(() => resize([], null as unknown as ResizeObserver))
    for (let n = 0; n < 1200; n++) {
      if (!queue.size) window.dispatchEvent(new Event('focus'))
      frame()
    }
    const movement = Math.max(...positions.map(([x, y], i) => Math.hypot(x - before[i][0], y - before[i][1])))
    expect(movement, 'maximum node drift after first sleeping frame').toBeLessThan(1)
  } finally {
    view.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
