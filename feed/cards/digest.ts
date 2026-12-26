// The newsletter digest: one card that sums up the day's newsletters and opens
// into the list of them (feed/sources/newsletters.ts). Built from the senders and
// subjects alone, so it needs no model.
import { clip, registerCardType, safeUrl } from './registry.ts'

const MAX_LINES = 12

/**
 * What is in them, not only who sent them: the first two subjects with their
 * senders, then a count. "3 newsletters: The state of AI coding tools (The Pragmatic
 * Engineer); Bond math (Money Stuff); and 1 more." Built from the mail alone, so the
 * card reads the same with the Curator off.
 */
export function digestSummary(lines: { from?: string | null; subject?: string | null }[]) {
  const count = lines.length
  const shown = lines.slice(0, 2).map((l) => {
    const subject = clip(String(l.subject || '').replace(/\s+/g, ' ').trim(), 70)
    const from = clip(String(l.from || '').trim(), 40)
    return subject ? (from ? `${subject} (${from})` : subject) : from
  }).filter(Boolean)
  const rest = count - shown.length
  const what = shown.length ? `${shown.join('; ')}${rest ? `; and ${rest} more` : ''}` : ''
  return `${count} newsletter${count === 1 ? '' : 's'}${what ? `: ${what}` : ''}.`
}

export default registerCardType({
  type: 'digest',
  label: 'Newsletters',
  itemKinds: [],
  data: () => ({}),
  compose: (items) => {
    const lines = items.slice(0, MAX_LINES).map((item) => ({
      itemId: item.id,
      from: clip(item.author || 'Newsletter', 60),
      subject: clip(item.title, 200),
      snippet: item.summary ? clip(item.summary, 200) : null,
      url: safeUrl(item.url),
      messageId: typeof item.data.messageId === 'string' ? item.data.messageId.slice(0, 120) : null,
      // Passed the newsletter check when read: only such a line is ever archived.
      archivable: item.data.archivable === true,
    }))
    if (!lines.length) return null
    // `archives`: whether showing this card takes the mail out of the inbox, so the card can say so.
    return { label: items[0]?.data.roundupLabel || 'Your newsletters', summary: digestSummary(lines), lines, archives: lines.some((l) => l.archivable) }
  },
})
