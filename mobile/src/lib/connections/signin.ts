// Signing in to a connection: which step the sign-in is at and what each says. The
// dialog (ConnectionSignIn.tsx) and the app's sign-in card only draw this. Shared:
// mobile/src/lib/connections/signin.ts is this file, byte for byte.

export type SignInPhase = 'starting' | 'credentials' | 'waiting' | 'done' | 'failed'

/** Why a sign-in failed, as the bridge reports it (GET /api/mcp/gateway/oauth/status), or `start`: it never began. */
export type SignInFailure = 'denied' | 'refused' | 'expired' | 'start'

export interface SignInStatus { state: 'none' | 'waiting' | 'done' | 'failed'; reason?: string }

/** Where the service sends the browser when it is done, as the bridge says it. One from before `returns` always used localhost. */
export interface SignInReturn { returns?: boolean; redirectHost?: string | null; redirectPort?: string | null }

/**
 * Whether the last page opens for whoever approves: it is on Totem's public address, or on
 * the one this dashboard is open at (`here`). If not, its address is pasted back.
 */
export function finishesAlone(r: SignInReturn, here = ''): boolean {
  return r.returns === true || (!!here && here === `${r.redirectHost}:${r.redirectPort}`)
}

/** What is typed into the paste box, and what its helper says. */
export const PASTE_LABEL = 'Address of the page that didn’t open'

/** The step a poll moves a waiting sign-in to. A bridge that forgot it (a restart) has let it expire. */
export function afterPoll(status: SignInStatus): { phase: SignInPhase; failure?: SignInFailure } {
  if (status.state === 'done') return { phase: 'done' }
  if (status.state === 'waiting') return { phase: 'waiting' }
  if (status.state === 'none') return { phase: 'failed', failure: 'expired' }
  return { phase: 'failed', failure: status.reason === 'denied' || status.reason === 'expired' ? status.reason : 'refused' }
}

/** How long a sign-in is good for. The bridge forgets it then, and the wait ends even if the bridge can't be asked. */
export const SIGN_IN_MS = 15 * 60_000

/**
 * Asks how a waiting sign-in went, every `ms`, until `ask` says to stop. One question is out at
 * a time, and none while the page is hidden: `wake` it when it comes back, to be told at once.
 */
export function pollSignIn({ ask, visible, ms }: { ask: () => Promise<'again' | 'stop'>; visible: () => boolean; ms: number }): { wake: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let asking = false
  let stopped = false
  const run = async () => {
    clearTimeout(timer)
    if (asking || stopped || !visible()) return
    asking = true
    const next = await ask().catch(() => 'again')
    asking = false
    if (next === 'stop') stopped = true
    if (!stopped) timer = setTimeout(run, ms)
  }
  timer = setTimeout(run, ms)
  return { wake: () => void run(), stop: () => { stopped = true; clearTimeout(timer) } }
}

/** The one line that explains a sign-in that could not start. */
function startProblem(name: string, message = ''): string {
  if (/discover/i.test(message)) return `Totem couldn’t find a sign-in page for ${name}. It may use an API key instead.`
  if (/registration/i.test(message)) return `${name} wouldn’t let Totem register as an app.`
  if (/unknown connection/i.test(message)) return `${name} is no longer in your connections.`
  if (/fetch failed|network|timed? ?out|ENOTFOUND|ECONN|HTTP 5\d\d/i.test(message)) return `${name} isn’t answering right now.`
  return message || `${name} didn’t answer the sign-in request.`
}

const FAILED: Record<Exclude<SignInFailure, 'start'>, (name: string) => string> = {
  denied: (name) => `${name} didn’t approve the sign-in. Nothing was changed.`,
  refused: (name) => `The last step with ${name} didn’t go through. Nothing was changed.`,
  expired: () => 'The sign-in page was open too long. Start again to get a new one.',
}

export interface SignInCopyInput {
  phase: SignInPhase
  name: string
  /** It was signed in already, and stays so until the new sign-in lands. */
  again?: boolean
  failure?: SignInFailure
  message?: string
  /** After signing in: its tools once counted, or that it is not answering. */
  tools?: number | null
  down?: boolean
  /** The check that would count them came back without it (`gone`), or failed (`unread`). */
  missing?: 'gone' | 'unread'
  /** MCP is switched off, so no agent can use it yet. */
  mcpOff?: boolean
  /** The last page can't open, so its address is pasted back (`finishesAlone`). */
  paste?: boolean
  phone?: boolean
}

/** What the gateway's last answer says about a server just signed in to. No answer yet is still counting. */
export function afterSignIn(id: string, gateway?: { ok?: boolean; servers?: { id: string; ok?: boolean; toolCount?: number }[] } | null): Pick<SignInCopyInput, 'tools' | 'down' | 'missing'> {
  if (!gateway) return {}
  if (gateway.ok === false) return { missing: 'unread' }
  const s = gateway.servers?.find((x) => x.id === id)
  if (!s) return { missing: 'gone' }
  return s.ok ? { tools: s.toolCount ?? 0 } : { down: true }
}

/** The dialog's title and its one sentence. */
export function signInCopy({ phase, name, again, failure, message, tools, down, missing, mcpOff, paste, phone }: SignInCopyInput): { title: string; body: string } {
  if (phase === 'done') {
    return {
      title: `${name} is connected`,
      body: down ? `You’re signed in, but ${name} isn’t answering yet. Its row says when it does.`
        : mcpOff ? 'MCP is off, so your agents can use it once you switch that on.'
          : missing === 'gone' ? `You’re signed in, but ${name} has since been removed or switched off.`
          : missing === 'unread' ? `You’re signed in, but Totem couldn’t check its tools. Refresh Connections to try again.`
          : tools == null ? 'Counting its tools…'
            : `${tools} tool${tools === 1 ? ' is' : 's are'} ready for your agents.`,
    }
  }
  if (phase === 'failed') {
    const why = !failure || failure === 'start' ? startProblem(name, message) : FAILED[failure](name)
    return { title: `Couldn’t sign in to ${name}`, body: again ? `${why} Your earlier sign-in still works.` : why }
  }
  const title = `Sign in to ${name}`
  if (phase === 'credentials') return { title, body: `${name} needs an app of your own. Create one in its developer settings, then paste its client ID here.` }
  if (phase === 'starting') return { title, body: `Asking ${name} for its sign-in page…` }
  const where = phone ? 'in Safari' : 'on the sign-in page'
  if (paste) return { title, body: `Approve access ${where}. ${phone ? 'It then can’t open the last page' : 'The last page then won’t open'}: copy that page’s address and paste it here.` }
  return { title, body: `Approve access ${where}${phone ? ', then come back' : ''}. This finishes by itself.` }
}

/** The line under a public URL that is set but that sign-ins can't come back to. A bridge from before it says nothing. */
export function publicUrlNote({ publicUrl, publicUrlReturns }: { publicUrl: { source: string | null }; publicUrlReturns?: boolean }): string {
  return publicUrl.source && publicUrlReturns === false ? 'Sign-ins need a plain https:// address to come back to, so they use localhost.' : ''
}

/** The bridge's answer about Google sending its sign-ins to the public address (GET /api/integrations). */
export interface GoogleReturn { field: { name: string; source: 'env' | 'settings' | null }; on: boolean; client: 'desktop' | 'web' | null; addresses: string[] }

/** What the setting under General says about itself: whether it can be switched on, and why not. */
export function googleReturnCopy({ field, client, addresses }: GoogleReturn): { ready: boolean; note: string } {
  const say = (ready: boolean, note: string) => ({ ready, note: field.source === 'env' ? `Set in the server environment (${field.name}); change it there. ${note}` : note })
  if (!addresses.length) return say(false, 'It needs an https public URL.')
  if (!client) return say(false, 'Set up Google sign-in first.')
  if (client === 'desktop') return say(false, 'Your Google client is a Desktop app, which only takes localhost. This needs a Web application client, and every Google account signed in again with it.')
  return say(true, 'First add these to the client in Google Cloud Console, under Authorized redirect URIs:')
}
