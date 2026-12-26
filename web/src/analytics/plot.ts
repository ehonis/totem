// Where a chart's labels and gaps go. Pure, and the iPhone app's copy is this file byte for byte.

export const HOURS = Array.from({ length: 24 }, (_, i) => `${i % 12 || 12} ${i < 12 ? 'AM' : 'PM'}`)
export const hourSpan = (hour: number) => `${HOURS[hour]} to ${HOURS[(hour + 1) % 24]}`

/** Which labels fit under the columns, counted back from the last. */
export function fitting(count: number, step: number, room: number): number[] {
  const every = [1, 2, 3, 5, 7, 14, 21, 28, 42, 56, 84, 112].find((n) => n * step >= room) ?? count
  const out: number[] = []
  for (let i = count - 1; i >= 0; i -= every) out.unshift(i)
  return out
}

/** Where each label goes: under its column, held inside the chart, and left out where that puts it against the next. */
export function labelled(labels: { i: number; at: number; half: number }[], from: number, to: number) {
  const out: { i: number; x: number; anchor: 'start' | 'middle' | 'end' }[] = []
  let limit = Infinity
  for (const { i, at, half } of [...labels].reverse()) {
    const anchor = at + half > to ? 'end' : at - half < from ? 'start' : 'middle'
    const x = anchor === 'end' ? to : anchor === 'start' ? from : at
    const right = anchor === 'end' ? x : anchor === 'start' ? x + half * 2 : x + half
    if (right > limit - 10) continue
    limit = anchor === 'end' ? x - half * 2 : anchor === 'start' ? x : x - half
    out.unshift({ i, x, anchor })
  }
  return out
}

/** The runs of columns with nothing recorded, each as its first and last. */
export function stretches(unrecorded: boolean[]) {
  const out: [number, number][] = []
  unrecorded.forEach((no, i) => {
    if (!no) return
    const open = out[out.length - 1]
    if (open && open[1] === i - 1) open[1] = i
    else out.push([i, i])
  })
  return out
}
