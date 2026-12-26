// Whether a run's reply opens by saying the run itself failed. The bridge calls a run
// "ok" when the agent finished, even when its report opens with "FAILED RUN: I couldn't
// open the page". The job store asks this once, on the whole reply, and keeps the answer
// on the run as `problem` (jobs/store.ts); the web and the app only read that. Never ask
// it about a stored `preview`: that has lost its line breaks, so a heading and the
// sentence under it can no longer be told apart.
//
// Narrow on purpose: a failure it misses looks like an ordinary run, but a good run shown
// in red is a false alarm.

const COULD_NOT = `(?:could ?n[o']t|could not|was(?: not|n't) able to|(?:was |am )?unable to|failed to|was(?: not|n't) allowed to)`
const I_COULD_NOT = `(?:i (?:still |again )?(?:${COULD_NOT}|can ?not|can't)|i'm (?:still )?unable to)`
// What a run does to do its job. "Find" and "see" are left out, and so is getting anything
// new: finding nothing is a quiet run. The verbs in the second line need an object of the
// run's own ("finish the check", not "finish in the top three").
const WORK = `(?:(?:read|reach|open|load|fetch|access|get|retrieve|write|save|update|send|post|connect|sign in|log in|check(?! in\\b))(?! (?:any(?! of\\b)|anything|new|more)\\b)`
  + `|(?:finish|complete|run|start) (?:the|this|today's|my|its?)\\b)(?=\\s*(?:$|[.,;!])|\\s+[^\\s–—-])`
// A label in front that names the run's own report ("Trail report: "), never a person,
// a team or a company: "Acme: could not send the invoice" is news about Acme.
const LABEL = `(?:[^:]{0,30}\\b(?:report|run|check|brief|briefing|digest|scan): )?`
const END = `(?=$|\\s*[:.,;!(–—-]| because\\b| again\\b| today\\b| after\\b)`
const PATTERNS = [
  // "FAILED RUN: …", "Run failed.", "This run failed because …", "The check did not finish".
  `^(?:failed (?:run|check)|(?:(?:the|this|today's|my) )?(?:run|check) (?:failed|did(?: not|n't) (?:finish|complete)|could(?: not|n't) (?:finish|complete)))${END}`,
  // "Status: failed", "Error: the page returned 401", but not "Error: none".
  `^(?:run )?status: (?:failed|error)${END}`,
  `^error: (?!(?:none|no|nil|zero|0|n/a)\\b)\\S`,
  // "Blocked: the page needs a sign-in", but not "Blocked: 14 senders".
  `^(?:(?:i'm |i am |i was )blocked\\s*[:.–—-]|blocked\\s*[:–—-]\\s*(?:the|it|i|my|no|needs?|waiting)\\b)`,
  `^${LABEL}${COULD_NOT} ${WORK}`,
  `^${LABEL}(?:unfortunately,? )?${I_COULD_NOT} ${WORK}`,
  // "The site was down, so I couldn't read it."
  `, so ${I_COULD_NOT} ${WORK}`,
].map((p) => new RegExp(p))
/** A sentence about another time, or about what would happen, says nothing about this run. */
const ELSEWHEN = /\b(?:if|when|unless|whenever|yesterday|last (?:time|run|week)|earlier|previously)\b[^.]*\b(?:could|can|was|am|failed)/
/** "I couldn't load one image, but the report is complete": it did its job. */
const REST_IS_FINE = /\b(?:but|though|although|the rest|everything else)\b/

const HEADING = /^(?:#{1,6}\s|[-=*_]{3,}$)/
const LIST_OR_TABLE = /^(?:[-*+•]\s|\d{1,3}[.)]\s|\|)/

function plain(line: string): string {
  return line.replace(/[*_`~]/g, '').replace(/[’‘]/g, "'").replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase()
    .replace(/^(?:i'm |i am )?sorry(?:, but|,| but)? /, '')
}
const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/.exec(text)?.[0] || text

/** What a report opens with: its heading, and the first sentence under it. */
function openings(text: string): string[] {
  const lines = text.slice(0, 600).split('\n').map((l) => l.trim()).filter(Boolean)
  const body = lines.filter((l) => !HEADING.test(l))
  const heading = lines[0] && lines[0] !== body[0] ? [plain(lines[0])] : []
  // One line of a list or a table is one item of the report, not what the run says of itself.
  const items = body.filter((l) => LIST_OR_TABLE.test(l)).length
  if (!body[0] || (LIST_OR_TABLE.test(body[0]) && items > 1)) return heading
  return [...heading, plain(body[0])]
}

/** Whether a whole reply, line breaks and all, opens by saying the run itself failed. */
export function saysItFailed(reply: unknown): boolean {
  if (typeof reply !== 'string' || !reply) return false
  return openings(reply).map(firstSentence)
    .some((said) => !ELSEWHEN.test(said) && !REST_IS_FINE.test(said) && PATTERNS.some((p) => p.test(said)))
}
