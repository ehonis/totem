// The Brain page: a list of the notes beside a graph of them that can be read. The graph is
// laid out before it is drawn, its names never cover each other, and it draws nothing while
// nothing on it changes.
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestLanding } from './landing'

type Node = { id: string; type: string; label: string; path?: string; val?: number }
const bridge = vi.hoisted(() => ({ graph: async (): Promise<any> => ({ nodes: [], links: [] }), note: async (_path: string): Promise<any> => ({}) }))
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), getBrain: () => bridge.graph(), getNote: (path: string) => bridge.note(path) }))
const { default: BrainView } = await import('./components/BrainView')

/** Notes over a few folders, each with sections, some naming a person or a shared tag. */
function notes(count: number) {
  const nodes: Node[] = [], links: { source: string; target: string }[] = []
  const add = (n: Node) => { if (!nodes.some((x) => x.id === n.id)) nodes.push(n) }
  for (let i = 0; i < count; i += 1) {
    const folder = ['garden', 'travel', 'training', 'reading', 'cooking'][i % 5]
    const path = `${folder}/note-${i}.md`, id = `note:${path}`
    add({ id: `folder:${folder}`, type: 'folder', label: folder })
    add({ id, type: 'note', label: `Note number ${i} about ${folder}`, path, val: 3 + (i % 9) })
    links.push({ source: `folder:${folder}`, target: id })
    for (let s = 0; s < i % 5; s += 1) {
      add({ id: `section:${path}#part ${s}`, type: 'topic', label: `Part ${s}` })
      links.push({ source: id, target: `section:${path}#part ${s}` })
    }
    if (i % 6 === 0) { add({ id: `person:p${i % 4}`, type: 'person', label: `Person ${i % 4}` }); links.push({ source: id, target: `person:p${i % 4}` }) }
    if (i % 7 === 0) { add({ id: 'topic:weekend', type: 'topic', label: '#weekend' }); links.push({ source: id, target: 'topic:weekend' }) }
  }
  return { nodes, links }
}
const SMALL = {
  nodes: [
    { id: 'folder:home', type: 'folder', label: 'home' }, { id: 'folder:root', type: 'folder', label: 'root' },
    { id: 'note:home/garden.md', type: 'note', label: 'Garden plan', path: 'home/garden.md' },
    { id: 'note:home/paint.md', type: 'note', label: 'Paint colours', path: 'home/paint.md' },
    { id: 'note:ideas.md', type: 'note', label: 'Ideas', path: 'ideas.md' },
    { id: 'section:home/garden.md#spring', type: 'topic', label: 'Spring' },
    { id: 'person:robin', type: 'person', label: 'Robin' },
  ],
  links: [['folder:home', 'note:home/garden.md'], ['folder:home', 'note:home/paint.md'], ['folder:root', 'note:ideas.md'], ['note:home/garden.md', 'section:home/garden.md#spring'], ['note:home/garden.md', 'person:robin'], ['note:ideas.md', 'person:robin']]
    .map(([source, target]) => ({ source, target })),
}
const GARDEN = '# Garden plan\n\nTomatoes by the fence.\n\n## Spring\n\nStart the seeds.\n\n## Summer\n\nWater often.'

// ---- a canvas that remembers what is on it ----
interface Word { text: string; left: number; right: number; top: number; bottom: number }
const page = { width: 0, height: 0 }
const canvas = { words: [] as Word[], dots: [] as [number, number][], draws: 0, scale: 0 }
const frames = new Map<number, FrameRequestCallback>()
let resized: () => void = () => {}
let serial = 0
const PX = 7

beforeEach(() => {
  Object.assign(page, { width: 840, height: 900 })
  Object.assign(canvas, { words: [], dots: [], draws: 0, scale: 0 })
  frames.clear()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.set(++serial, cb); return serial })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { frames.delete(id) })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => page.width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => page.height)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb } observe() { queueMicrotask(resized) } disconnect() {} })
  // jsdom has no PointerEvent; a mouse event carries all the graph reads.
  vi.stubGlobal('PointerEvent', MouseEvent)
  const noop = () => {}
  let last: [number, number] = [0, 0]
  const ctx = {
    font: '', setTransform: (x: number) => { canvas.scale = x }, beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop, strokeText: noop,
    clearRect: () => { canvas.words = []; canvas.dots = []; canvas.draws += 1 },
    // A dot is filled; the ring round one is only a line.
    arc: (x: number, y: number) => { last = [x, y] },
    fill: () => { canvas.dots.push(last) },
    measureText: (text: string) => ({ width: text.length * PX }),
    fillText(text: string, x: number, y: number) {
      const high = Number(/(\d+)px/.exec(this.font)![1]) * 1.25
      canvas.words.push({ text, left: x, right: x + text.length * PX, top: y - high / 2, bottom: y + high / 2 })
    },
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  bridge.graph = async () => SMALL
  bridge.note = async (path) => ({ path, markdown: path === 'home/garden.md' ? GARDEN : `# ${path}\n\nText of ${path}.` })
})
afterEach(() => {
  cleanup()
  document.documentElement.classList.remove('reduce-motion')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const frame = () => act(async () => {
  const due = [...frames.values()]
  frames.clear()
  for (const cb of due) cb(performance.now())
})
/** Frames until it asks for no more. */
async function settle(most = 3000) {
  let n = 0
  while (frames.size && n < most) { await frame(); n += 1 }
  expect(frames.size, 'still asking for frames').toBe(0)
  return n
}
async function open(props: Partial<React.ComponentProps<typeof BrainView>> = {}) {
  const view = render(<BrainView onAuthError={() => {}} {...props} />)
  await screen.findByRole('navigation', { name: 'Notes' })
  await waitFor(() => expect(frames.size).toBeGreaterThan(0))
  await settle()
  return view.container.querySelector('canvas')!
}
const at = (name: string) => {
  const w = canvas.words.find((x) => x.text === name)
  expect(w, `${name} is named on the graph`).toBeTruthy()
  // Its dot is the nearest one to the name.
  const mid = [(w!.left + w!.right) / 2, (w!.top + w!.bottom) / 2]
  const gap = ([x, y]: [number, number]) => Math.hypot(x - Math.min(w!.right, Math.max(w!.left, x)), y - Math.min(w!.bottom, Math.max(w!.top, y)))
  const [clientX, clientY] = [...canvas.dots].sort((a, b) => gap(a) - gap(b) || Math.hypot(a[0] - mid[0], a[1] - mid[1]) - Math.hypot(b[0] - mid[0], b[1] - mid[1]))[0]
  return { clientX, clientY }
}
const click = async (el: Element, where: { clientX: number; clientY: number }) => {
  await act(async () => { fireEvent.pointerDown(el, where); fireEvent.pointerUp(el, where); fireEvent.pointerLeave(el) })
}
const row = (name: string) => within(screen.getByRole('navigation', { name: 'Notes' })).getByRole('button', { name: new RegExp(`^${name}`) })
const reader = () => screen.queryByRole('article')

describe('the graph', () => {
  // The room it has at 1440x900 and 1180x820, with the chats panel open and hidden.
  for (const [width, height] of [[840, 900], [1108, 900], [580, 820], [848, 820]]) for (const count of [40, 300]) {
    it(`names never cover each other: ${count} notes in ${width}x${height}`, async () => {
      Object.assign(page, { width, height })
      bridge.graph = async () => notes(count)
      await open()
      const words = canvas.words
      expect(words.length).toBeGreaterThan(8)
      for (const folder of ['garden', 'travel', 'training', 'reading', 'cooking']) expect(words.map((w) => w.text)).toContain(folder)
      for (const [i, a] of words.entries()) {
        expect(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, `${a.text} is cut off`).toBe(true)
        for (const b of words.slice(i + 1)) expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, `${a.text} over ${b.text}`).toBe(false)
      }
    })
  }

  it('is laid out before it is drawn, then draws nothing until something changes', async () => {
    bridge.graph = async () => notes(300)
    const el = await open()
    const drawn = canvas.draws
    const [first] = canvas.dots
    expect(drawn).toBe(1)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(frames.size).toBe(0)

    await act(async () => { fireEvent.wheel(el, { deltaY: -100, clientX: 400, clientY: 400 }) })
    await settle(3)
    expect(canvas.dots[0]).not.toEqual(first)
    await act(async () => { page.width = 700; resized() })
    await settle(3)
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole graph' }))
    await waitFor(async () => { await frame(); expect(frames.size).toBe(0) })
  })

  it('makes room round a dot he drags, and stops again', async () => {
    const el = await open()
    const before = [...canvas.dots]
    const from = at('Garden plan')
    await act(async () => { fireEvent.pointerDown(el, from); fireEvent.pointerMove(el, { clientX: from.clientX + 60, clientY: from.clientY + 40 }) })
    expect(await settle()).toBeGreaterThan(5)
    fireEvent.pointerUp(el, { clientX: from.clientX + 60, clientY: from.clientY + 40 })
    await settle()
    expect(canvas.dots.filter(([x, y], i) => Math.hypot(x - before[i][0], y - before[i][1]) > 1).length).toBeGreaterThan(2)
    expect(reader(), 'a drag is no click').toBeNull()
  })

  it('with less motion, moves only what he drags, and jumps instead of gliding', async () => {
    document.documentElement.classList.add('reduce-motion')
    const el = await open()
    const before = [...canvas.dots]
    const from = at('Paint colours')
    await act(async () => { fireEvent.pointerDown(el, from); fireEvent.pointerMove(el, { clientX: from.clientX + 60, clientY: from.clientY + 40 }) })
    expect(await settle()).toBe(1)
    fireEvent.pointerUp(el, from)
    await settle()
    expect(canvas.dots.filter(([x, y], i) => Math.hypot(x - before[i][0], y - before[i][1]) > 0.01)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(await settle()).toBe(1)
  })

  it('says what an unnamed dot is when he points at it', async () => {
    const el = await open()
    expect(canvas.words.map((w) => w.text)).not.toContain('Spring')
    const seen = new Set<string>()
    for (const [clientX, clientY] of [...canvas.dots]) {
      await act(async () => { fireEvent.pointerMove(el, { clientX, clientY }) })
      seen.add([...screen.getByRole('tooltip').children].map((x) => x.textContent).join(': '))
      await settle()
    }
    expect([...seen].sort()).toEqual(['Garden plan: Note in home', 'Ideas: Note', 'Other notes: Folder, 1 note', 'Paint colours: Note in home', 'Robin: Person, in 2 notes', 'Spring: Section of Garden plan', 'home: Folder, 2 notes'])
    await act(async () => { fireEvent.pointerMove(el, { clientX: 2, clientY: 2 }) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('a note’s dot opens it; a folder’s or a person’s shows its notes in the list', async () => {
    const el = await open()
    await click(el, at('Robin'))
    expect(screen.getAllByRole('button', { name: /Garden plan|Ideas|Paint colours/ }).map((b) => b.textContent)).toEqual(['Garden plan', 'Ideas'])
    expect(reader()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show every note' }))
    expect(row('Paint colours')).toBeTruthy()
    await settle()
    await click(el, at('Paint colours'))
    expect(await screen.findByText('Text of home/paint.md.')).toBeTruthy()
    expect(row('Paint colours').getAttribute('aria-current')).toBe('true')
  })

  it('a section’s dot opens its note at that section', async () => {
    const landed = vi.fn()
    Element.prototype.scrollIntoView = function (this: Element) { landed(this.textContent) }
    const el = await open()
    const [clientX, clientY] = canvas.dots[5]
    await click(el, { clientX, clientY })
    await waitFor(() => expect(landed).toHaveBeenCalledWith('Spring'))
  })

  it('stays its size, and sharp, when the window moves to another screen', async () => {
    const asked: { query: string; change: () => void }[] = []
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      addEventListener: (_: string, change: () => void) => { asked.push({ query, change }) },
      removeEventListener: (_: string, change: () => void) => { const i = asked.findIndex((a) => a.query === query && a.change === change); if (i >= 0) asked.splice(i, 1) },
    }))
    const density = (n: number) => vi.stubGlobal('devicePixelRatio', n)
    density(1)
    const el = await open()
    const before = [...canvas.dots]
    const fits = (n: number) => { expect([el.width, el.height, canvas.scale]).toEqual([840 * n, 900 * n, n]); expect(canvas.dots).toEqual(before) }
    fits(1)
    // The browser says so, each time.
    for (const [was, n] of [[1, 2], [2, 1.5]]) {
      density(n)
      const [ask] = asked.filter((a) => a.query === `(resolution: ${was}dppx)`)
      await act(async () => ask.change())
      await settle()
      fits(n)
    }
    // It has not said so yet, and something else asks for a drawing.
    density(1)
    act(() => row('Ideas').focus())
    await settle()
    fits(1)
    cleanup()
    expect(asked.filter((a) => /resolution/.test(a.query))).toHaveLength(0)
  })

  it('a person or a folder no note goes with says so in words of its own', async () => {
    bridge.graph = async () => ({ nodes: [...SMALL.nodes, { id: 'person:josé', type: 'person', label: 'José' }, { id: 'folder:empty', type: 'folder', label: 'empty' }], links: SMALL.links })
    const el = await open()
    await click(el, at('José'))
    expect(screen.getByText('No notes mention José.')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter notes' }), { target: { value: 'zebra' } })
    expect(screen.getByText('No note has “zebra” in its name.')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter notes' }), { target: { value: '' } })
    await settle()
    await click(el, at('empty'))
    expect(screen.getByText('No notes in empty.')).toBeTruthy()
  })

  it('is laid out later when the page has no room for it yet', async () => {
    Object.assign(page, { width: 0, height: 0 })
    await open()
    expect(canvas.draws).toBe(0)
    await act(async () => { Object.assign(page, { width: 840, height: 900 }); resized() })
    await settle()
    expect(canvas.words.map((w) => w.text)).toContain('Garden plan')
  })
})

describe('the list', () => {
  it('opens, reads and closes a note from the keyboard', async () => {
    await open()
    const filter = screen.getByRole('searchbox', { name: 'Filter notes' })
    filter.focus()
    fireEvent.keyDown(filter, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    const paint = row('Paint colours')
    expect(document.activeElement).toBe(paint)
    fireEvent.click(paint)
    await screen.findByText('Text of home/paint.md.')
    expect(reader()!.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(reader()).toBeNull()
    await settle()
    expect(document.activeElement).toBe(paint)
  })

  it('narrows as he types, says so when nothing is left, and Esc clears it before it closes a note', async () => {
    await open({ openPath: 'home/garden.md' })
    await screen.findByText('Tomatoes by the fence.')
    const filter = screen.getByRole('searchbox', { name: 'Filter notes' })
    fireEvent.change(filter, { target: { value: 'pai' } })
    expect(within(screen.getByRole('navigation', { name: 'Notes' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Paint colours'])
    fireEvent.change(filter, { target: { value: 'zebra' } })
    expect(screen.getByText('No note has “zebra” in its name.')).toBeTruthy()
    fireEvent.keyDown(filter, { key: 'Escape' })
    expect(row('Garden plan')).toBeTruthy()
    expect(reader()).toBeTruthy()
    fireEvent.keyDown(filter, { key: 'Escape' })
    expect(reader()).toBeNull()
  })

  it('shows the last note he opened, even when an earlier one answers after it', async () => {
    let answer: (n: any) => void = () => {}
    bridge.note = (path) => (path === 'home/garden.md' ? new Promise((done) => { answer = done }) : Promise.resolve({ path, markdown: `Text of ${path}.` }))
    await open()
    fireEvent.click(row('Garden plan'))
    expect(screen.getByText('Opening…')).toBeTruthy()
    fireEvent.click(row('Ideas'))
    await screen.findByText('Text of ideas.md.')
    await act(async () => answer({ path: 'home/garden.md', markdown: GARDEN }))
    expect(screen.queryByText('Tomatoes by the fence.')).toBeNull()
  })
})

describe('when it cannot', () => {
  it('says the notes did not load, and tries again', async () => {
    bridge.graph = async () => { throw new Error('The notes folder can’t be read.') }
    render(<BrainView onAuthError={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe('Loading your notes…')
    expect((await screen.findByRole('alert')).textContent).toContain('The notes folder can’t be read.')
    bridge.graph = async () => SMALL
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('navigation', { name: 'Notes' })).toBeTruthy()
  })

  it('says how a first note gets there', async () => {
    bridge.graph = async () => ({ nodes: [], links: [] })
    render(<BrainView onAuthError={() => {}} />)
    expect(await screen.findByRole('heading', { name: 'No notes yet' })).toBeTruthy()
  })

  it('keeps the list when one note will not open', async () => {
    bridge.note = async () => { throw new Error('This note is no longer there.') }
    await open()
    fireEvent.click(row('Ideas'))
    expect((await screen.findByRole('alert')).textContent).toContain('This note is no longer there.')
    bridge.note = async (path) => ({ path, markdown: 'Back again.' })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Back again.')).toBeTruthy()
    expect(row('Garden plan')).toBeTruthy()
  })
})

describe('landing from Search', () => {
  // The note's first heading is its title, not repeated in the text under it.
  for (const [line, heading] of [['1', 'Garden plan'], ['5', 'Spring'], ['9', 'Summer'], ['3', 'Tomatoes by the fence.']]) {
    it(`line ${line} is “${heading}”`, async () => {
      const landed = vi.fn()
      Element.prototype.scrollIntoView = function (this: Element) { landed(this.textContent) }
      requestLanding('note', 'home/garden.md', { line })
      await open({ openPath: 'home/garden.md' })
      expect(screen.getAllByRole('heading', { name: 'Garden plan' })).toHaveLength(1)
      await waitFor(() => expect(landed).toHaveBeenCalledWith(heading))
    })
  }
})
