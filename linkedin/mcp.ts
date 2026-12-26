/**
 * LinkedIn for agents: read the owner's notifications, messages, feed and profiles,
 * and propose things for him to do there himself.
 *
 * There is deliberately no tool that likes, reposts, comments, replies, messages,
 * connects or follows. Acting on LinkedIn in his name is his to do (and automating
 * it breaks LinkedIn's terms): `totem_linkedin_propose_action` stages a `linkedin`
 * inbox card with the link and a draft, and he does it himself. The reads go through
 * linkedin/reader.ts, whose pages can send only GET requests. The bridge registers
 * these on /mcp; the gateway re-serves them as linkedin__*.
 */

import { MAX_PENDING, normalizeLinkedinProposal } from './proposals.ts'

/**
 * `reader` is linkedin/reader.ts. `stage(proposal, session)` is the bridge's inbox
 * stager and the only way a card is written; `history()` the inbox's LinkedIn lines
 * (linkedinHistory). `chatBrowserState(session)` returns the calling chat's browser
 * storage state, or null when that chat has no browser open.
 */
export function createLinkedinMcpTools({ reader, stage, history, chatBrowserState, fetchedAt = () => new Date().toISOString() }: {
  reader?: any
  stage?: (proposal: any, session?: any) => any
  history?: () => Promise<any[]> | any[]
  chatBrowserState?: (session?: any) => any
  fetchedAt?: () => string
} = {}) {
  if (!reader) throw new TypeError('createLinkedinMcpTools requires reader')
  if (typeof stage !== 'function') throw new TypeError('createLinkedinMcpTools requires stage')
  if (typeof history !== 'function') throw new TypeError('createLinkedinMcpTools requires history')
  const stamp = (body) => ({ ...body, fetchedAt: fetchedAt() })
  return {
    totem_linkedin_get_status: async () => stamp(await reader.status()),

    async totem_linkedin_sign_in(_input, session) {
      if (!session?.chat) {
        return stamp({ connected: false, state: (await reader.status()).state, nextStep: 'Call this from a chat, after the owner has signed in to LinkedIn in that chat\'s browser (preview_open https://www.linkedin.com/login, then preview_handoff).' })
      }
      const state = await chatBrowserState?.(session)
      if (!state) return stamp({ connected: false, state: 'not-signed-in', nextStep: 'This chat has no browser open. Open https://www.linkedin.com/login with preview_open, call preview_handoff so the owner signs in, then call this again.' })
      return stamp(await reader.signIn(state))
    },

    totem_linkedin_sign_out: async () => stamp(await reader.signOut()),
    totem_linkedin_get_notifications: async () => stamp(await reader.notifications()),
    totem_linkedin_get_messages: async () => stamp(await reader.messages()),
    totem_linkedin_get_conversation: async (input: Record<string, any> = {}) => stamp(await reader.conversation(input.url)),
    totem_linkedin_get_feed: async (input: Record<string, any> = {}) => stamp(await reader.feed(input.count)),
    totem_linkedin_get_profile: async (input: Record<string, any> = {}) => stamp(await reader.profile(input.url)),

    async totem_linkedin_propose_action(input = {}, session) {
      const status = await reader.status()
      if (!status.connected) {
        return stamp({ staged: false, performed: false, alreadyProposed: null, capped: null, nextStep: `Nothing staged: LinkedIn is not connected. ${status.nextStep || ''}`.trim() })
      }
      const proposal = normalizeLinkedinProposal(input)
      const staged = await stage({ ...proposal, src: session?.actor ?? session?.client ?? 'mcp' }, session)
      if (staged.alreadyProposed) {
        const { id, status: was } = staged.alreadyProposed
        return stamp({
          staged: false, performed: false, targetUrl: proposal.targetUrl, alreadyProposed: { id, status: was }, capped: null,
          nextStep: was === 'open' ? `Already waiting in his inbox as ${id}.` : `Already proposed as ${id} (${was}); never propose this one again.`,
        })
      }
      if (staged.capped) {
        return stamp({ staged: false, performed: false, targetUrl: proposal.targetUrl, alreadyProposed: null, capped: staged.capped, nextStep: `${staged.capped.pending} LinkedIn cards already wait for him; stage no more until he clears some.` })
      }
      return stamp({
        id: staged.id, staged: true, performed: false, targetUrl: proposal.targetUrl, alreadyProposed: null, capped: null,
        nextStep: 'It is waiting in his Totem inbox. Nothing happens on LinkedIn unless he does it himself.',
      })
    },

    async totem_linkedin_list_proposals(input: Record<string, any> = {}) {
      const all = await history()
      const limit = Math.max(1, Math.min(200, Math.floor(Number(input.limit) || 50)))
      return stamp({ proposals: all.slice(0, limit), pending: all.filter((p) => p.status === 'open').length, maxPending: MAX_PENDING })
    },
  }
}
