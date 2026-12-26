// The weekly proposed skill edit (docs/feed.md → Taste training). Pure.
//
// Totem never writes a skill on its own. The weekly run stages a proposal in the
// inbox (kind `skill`, high risk, accepted only from the dashboard: bridge.ts
// doResolveInboxItem), and only that accept calls `applyTasteSection`. The edit
// touches nothing but a block between Totem's markers at the end of the skill, so
// the owner's own text is never rewritten, and it is refused when the file
// changed after the proposal was made (`baseHash`), so he approves exactly the
// change he was shown.
import { createHash } from 'node:crypto'

import { SECTION_MAX } from './prompts.ts'

export const BLOCK_START = '<!-- totem-feed-taste:start (Totem writes this section only when you approve it in the Inbox) -->'
export const BLOCK_END = '<!-- totem-feed-taste:end -->'
const START_RE = /<!-- totem-feed-taste:start[^\n]*?-->/
const END_RE = /<!-- totem-feed-taste:end -->/

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

/** A skill edit that cannot be written; the dashboard shows `message` (409, never a 500). */
export class SkillEditError extends Error {
  code: string
  status = 409
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SkillEditError'
    this.code = code
  }
}

/** The taste section between the markers, or '' when the skill has none. */
export function currentSection(skillText: string): string {
  const start = START_RE.exec(skillText)
  if (!start) return ''
  const rest = skillText.slice(start.index + start[0].length)
  const end = END_RE.exec(rest)
  return end ? rest.slice(0, end.index).trim() : ''
}

/**
 * The skill with its taste section set to `section`: the block replaced where it
 * is, or added at the end. A file with a start marker and no end, or more than
 * one block, is refused rather than guessed at.
 */
export function applyTasteSection(skillText: string, section: string): string {
  const text = String(skillText)
  const body = String(section).trim()
  if (!body || body.length > SECTION_MAX || /<!--|-->/.test(body)) throw new SkillEditError('SKILL_SECTION_INVALID', 'the proposed section is empty, too long or carries a comment marker')
  const starts = text.match(new RegExp(START_RE.source, 'g')) || []
  const ends = text.match(new RegExp(END_RE.source, 'g')) || []
  if (starts.length > 1 || ends.length > 1 || starts.length !== ends.length) throw new SkillEditError('SKILL_MARKERS_BROKEN', 'the skill\'s Feed taste markers are broken; fix them by hand first')
  const block = `${BLOCK_START}\n${body}\n${BLOCK_END}`
  if (!starts.length) return `${text.replace(/\s*$/, '')}\n\n${block}\n`
  const start = START_RE.exec(text)
  const endAt = text.indexOf(ends[0], start.index)
  if (endAt < 0) throw new SkillEditError('SKILL_MARKERS_BROKEN', 'the skill\'s Feed taste markers are out of order; fix them by hand first')
  return `${text.slice(0, start.index)}${block}${text.slice(endAt + ends[0].length)}`
}

export interface SkillProposal {
  domain: 'design' | 'writing'
  /** The skill's slug, as the agent-skill catalog names it. */
  skill: string
  /** sha256 of the skill file when the proposal was made. */
  baseHash: string
  section: string
  previous: string
  why: string
}

/** A staged proposal read back from its card file: every field checked, nothing extra kept. */
export function normalizeSkillProposal(raw: any): SkillProposal {
  const domain = raw?.domain === 'design' || raw?.domain === 'writing' ? raw.domain : null
  const skill = typeof raw?.skill === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(raw.skill) ? raw.skill : null
  const baseHash = typeof raw?.baseHash === 'string' && /^[a-f0-9]{64}$/.test(raw.baseHash) ? raw.baseHash : null
  const section = typeof raw?.section === 'string' ? raw.section.trim() : ''
  if (!domain || !skill || !baseHash) throw new Error('the skill proposal is missing its domain, skill or base hash')
  if (!section || section.length > SECTION_MAX || /<!--|-->/.test(section)) throw new Error('the skill proposal\'s section is empty, too long or carries a comment marker')
  return {
    domain,
    skill,
    baseHash,
    section,
    previous: typeof raw?.previous === 'string' ? raw.previous.slice(0, SECTION_MAX + 200) : '',
    why: typeof raw?.why === 'string' ? raw.why.replace(/\s+/g, ' ').trim().slice(0, 300) : '',
  }
}

/**
 * Accepting a proposal: the new file text, or why it cannot be written. `read`
 * is the skill file as it is now; a file changed since the proposal is refused.
 */
export function acceptedSkillText(proposal: SkillProposal, current: string): string {
  if (sha256(current) !== proposal.baseHash) throw new SkillEditError('SKILL_CHANGED', `the /${proposal.skill} skill changed after this proposal was made; deny it, and next week's proposal starts from the new text`)
  return applyTasteSection(current, proposal.section)
}
