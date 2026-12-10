// The owner's writing skill: one of the owner's agent skills (skills/agent-skills.ts),
// picked in Settings → Chat › Writing skill, that every agent follows when it writes
// something the owner will send under their own name. None until the owner picks one.

/** A skill slug (lower-case letters, digits and dashes, as the catalog's slugs are), or ''. */
export function normalizeWritingSkill(value) {
  const s = typeof value === 'string' ? value.trim().toLowerCase().replace(/^\//, '') : ''
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(s) ? s : ''
}

const SCOPE = 'Anything you write for the owner to send or post under their own name follows it: an email or a reply to one, a text or iMessage, a Teams or Slack message, a LinkedIn note or comment, the body of an email, message or LinkedIn card you stage in the inbox, and any draft the owner asks for. It does not cover your replies to the owner, code, notes, memory or documents written for the owner to read.'

// Pasted text goes to a run that cannot open files there, so the catalog's
// "read the rest from <path>" pointer on a long skill is cut to a plain mark.
const skillTag = (skill) => `<skill name="${skill.slug}">\n${String(skill.body).replace(/\[…cut here; read the rest from [^\]\n]*\]\s*$/, '[…the rest of the skill is cut here]')}\n</skill>`

/**
 * The prompt block for a chat turn, totem run or skill run. `skill` is a catalog
 * entry (`{ slug, path, body }`). The rule names the file to read, `via` a tool
 * other than the run's own file tools; `inline` pastes the text instead, for a
 * run that cannot open the file; `given` says the text was pasted earlier in the
 * session, for a resumed turn. Empty without a skill.
 */
export function writingRule(skill, { inline = false, given = false, via = '' } = {}) {
  if (!skill?.slug) return ''
  const head = `WRITING AS THE OWNER. The owner's writing skill is /${skill.slug}. ${SCOPE} The owner's own words in the request win where they differ.`
  if (given) return `${head} Its text was given earlier in this chat; follow it.`
  if (inline && skill.body) return `${head} Follow the skill below.\n\n${skillTag(skill)}`
  return `${head} Before you write the first draft, read ${skill.path}${via ? ` with ${via}` : ''} (once per chat is enough) and write the way it says.`
}

/**
 * For "Draft with Totem" in Messages, which runs with no tools: the skill's text,
 * applied as far as it fits a text message.
 */
export function writingDraftBlock(skill) {
  if (!skill?.slug || !skill.body) return ''
  return `Write it the way the owner's writing skill below says, as far as it applies to a text message; where it is about email or work chat, the way the owner writes in this thread wins.\n\n${skillTag(skill)}`
}
