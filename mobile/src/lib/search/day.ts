// A result's date ("2026-03-04") as the owner would say it: "Mar 4", with the year only when
// it is not this one. Mirrored byte for byte in mobile/src/lib/search/day.ts.
export function dayWords(key: string, now = new Date()): string {
  const [year, month, day] = key.split('-').map(Number)
  if (!year || !month || !day) return key
  return new Date(year, month - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year === now.getFullYear() ? {} : { year: 'numeric' }) })
}
