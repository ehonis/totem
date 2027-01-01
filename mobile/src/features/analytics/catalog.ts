// The pages of Analytics, as web/src/analytics/sections/index.ts lists them, and which of them
// this bridge can answer. Pure, so it is tested without the app.
import type { SummaryId } from '../../lib/analytics/summary'

export type PageId = SummaryId | 't3-code' | 'overview' | 'work' | 'agents' | 'sleep' | 'spending' | 'machines'
export type Group = 'Overview' | 'Work' | 'AI' | 'Health' | 'Money' | 'Machines'

export interface Page {
  id: PageId
  group: Group
  label: string
  /** The bridge's sections it draws; it is offered while the bridge has any of them. */
  needs: string[]
  proxyOnly?: boolean
}

/** In the order they are offered; a group opens on its first. */
export const PAGES: Page[] = [
  { id: 'overview', group: 'Overview', label: 'Overview', needs: ['tools', 'activity', 'habits', 'ai-usage', 'limits', 'development'] },
  { id: 'work', group: 'Work', label: 'Summary', needs: ['work-pattern', 'shipped', 'tasks'] },
  { id: 'activity', group: 'Work', label: 'Activity', needs: ['activity'] },
  { id: 'dev', group: 'Work', label: 'Development', needs: ['development'] },
  { id: 'agents', group: 'AI', label: 'Summary', needs: ['cost', 'agent-time', 'models', 'limits'] },
  { id: 'ai', group: 'AI', label: 'AI usage', needs: ['ai-usage'] },
  { id: 't3-code', group: 'AI', label: 'T3 Code', needs: ['t3-code'] },
  { id: 'tools', group: 'AI', label: 'MCP tools', needs: ['tools'] },
  { id: 'cliproxy', group: 'AI', label: 'CLIProxy', needs: ['proxy', 'limits'], proxyOnly: true },
  { id: 'sleep', group: 'Health', label: 'Sleep', needs: ['sleep'] },
  { id: 'habits', group: 'Health', label: 'Habits', needs: ['habits'] },
  { id: 'spending', group: 'Money', label: 'Spending', needs: ['spending'] },
  { id: 'machines', group: 'Machines', label: 'Machines', needs: ['fleet-power', 'connectors'] },
]

/** The pages to offer. `asked` is the one a link names: CLIProxy's opens even before it is set up here. */
export const offered = (sections: ReadonlySet<string>, proxy: boolean, asked?: string) =>
  PAGES.filter((p) => p.needs.some((s) => sections.has(s)) && (!p.proxyOnly || proxy || p.id === asked))

/** The first page of each group. */
export const groupsOf = (pages: Page[]) => pages.filter((p, i) => pages.findIndex((o) => o.group === p.group) === i)

/** The page a link asks for, and its name when this bridge has nothing for it. */
export function pageFor(asked: string | undefined, pages: Page[]): { page: Page | null; without: string | null } {
  const wanted = PAGES.find((p) => p.id === asked)
  const page = pages.find((p) => p.id === asked) ?? pages[0] ?? null
  return { page, without: wanted && page && wanted.id !== page.id ? wanted.label === 'Summary' ? wanted.group : wanted.label : null }
}

/** What a bridge answers that has the dated API but does not list it: all of these came at once, with it. */
export const FIRST_SECTIONS = [
  'tools', 'activity', 'habits', 'ai-usage', 'proxy', 'development', 'work-pattern', 'shipped', 'cost',
  'limits', 'sleep', 'tasks', 'agent-time', 'models', 'connectors', 'fleet-power', 'spending',
]

/** Whether an answer is the dated API's. */
export const isReport = (answer: any) => typeof answer?.range?.to === 'string' && Array.isArray(answer?.series)

/** The tools report from before the dates, at the address the dated one has now (logs/tool-usage.ts). */
const isOldTools = (answer: any) => Array.isArray(answer?.dates) && Array.isArray(answer?.tools) && !answer.range

/** Whether a bridge said it has no such thing. Nothing else says so: a lapsed Cloudflare Access sign-in answers 200 with its own page, read as `{}`. */
export const saysNone = ({ error, answer }: { error?: any; answer?: any }) => error ? error.status === 404 : isOldTools(answer)

/** What was answered was not the bridge's: as good as no answer. */
export const notOurs = () => new Error('That was not an answer from Totem.')

/**
 * The sections this bridge has. One that lists them is believed; one that says there is no such
 * address (only a 404 says that) is asked one dated question, which tells the rest. Anything else,
 * a bridge out of reach or a sign-in page in front of it, is not an answer, and throws.
 */
export async function findSections(get: (url: string) => Promise<any>, today: string): Promise<string[]> {
  const ask = (url: string) => get(url).then((answer) => ({ answer }), (error) => ({ error })) as Promise<{ answer?: any; error?: any }>
  const list = await ask('/api/analytics/sections')
  if (Array.isArray(list.answer?.sections)) return list.answer.sections.filter((s: unknown) => typeof s === 'string')
  if (!saysNone(list)) throw list.error ?? notOurs()
  const dated = await ask(`/api/analytics/tasks?from=${today}&to=${today}`)
  // A 400 refused the day, not the address: a phone ahead of the owner's zone calls tomorrow today.
  if (isReport(dated.answer) || dated.error?.status === 400) return FIRST_SECTIONS
  if (saysNone(dated)) return []
  throw dated.error ?? notOurs()
}

/**
 * The list as the phone keeps it, for one bridge. None at all is not kept, and not believed when an
 * earlier build kept it: it once came of a sign-in page, and a page with nothing on it asks for nothing.
 */
export const listToKeep = (base: string, sections: string[]) => sections.length ? JSON.stringify({ base, sections }) : ''
export function keptList(text: string | null, base: string): string[] | null {
  try {
    const kept = JSON.parse(text || '{}')
    return kept.base === base && Array.isArray(kept.sections) && kept.sections.length ? kept.sections : null
  } catch { return null }
}
