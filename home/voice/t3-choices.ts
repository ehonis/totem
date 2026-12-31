// home/voice/t3-choices.ts — which repo and which model a voice T3 Code thread is for, read
// from his own words (home/voice/t3-threads.ts asks for whichever he left out).
//
// A repo is one of the projects T3 Code listed and a model one of the models it offers, matched
// on whole words by code (an answer that names no repo is t3-threads.ts's to hand to Opus).
// Nothing here asks, launches or writes.

const words = (s) => String(s ?? '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}.\s]/gu, ' ').replace(/\.(?!\d)/g, ' ').split(/\s+/).filter(Boolean)
const compact = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// ---- the repo -----------------------------------------------------------------

// Too ordinary to count as a name: a project called one of these is never matched.
const GENERIC = new Set(['project', 'projects', 'noproject', 'home', 'repo', 'repos', 'app', 'code'])
const ARTICLES = new Set(['the', 'a', 'an', 'this', 'that', 'each', 'every', 'some'])
const REPO_WORDS = new Set(['repo', 'repository', 'project', 'app', 'codebase', 'folder'])
const IN_WORDS = new Set(['in', 'into', 'on', 'to', 'for'])
const CODE_WORDS = new Set(['repo', 'repository', 'project', 'codebase'])
const PAGE_WORDS = new Set(['page', 'pages', 'screen', 'tab', 'button', 'view', 'icon'])
const MAX_NAME_WORDS = 4

/** What a project may be called: its title, its folder and its repository, without a `-private` ending. */
function namesOf(p) {
  const names = [p.title, String(p.workspaceRoot || '').split('/').pop(), String(p.repo || '').split('/').pop()]
  return [...new Set(names.flatMap((n) => [compact(n), compact(String(n || '').replace(/-private$/i, ''))]).filter((n) => n.length > 2 && !GENERIC.has(n)))]
}

/**
 * The projects his words name, longest name first ("totem home" is totem-home, not Totem;
 * "trail map" is trailmap). In a request (`answer` false) a name after an article is a
 * thing, not a repo ("the ticker on the home page"), unless "repo", "app" or "thread" follows it, and
 * the Totem he is talking to ("hey Totem, start…") does not count.
 */
export function projectsNamed(text, projects, { answer = false, asRepo = false } = {}) {
  const byName = new Map()
  for (const p of projects) for (const n of namesOf(p)) byName.set(n, [...(byName.get(n) || []), p])
  // A title belongs to its own project, even when another one's folder has that name.
  for (const p of projects) { const n = compact(p.title); if (byName.has(n)) byName.set(n, projects.filter((o) => compact(o.title) === n)) }
  const said = words(text).filter((w, i, all) => !(w === 'totem' && !answer && all.slice(0, i).every((b) => ['hey', 'ok', 'okay', 'please'].includes(b)) && all.length > i + 1))
  const found = new Map()
  for (let i = 0; i < said.length; i += 1) {
    for (let n = Math.min(MAX_NAME_WORDS, said.length - i); n > 0; n -= 1) {
      const hit = byName.get(said.slice(i, i + n).map(compact).join(''))
      if (!hit) continue
      const next = said[i + n]
      // "Fix that in the Bushido repo"; "so you can read the Bushido repo" is no change to it.
      if (asRepo && !(CODE_WORDS.has(next) && IN_WORDS.has(said[ARTICLES.has(said[i - 1]) ? i - 2 : i - 1]))) continue
      if (!answer && ARTICLES.has(said[i - 1]) && !REPO_WORDS.has(next) && next !== 'thread') continue
      // "Totem home page" is a page of Totem.
      if (!answer && n > 1 && PAGE_WORDS.has(next)) continue
      // "Not Totem".
      if (said[i - 1] === 'not') { i += n - 1; break }
      for (const p of hit) found.set(p.id, p)
      i += n - 1
      break
    }
  }
  return [...found.values()]
}

// ---- the model ----------------------------------------------------------------

const BRANDS = new Set(['claude', 'gpt', 'gemini'])
const NATIVE = [['claude-', 'claudeAgent'], ['gpt-', 'codex'], ['gemini-', 'antigravity']]
const EFFORT_IDS = ['effort', 'reasoningEffort', 'reasoning_effort', 'thought_level']
const DEFAULT_EFFORT = 'high'
const MAX_OFFERED = 6

const called = (family) => (family === 'gpt' ? 'GPT' : `${family[0].toUpperCase()}${family.slice(1)}`)

/** A model id as he would say it: `{ family: 'opus', version: '5.6' }`, or null for one with no name of its own. */
function spokenId(id) {
  const parts = String(id || '').toLowerCase().split('-').filter((w) => w && !BRANDS.has(w))
  // A date at the end (claude-haiku-4-5-20251001) is no part of what it is called.
  const version = parts.filter((w) => /^\d{1,3}(?:\.\d+)?$/.test(w)).join('.')
  const names = parts.filter((w) => !/^\d/.test(w))
  // "gpt-5.4" has no name but its brand.
  const brand = String(id || '').toLowerCase().split('-')[0]
  if (!names.length && version && BRANDS.has(brand)) return { family: brand, version }
  if (names.length !== 1 || !/^[a-z]{3,}$/.test(names[0]) || ['default', 'auto'].includes(names[0])) return null
  return { family: names[0], version }
}

/**
 * The models T3 Code can start a thread on (orchestrator_capabilities), best first: on
 * their own maker's app, on that app's main login (not a second one, `claude_work`), his
 * favourites, then the newest. Each is
 * `{ instanceId, model, family, version, name, effort: { id, values } | null, favorite }`.
 */
export function modelsOf(body) {
  const all = []
  for (const p of Array.isArray(body?.providers) ? body.providers : []) {
    if (!p || typeof p.providerInstanceId !== 'string' || !p.canRunChildTask) continue
    for (const m of Array.isArray(p.models) ? p.models : []) {
      const said = typeof m?.id === 'string' ? spokenId(m.id) : null
      if (!said) continue
      const effort = (Array.isArray(m.options) ? m.options : []).find((o) => EFFORT_IDS.includes(o?.id) && Array.isArray(o.values))
      const maker = NATIVE.find(([prefix]) => m.id.startsWith(prefix))?.[1]
      all.push({
        instanceId: p.providerInstanceId, model: m.id, ...said, name: `${called(said.family)}${said.version ? ` ${said.version}` : ''}`,
        effort: effort ? { id: effort.id, values: effort.values.map(String) } : null,
        favorite: m.favorite === true, native: !maker || p.driverKind === maker, main: p.providerInstanceId === p.driverKind,
      })
    }
  }
  const newest = (a, b) => b.version.localeCompare(a.version, 'en', { numeric: true })
  return all.sort((a, b) => Number(b.native) - Number(a.native) || Number(b.main) - Number(a.main) || Number(b.favorite) - Number(a.favorite) || newest(a, b))
}

/** The names the speaker offers: his favourites' families, or the first few listed when that is no choice. */
export function modelsOffered(models) {
  const families = (list) => [...new Set<string>(list.map((m) => String(m.family)))]
  const names = [models.filter((m) => m.favorite), models.filter((m) => m.native)].map(families).find((f) => f.length > 1) || families(models)
  return names.slice(0, MAX_OFFERED).map(called)
}

/** What a thread runs on when he leaves it to Totem: Claude Code's Opus (his favourite one, else the newest), else the best listed; null for no list. */
export const defaultModel = (models) => models.find((m) => m.family === 'opus' && m.native) || models[0] || null

const EFFORTS = [['xhigh', String.raw`(?:extra|x)[\s-]?high`], ['max', 'max(?:imum)?'], ['high', 'high'], ['medium', 'medium'], ['low', 'low']]
const EFFORT = `(?:${EFFORTS.map(([, re]) => re).join('|')})`
const effortOf = (said) => EFFORTS.find(([, re]) => new RegExp(`^${re}$`, 'i').test(String(said || '').trim()))?.[0] || ''
// Also everyday words or other products ("the connection problem with Neon"): in a request they
// need a brand, a version, or "thread" or "model" beside them.
const ALSO_THINGS = new Set(['neon', 'composer', 'pro', 'flash', 'mini', 'nano', 'fast'])
// "Five point five" is 5.5.
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
const withDigits = (said) => said.replace(new RegExp(` (${DIGITS.join('|')})(?= )`, 'g'), (_, w) => ` ${DIGITS.indexOf(w)}`).replace(/ (\d) point (?=\d )/g, ' $1.')
// How speech recognition writes some of the names. Read in an answer only.
const HEARD_AS = { sol: ['soul', 'saul', 'sole'], astra: ['astro', 'aster'], opus: ['opis', 'octopus'], sonnet: ['sonata', 'sonnets', 'sonic'], fable: ['fables', 'faible'], grok: ['grock', 'groc', 'grog'], haiku: ['haikus'] }

// What comes before a model he does not want: "not Opus", "don't use Opus", "anything but Opus".
const RULED_OUT = /\b(?:not|don t|dont|never|no|without|except|other than|besides|instead of|(?:anything|any model|whatever) but)(?:\s+(?:use|with|on|it|the|claude|gpt|gemini|\d+(?:\.\d+)?))*\s*$/

// "GPT 6.2 Sol" names Sol: a maker's name in front of a model's is no model of its own.
const withoutBrands = (said, names) => said.replace(new RegExp(` (?:${[...BRANDS].join('|')})(?=(?: \\d+(?:[. ]\\d+)?)? (?:${names.filter((n) => !BRANDS.has(n)).join('|') || '(?!)'}) )`, 'g'), '')

// In a request "no" and "without" are as likely the work itself ("make it run without Opus").
const NOT_CHOSEN = /\b(?:no|without|never)(?:\s+(?:use|with|on|it|the|claude|gpt|gemini|\d+(?:\.\d+)?))*\s*$/

/** `models` without the families his request and his answers rule out, which can be all of them. */
export function withoutRuledOut(models, requests, answers = []) {
  const out = new Set()
  const ruledOut = (before, asked) => RULED_OUT.test(before) && (asked || !NOT_CHOSEN.test(before))
  for (const [i, heard] of [...requests, ...answers].map((t) => withDigits(` ${words(t).join(' ')} `)).entries()) {
    const unbranded = withoutBrands(heard, models.map((m) => m.family))
    for (const { family } of models) {
      const said = BRANDS.has(family) ? unbranded : heard
      for (const hit of said.matchAll(new RegExp(` ${family}(?= )`, 'g'))) if (ruledOut(said.slice(0, hit.index), i >= requests.length)) out.add(family)
    }
  }
  return models.filter((m) => !out.has(m.family))
}

/**
 * The model his words choose: `{ model, effort }` (effort '' when he named none), or null when
 * they name none, or two. In a request the name has to be a choice ("with Opus", "an Opus
 * thread", "get Astra to fix…"), since several are ordinary words ("a neon border").
 */
export function modelNamed(text, models, { answer = false } = {}) {
  const families = [...new Set<string>(models.map((m) => String(m.family)))]
  const heardAs = (family) => [family, ...(answer ? HEARD_AS[family] || [] : [])]
  // "Option 1, Opus", "PR 12": a number that is no version.
  const whole = withDigits(` ${words(text).join(' ')} `).replace(/ (?:option|number|pr|issue|choice) \d+(?= )/g, '')
  const unbranded = withoutBrands(whole, families.flatMap(heardAs))
  const picked = new Map()
  for (const family of families) {
    const said = BRANDS.has(family) ? unbranded : whole
    const name = `(?:${heardAs(family).join('|')})`
    const version = String.raw`(?:\s+(\d+(?:[.\s]\d+)?))?`
    const brand = '(?:(?:the|a|an|claude|gpt|gemini|model)\\s+)*(?:(\\d+(?:[.\\s]\\d+)?)\\s+)?'
    const effort = `(?:\\s+(?:(?:on|at|with|and)\\s+)?(${EFFORT})(?:\\s+(?:effort|reasoning|thinking))?)?`
    const end = '(?=\\s+(?:to|in|on|at|for|and|or|with|thread|agent|please|that|so|then|instead)\\s|\\s*$)'
    const tries = answer
      ? [new RegExp(` ${brand}${name}${version}${effort}(?=\\s|$)`)]
      : [
          new RegExp(` (?:with|using|use|on|via|by|through|model|have|let|get|ask|make it)\\s+${brand}${name}${version}${effort}${end}`),
          new RegExp(` ${brand}${name}${version}${effort}\\s+(?:thread|agent|model)(?=\\s|$)`),
        ]
    const hit = tries.map((re) => re.exec(said)).find(Boolean)
    if (!hit) continue
    if (!answer && ALSO_THINGS.has(family) && !hit[1] && !hit[2] && !/ (?:claude|gpt|gemini|model) /.test(hit[0]) && !/(?:thread|agent|model)$/.test(hit[0])) continue
    if (RULED_OUT.test(said.slice(0, hit.index))) continue
    const ofFamily = models.filter((m) => m.family === family)
    const wanted = String(hit[2] || hit[1] || '').replace(' ', '.')
    // The version he said when there is one ("Opus 5.5"; "Opus 5" is any 5, best first).
    const model = wanted ? ofFamily.find((m) => m.version === wanted) || ofFamily.find((m) => m.version.startsWith(`${wanted}.`)) : ofFamily[0]
    picked.set(family, model ? { model, effort: effortOf(hit[3]) } : null)
  }
  if (picked.size !== 1) return null
  const [choice] = [...picked.values()]
  // A version that is not listed.
  if (!choice) return null
  const loose = answer ? new RegExp(` (${EFFORT})(?= )`).exec(whole) : new RegExp(` (${EFFORT})\\s+(?:effort|reasoning|thinking)(?= )`).exec(whole)
  return { model: choice.model, effort: choice.effort || effortOf(loose?.[1]) }
}

/** The effort his words ask for without naming a model ("at low effort", "on max to fix…"), or ''. */
export function effortNamed(text) {
  const said = ` ${words(text).join(' ')} `
  const hit = new RegExp(` (${EFFORT})\\s+(?:effort|reasoning|thinking)(?= )`).exec(said) || new RegExp(` (?:on|at|with)\\s+(${EFFORT})(?=\\s+(?:to|for|in|and|that|so|please)\\s|\\s*$)`).exec(said)
  return effortOf(hit?.[1])
}

/** The launch's `modelSelection` and how it is said ("Opus 5.6", "Astra 6.3 on max" once he named the effort). */
export function selectionOf({ model, effort = '' }) {
  const values = model.effort?.values || []
  const asked = effort && values.includes(effort) ? effort : ''
  const level = asked || (values.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : '')
  return {
    selection: { instanceId: model.instanceId, model: model.model, ...(level ? { options: { [model.effort.id]: level } } : {}) },
    said: `${model.name}${asked ? ` on ${asked === 'xhigh' ? 'extra high' : asked}` : ''}`,
  }
}

/** The project that is Totem itself ("fix yourself"). */
export const ownProjects = (projects) => projectsNamed('totem', projects, { answer: true })

// ---- answers ------------------------------------------------------------------

// Words that ask for nothing new by themselves: "not now", "no, I don't think so", "hold on".
const SAYS_LITTLE = new Set("no nah nope not yes yeah yep okay ok sure but now later maybe thanks thank you today tonight tomorrow i i'd i'll don't do think so leave it that this one the right yet want to start send never mind cancel stop wait hold off on actually just please hey totem oh um uh hmm hm well what huh sorry pardon way very much that's correct good great fine perfect sounds looks to me dont".split(' '))
const saidWords = (text) => String(text ?? '').toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}.'\s]/gu, ' ').replace(/\.(?!\d)/g, ' ').split(/\s+/).filter(Boolean)

/** Whether his answer to a read-back changes the plan or asks about it, rather than turning it down. */
export const saysMore = (text) => !saysCancel(text) && saidWords(text).some((w) => !SAYS_LITTLE.has(w))

const MODEL_TALK = new Set('use using with at instead make rather go put run any anything except claude gpt gemini model effort extra xhigh max maximum high medium low and point one two three four five six seven eight nine'.split(' '))
// "Switch to Sonnet", "change the model to Sonnet". "Change the button to …" is the work.
const SWITCH = /\b(?:switch|change|swap|move)\s+(?:(?:it|that|this|over|the|model)\s+)*to\b/gi
// "Not on max": an effort he does not want.
const NOT_EFFORT = new RegExp(String.raw`\b(?:not|don['’]?t|no|without|never)\s+(?:(?:on|at|with|use|using|the|so)\s+)*(${EFFORT})\b(?:\s+(?:effort|reasoning|thinking))?`, 'gi')
const REQUEST = /^\W*(?:(?:can|could|would|will) (?:you|we)|how about|what about)\b/i

/** His answer to a read-back without the "no" that turns the plan down: "No, use Sonnet" is not "no Sonnet", which "no Opus" is. */
export const withoutItsNo = (answer) => String(answer ?? '').replace(/^\s*(?:(?:no|nah|nope)\s*[,.!]+\s*|(?:no|nah|nope)\s+(?=(?:use|with|make|go|put)\b))+/i, '')

/**
 * What his answer to a read-back changes about the model: `{ model, effort, only }`, `{ none: true }` when he has
 * ruled out all there is, or null when it says nothing of it. `only`: it changes nothing else, so the
 * plan itself stands. `requests` and `answers` are what he said before, whose "not Opus" still holds.
 */
export function modelChanged(answer, models, { model, effort = '' }, { requests = [], answers = [] } = {}) {
  const heard = withoutItsNo(answer)
  // "Does it use Sonnet?" asks; "can you use Sonnet?" does not.
  if (/\?\s*$/.test(heard) && !REQUEST.test(heard)) return null
  const text = heard.replace(NOT_EFFORT, ' ').replace(SWITCH, 'use')
  const out = [...heard.matchAll(NOT_EFFORT)].map((hit) => effortOf(hit[1]))
  // Back to the default, or the nearest the model has when the default is what he turned down.
  const kept = (m) => (!out.includes(effort || DEFAULT_EFFORT) ? effort
    : !out.includes(DEFAULT_EFFORT) ? '' : ['medium', 'low', 'xhigh', 'max'].find((e) => !out.includes(e) && m.effort?.values?.includes(e)) || '')
  const only = saidWords(text).every((w) => SAYS_LITTLE.has(w) || MODEL_TALK.has(w) || /^\d/.test(w) || models.some((m) => m.family === w || HEARD_AS[m.family]?.includes(w)))
  const named = modelNamed(text, models) || (only ? modelNamed(text, models, { answer: true }) : null)
  const level = effortNamed(text) || named?.effort || ''
  if (named) return { model: named.model, effort: level || kept(named.model), only }
  if (!withoutRuledOut([model], [], [text]).length) {
    const left = withoutRuledOut(models, requests, [...answers.map(withoutItsNo), text])
    return left.length ? { model: defaultModel(left), effort: level || kept(defaultModel(left)), only } : { none: true }
  }
  return level || kept(model) !== effort ? { model, effort: level || kept(model), only } : null
}

const CALLED_OFF = String.raw`(?:never\s?mind|cancel|stop|forget (?:it|about it|that|the whole thing|everything)|no|nope|nah|nothing|don['’]?t(?: (?:do|bother|start)(?: (?:it|that|anything))?)?)(?:\s+(?:it|that|this|please|thanks|thank you|the thread))*`
// "Cancel, Totem" speaks to it; "no, Totem" is the repo.
/** Whether he called it off instead of answering: that and nothing else, however often he says it. */
export const saysCancel = (text) => new RegExp(String.raw`^(?:(?:oh|wait|actually|just|please|hey|totem|you know what)[\s,.]+)*${CALLED_OFF}(?:[\s,.!]+(?:(?:oh|wait|actually|just|please)[\s,.]+)*${CALLED_OFF})*(?:[\s,.!]+i['’]?ll do it (?:myself|later))?[\s.!]*$`, 'i').test(String(text ?? '').trim().replace(/\b(never\s?mind|cancel|stop|it|that|thanks)[\s,]+totem[\s.!]*$/i, '$1'))
/** Whether he left the choice to Totem. "Anything but Opus" does not: it rules one out. */
export const saysAnyModel = (text) => !/\b(?:but|except|other than|besides)\b/i.test(String(text ?? '')) && /\b(?:default|whatever|whichever|any(?:thing| of them| one| model)?|you (?:pick|choose|decide)|up to you|don['’]?t (?:care|mind|know)|doesn['’]?t matter|not sure|the (?:usual|best|same)|surprise me)\b/i.test(String(text ?? ''))
