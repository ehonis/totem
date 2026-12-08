// What both time wheels share. In its own file because on iOS Metro resolves
// `./TimeWheel` to TimeWheel.ios.tsx itself.
const pad = (n: number) => String(n).padStart(2, '0')

export interface TimeWheelProps {
  /** "HH:MM", 24-hour. */
  value: string
  onChange: (time: string) => void
}

/** "06:30" as a Date the wheel can show (the day does not matter). */
export function dateOfTime(time: string): Date {
  const [h, m] = time.split(':').map(Number)
  return new Date(2000, 0, 1, Number.isFinite(h) ? h : 7, Number.isFinite(m) ? m : 0)
}

/** The wheel's Date back as "HH:MM". */
export const timeOfDate = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

/** A day key as a local Date (for the date picker), and back. */
export function dateOfKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d, 12)
}
export const keyOfDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
