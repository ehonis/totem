// What a skill's row says, in Settings → Skills on the web and in the app (the app keeps
// a byte copy, mobile/src/lib/components/settings/skillRows.ts).

export interface SkillJob { id: string; name: string; scheduleLabel: string; enabled?: boolean }

export interface SkillRowData {
  kind?: 'seeded' | 'user'
  enabled?: boolean
  /** true, false, or null when Totem cannot tell. An older bridge does not send it. */
  edited?: boolean | null
  usedBy?: SkillJob[]
}

/** "Edited" only when it is known: a guess would call every old copy edited. */
export const isEdited = (skill: SkillRowData) => skill.edited === true

/** When it runs on its own: the schedule, or how many. A job that is off runs nothing. */
export function scheduleWords(skill: SkillRowData): string {
  const on = (skill.usedBy || []).filter((job) => job.enabled !== false && job.scheduleLabel)
  if (on.length > 1) return `${on.length} schedules`
  return on[0]?.scheduleLabel || ''
}

/** What putting the shipped version back costs him. */
export function resetWords(skill: SkillRowData): string {
  return skill.edited === false
    ? 'Take the version Totem ships now. You have not changed this one.'
    : 'Your changes are discarded and the version Totem ships now comes back.'
}
