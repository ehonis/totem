/**
 * X for agents: only the sign-in. The Feed reads the profiles the owner picked
 * (feed/sources/x.ts); an agent's job is to save the sign-in he made in a chat's
 * browser, check it, or forget it. There is no tool that reads, likes, reposts,
 * replies, posts, follows or messages: nothing here touches X but one GET of a
 * profile page to check the sign-in. The bridge registers these on /mcp; the
 * gateway re-serves them as x__*.
 */

export function createXMcpTools({ reader, chatBrowserState, fetchedAt = () => new Date().toISOString() }: {
  reader?: any
  chatBrowserState?: (session?: any) => any
  fetchedAt?: () => string
} = {}) {
  if (!reader) throw new TypeError('createXMcpTools requires reader')
  const stamp = (body) => ({ ...body, fetchedAt: fetchedAt() })
  return {
    totem_x_get_status: async () => stamp(await reader.status()),
    async totem_x_sign_in(_input, session) {
      if (!session?.chat) {
        return stamp({ connected: false, state: (await reader.status()).state, nextStep: 'Call this from a chat, after the owner has signed in to X in that chat\'s browser (preview_open https://x.com/i/flow/login, then preview_handoff).' })
      }
      const state = await chatBrowserState?.(session)
      if (!state) return stamp({ connected: false, state: 'not-signed-in', nextStep: 'This chat has no browser open. Open https://x.com/i/flow/login with preview_open, call preview_handoff so the owner signs in, then call this again.' })
      return stamp(await reader.signIn(state))
    },
    totem_x_sign_out: async () => stamp(await reader.signOut()),
  }
}
