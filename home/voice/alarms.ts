import { addDays, todayKey } from '../../dates/day-keys.ts'

export function alarmQuestion(text: string) {
  const q = text.toLowerCase().replace(/[.,!?]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:hey )?(?:totem )?(?:(?:can|could|would) you (?:tell me )?)?(?:please )?/, '')
    .replace(/ please$/, '').replace(/\bcurrently /, '').replace(/ (?:right now|currently|now)$/, '')
  if (/^(?:when(?:'s| is)|what time is|what(?:'s| is)) (?:my |the )?next alarm(?: set for)?$/.test(q)) return 'next'
  if (/^are (?:any |my )?alarms (?:active|on|set|enabled)$/.test(q)
    || /^have i set (?:an |any )?alarms?$/.test(q)
    || /^(?:what|which|how many) (?:active |enabled )?alarms? (?:do i have|have i got|are there|are set|are active|are on)(?: set| on| active| enabled)?$/.test(q)
    || /^(?:do i have|are there) (?:any |an )?(?:active |enabled )?alarms?(?: set| on| active| enabled)?$/.test(q)
    || /^(?:(?:list|show|read|tell me) )?(?:my |all my )?(?:active |enabled )?alarms$/.test(q)
    || /^what (?:time )?are my (?:active |enabled )?alarms(?: set for)?$/.test(q)) return 'all'
  return null
}

export function alarmStatus(snapshot, connected, now) {
  const zone = snapshot.timeZone?.ha || snapshot.timeZone?.totem || 'UTC'
  const today = todayKey(now, zone)
  const active = []
  const upcoming = []
  let later = 0
  for (const alarm of snapshot.alarms) {
    const state = alarm.backupRinging ? 'ringing' : alarm.ring?.state
    if (state === 'snoozed' || state === 'ringing') active.push(state)
    if (alarm.enabled && alarm.nextAt) upcoming.push(alarm.nextAt)
    else if (alarm.enabled && (alarm.days?.length || alarm.date > today)) later++
  }
  for (const orphan of snapshot.orphans || []) active.push(orphan.state)
  const times = upcoming.sort().map((at) => {
    const date = new Date(at)
    const day = todayKey(date, zone)
    const when = day === today ? 'today' : day === addDays(today, 1) ? 'tomorrow'
      : date.toLocaleDateString('en-US', { timeZone: zone, month: 'long', day: 'numeric' })
    return date.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }) + ' ' + when
  })
  const verified = connected && snapshot.sync?.ok === true && !snapshot.sync.conflicts?.length
  return { active, times, verified, later }
}

export function speakAlarms(result, nextOnly) {
  if (!result?.times) return "I couldn't check your alarms."
  const { times, active, verified, later } = result
  const lines = []
  for (const state of ['ringing', 'snoozed']) {
    const count = active.filter((s) => s === state).length
    if (count) lines.push(count === 1 ? `One alarm is ${state}.` : `${count} alarms are ${state}.`)
  }
  if (times.length === 1 || (times.length && nextOnly)) lines.push(`Your next scheduled alarm is at ${times[0]}.`)
  else if (times.length) {
    const more = times.length > 6 ? ` and ${times.length - 6} more` : ''
    lines.push(`You have ${times.length} alarms set for ${new Intl.ListFormat('en').format(times.slice(0, 6))}${more}.`)
  } else if (!later) lines.push(active.length ? 'No other alarms are scheduled.' : 'You have no alarms set.')
  if (later && !(nextOnly && times.length)) lines.push(`${later} enabled alarm${later === 1 ? ' has' : 's have'} no ring in the next eight days.`)
  if (!verified) lines.push("I couldn't confirm the schedule with Home Assistant.")
  return lines.join(' ')
}
