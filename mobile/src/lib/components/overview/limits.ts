// The Overview's one line about AI limits: who is out, and what still works.
// Null when nothing is limited. Pure, and byte for byte in the app
// (mobile/src/lib/components/overview/limits.ts; features/overview/apps.test.ts).
import { providerGroups, toneOf, whenLabel, type ProviderGroup } from '../../usagePools.ts'

export interface LimitsLine {
  /** "Codex is at its limit" */
  head: string
  /** "Claude and Grok Build have room"; empty when there is nothing to add. */
  detail: string
}

const DAY = 86_400_000

const list = (names: string[]) =>
  names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

// Local days, not 24-hour steps: the clocks changing must not move the day. A weekday
// alone would name the wrong week once the return is a week or more away.
function backWhen(ts: number, now: number) {
  const days = Math.round((new Date(ts).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY)
  return days > 6 ? `in ${days} days` : whenLabel(ts, now)
}

// The pool counts every login, hidden ones included, since a hidden login still serves:
// judge by it and never by the visible `accounts`. A login switched off serves nothing on purpose.
const live = (g: ProviderGroup) => g.pool.total - g.pool.disabled
const spent = (g: ProviderGroup) => g.pool.limited === live(g)
const signedOut = (g: ProviderGroup) => g.accounts.filter((a) => a.state === 'error' && a.authProblem).length === g.pool.errors

export function limitsLine(snapshot: any, now = Date.now()): LimitsLine | null {
  if (!snapshot?.ok) return null
  const shown = new Set<string>((snapshot.accounts || []).filter((a: any) => !a.hidden).map((a: any) => a.backend))
  // A provider whose logins are all hidden is only in `pools`; a stand-in login gives it a group.
  const unseen = (snapshot.pools || []).filter((p: any) => !shown.has(p.backend)).map((p: any) => ({ id: p.backend, backend: p.backend, label: '' }))
  const groups = providerGroups({ ...snapshot, accounts: [...(snapshot.accounts || []), ...unseen] }, { all: true }).filter((g) => live(g) > 0)

  // Logins the owner picks by hand are each worth naming; behind the proxy another
  // one answers in its place, so a spent one changes nothing while any can.
  const limited = groups.filter((g) => g.pool.limited > 0 && !(g.pool.proxied && g.pool.usable > 0))
  // A provider the owner hid never raises the line by itself.
  if (!limited.some((g) => shown.has(g.backend))) return null

  const subjects = [
    ...limited.filter(spent).map((g) => g.name),
    ...limited.filter((g) => !spent(g)).map((g) => `${g.pool.limited} of ${live(g)} ${g.name} logins`),
  ]
  const one = limited.length === 1 && (spent(limited[0]) || limited[0].pool.limited === 1)
  // Never "every provider": one that is hidden or has no meters may still work.
  const head = `${list(subjects)} ${one ? 'is at its limit' : 'are at their limits'}`

  // Beside "1 of 2 Codex logins", what is said next is about the other one.
  const rest = (g: ProviderGroup) => (limited.includes(g) ? `the other ${g.name} login${live(g) - g.pool.limited > 1 ? 's' : ''}` : g.name)

  const detail: string[] = []
  const serving = groups.filter((g) => g.pool.usable > 0)
  const read = serving.filter((g) => g.pool.headroomPct != null)
  // Only a plan its included usage does not cap can serve at 0% left.
  const roomy = (g: ProviderGroup) => toneOf(g) === '' || g.pool.headroomPct! < 1
  const room = read.filter(roomy).map((g) => g.name)
  if (room.length) detail.push(`${list(room)} ${room.length === 1 ? 'has' : 'have'} room`)
  for (const g of read.filter((x) => !roomy(x))) detail.push(`${g.name} has ${Math.round(g.pool.headroomPct!)}% left`)

  // When to come back matters once nothing works; until then the pills and Usage have it.
  if (!serving.length) {
    const known = limited.filter((g) => g.pool.nextBackAt != null).sort((a, b) => a.pool.nextBackAt! - b.pool.nextBackAt!)
    const next = known[0]
    // A time already passed means the readings are old: no guess at who is next.
    if (next && next.pool.nextBackAt! > now) {
      const when = backWhen(next.pool.nextBackAt!, now)
      const first = known.length === limited.length && known[1]?.pool.nextBackAt !== next.pool.nextBackAt
      detail.push(limited.length > 1 ? `${next.name} is back ${first ? 'first, ' : ''}${when}` : `${one ? '' : 'first '}back ${when}`)
    }
  }
  // Nothing is known to work, so say which might: not read yet, or could not be read.
  if (!read.length) {
    const dead = groups.filter((g) => !g.pool.usable && g.pool.errors > 0)
    const unread = dead.filter((g) => !signedOut(g)), out = dead.filter(signedOut)
    if (serving.length) detail.push(`no reading yet for ${list(serving.map(rest))}`)
    if (unread.length) detail.push(`${list(unread.map(rest))} could not be read`)
    if (out.length) detail.push(`${list(out.map(rest))} ${out.length > 1 || rest(out[0]).endsWith('logins') ? 'need' : 'needs'} signing in again`)
  }
  return { head, detail: detail.join(' · ') }
}
