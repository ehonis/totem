// Settings → Notifications › Devices: names, order and what a row says, for the web and
// the app (the app keeps a byte copy, mobile/src/lib/components/settings/pushDevices.ts).

export interface PushDevice {
  id: string
  label: string
  state: 'active' | 'expired'
  transport?: 'webpush' | 'apns'
  createdAt: number
  lastDeliveredAt: number | null
  lastError: string | null
  // From a bridge that works names out (notify/device-name.ts).
  name?: string
  via?: string
  dropped?: boolean
  fingerprint?: string
}

export interface DeviceRow { id: string; device: PushDevice; title: string; line: string; mine: boolean }

export interface TestResult {
  ok: boolean
  reason: string | null
  delivered: number
  results: { id?: string; label: string; ok: boolean; status: number; gone: boolean; error: string | null }[]
}

export function when(ts: number | null, now = Date.now()): string {
  if (!ts) return 'never'
  const diff = now - ts
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`
  return day(ts, now)
}

function day(ts: number, now: number): string {
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear()
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}
const clock = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** The push service said it is gone. An older bridge only says "expired". */
export const isDropped = (d: PushDevice) => d.state === 'expired' && d.dropped !== false

/**
 * A title for each device that no other row has: its name, then what gets the
 * notifications, then the day it was added, then the time, whichever first sets it apart.
 */
function titles(devices: PushDevice[], now: number): Map<string, string> {
  const steps: ((d: PushDevice) => string)[] = [
    (d) => d.name || d.label,
    (d) => [d.name || d.label, d.via].filter(Boolean).join(', '),
    (d) => `${[d.name || d.label, d.via].filter(Boolean).join(', ')}, added ${day(d.createdAt, now)}`,
    (d) => `${[d.name || d.label, d.via].filter(Boolean).join(', ')}, added ${day(d.createdAt, now)} ${clock(d.createdAt)}`,
  ]
  const out = new Map<string, string>()
  const settle = (group: PushDevice[], step: number) => {
    const named = new Map<string, PushDevice[]>()
    for (const d of group) named.set(steps[step](d), [...(named.get(steps[step](d)) || []), d])
    for (const [title, same] of named) {
      if (same.length === 1) out.set(same[0].id, title)
      else if (step + 1 < steps.length) settle(same, step + 1)
      else same.forEach((d, i) => out.set(d.id, `${title} (${i + 1})`))
    }
  }
  settle(devices, 0)
  return out
}

/** The live devices and the dropped ones, named; `mine` finds the one being looked at from. */
export function deviceRows(devices: PushDevice[], mine: (d: PushDevice) => boolean = () => false, now = Date.now()): { live: DeviceRow[]; dropped: DeviceRow[] } {
  // A live device is told apart from the other live ones only: a dropped twin of it folds away,
  // and is the one that says when it was added.
  const named = new Map([...titles(devices, now), ...titles(devices.filter((d) => !isDropped(d)), now)])
  const row = (device: PushDevice): DeviceRow => {
    const title = named.get(device.id) || device.label
    const dropped = isDropped(device)
    const parts = [
      device.via && !title.includes(device.via) ? device.via : '',
      title.includes(', added ') ? '' : `added ${day(device.createdAt, now)}`,
      device.lastDeliveredAt ? `last notification ${when(device.lastDeliveredAt, now)}` : 'no notification yet',
    ]
    const line = parts.filter(Boolean).join(' · ')
    return {
      id: device.id,
      device,
      title,
      mine: mine(device),
      line: device.state === 'expired' && !dropped
        ? `Refused by the push service${device.lastError ? ` (${device.lastError})` : ''}. Open Totem on it to register it again.`
        : line.charAt(0).toUpperCase() + line.slice(1),
    }
  }
  const rows = [...devices].sort((a, b) => b.createdAt - a.createdAt).map(row)
  return {
    live: rows.filter((r) => !isDropped(r.device)).sort((a, b) => Number(b.mine) - Number(a.mine)),
    dropped: rows.filter((r) => isDropped(r.device)),
  }
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Only a bridge that says which are dropped can clear them. */
export const removable = (rows: DeviceRow[]) => rows.filter((r) => r.device.dropped === true).map((r) => r.id)

export function removeQuestion(count: number): { title: string; message: string; button: string } {
  return {
    title: `Remove ${plural(count, 'dropped device')}?`,
    message: 'Only devices the push service says are gone. Open Totem on one and turn push on to add it back.',
    button: `Remove ${count}`,
  }
}

/** How a test went, and the devices it did not reach, by the names the list shows. */
export function testWords(test: TestResult, rows: DeviceRow[], check: string): string {
  const failed = test.results.filter((r) => !r.ok)
    .map((r) => ` ${rows.find((d) => d.id === r.id)?.title || r.label}: ${r.gone ? 'no longer registered' : r.error || `HTTP ${r.status}`}.`).join('')
  if (test.ok) return `Sent to ${plural(test.delivered, 'device')}. If nothing shows, check ${check}.${failed}`
  if (test.reason === 'no-devices') return 'No registered devices to send to yet.'
  if (test.reason === 'not-configured') return 'The server has no push keys.'
  if (test.reason === 'all-devices-gone') return 'The push service says every registered device is gone. They are under Dropped devices now.'
  return `The push service refused it.${failed}`
}
