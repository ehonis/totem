// The newsletter digest: the newsletters in the owner's Gmail inbox, gathered into
// one `digest` card a Feed day that summarizes them and opens into the list. Once
// the owner has been shown a digest card, the newsletters on it are archived
// (taken out of the inbox; nothing is deleted), unless Settings → Feed says not to.
//
// This source reads and archives. It never sends, and it is never handed anything
// that could: it gets `search` and `archive` (Gmail's label change, INBOX removed),
// not the Gmail object (feed/sources/sources.test.ts checks both).
import { clip, safeUrl } from '../cards/registry.ts'
import type { FeedSource } from '../sources.ts'

/** What this source may do to Gmail, and nothing more. */
export interface NewsletterGmail {
  accounts: () => string[]
  search: (args: { query: string; max: number }) => Promise<{ messages: any[]; errors?: string[] }>
  archive: (ids: string[]) => Promise<unknown>
  /** The address of an account, for the link that opens a message in Gmail. */
  emailOf?: (account: string) => string | null
}

/** "The Pragmatic Engineer <pe@substack.com>" → "The Pragmatic Engineer". */
export function senderName(from: string): string {
  const s = String(from || '').trim()
  const name = s.replace(/<[^>]*>/g, '').trim().replace(/^"|"$/g, '').trim()
  return clip(name || s.replace(/[<>]/g, ''), 60) || 'Newsletter'
}

function gmailLink(gmail: NewsletterGmail, threadRef: string, account: string) {
  const id = String(threadRef || '').split(':').pop()
  if (!id || !/^[A-Za-z0-9]{6,40}$/.test(id)) return null
  const email = gmail.emailOf?.(account)
  return safeUrl(`https://mail.google.com/mail/${email ? `?authuser=${encodeURIComponent(email)}` : 'u/0/'}#all/${id}`)
}

// What counts as a newsletter (#476 F13). Gmail's `unsubscribe` search also matches
// a footer or a quoted reply, so the query only narrows: each message must carry a
// mailing-list header (List-Unsubscribe or List-Id, which gmail/index.ts reads as
// `hasListHeader`), must not be in Gmail's Personal or Forums category (a discussion
// list carries the same headers), must not be a reply or a forward, and must not be
// about the owner's accounts, money, deliveries, trips or work tools. Only what
// passes all of that is shown, and only what a digest card showed is ever archived.
const TRANSACTIONAL_SENDERS = new RegExp(`(^|[@.])(${[
  // code hosts, CI, monitoring and status pages
  'github\\.com', 'gitlab\\.com', 'bitbucket\\.org', 'circleci\\.com', 'travis-ci\\.(com|org)', 'vercel\\.com', 'netlify\\.com', 'sentry\\.io',
  'atlassian\\.(net|com)', 'linear\\.app', 'pagerduty\\.com', 'opsgenie\\.com', 'statuspage\\.io',
  'buildkite\\.com', 'expo\\.dev', 'betterstack\\.com', 'uptimerobot\\.com', 'datadoghq\\.com', 'newrelic\\.com', 'grafana\\.(com|net)',
  'bitrise\\.io', 'heroku\\.com', 'fly\\.io', 'digitalocean\\.com', 'supabase\\.(io|com)', 'render\\.com', 'railway\\.app',
  'snyk\\.io', 'rollbar\\.com', 'pingdom\\.com',
  // cloud, AI and sign-in accounts
  'amazonaws\\.com', 'aws\\.amazon\\.com', 'cloudflare\\.com', 'openai\\.com', 'anthropic\\.com', '1password\\.com', 'tailscale\\.com',
  'bitwarden\\.com', 'okta\\.com',
  // money
  'stripe\\.com', 'paypal\\.[a-z.]+', 'venmo\\.com', 'squareup\\.com', 'square\\.com', 'chase\\.com', 'americanexpress\\.com', 'aexp\\.com',
  'bankofamerica\\.com', 'mercury\\.com', 'fidelity\\.com', 'wellsfargo\\.com', 'capitalone\\.com', 'discover\\.com', 'citi\\.com',
  'schwab\\.com', 'robinhood\\.com', 'coinbase\\.com', 'wise\\.com', 'intuit\\.com',
  // deliveries, shops, travel and contracts
  'ups\\.com', 'fedex\\.com', 'usps\\.com', 'dhl\\.com', 'uber\\.com', 'lyft\\.com', 'airbnb\\.com', 'doordash\\.com', 'steampowered\\.com',
  'delta\\.com', 'united\\.com', 'aa\\.com', 'southwest\\.com', 'expedia\\.com',
  'docusign\\.(net|com)', 'hellosign\\.com', 'pandadoc\\.(net|com)',
  // workspace tools
  'slack\\.com', 'figma\\.com', 'notion\\.so', 'zoom\\.us', 'asana\\.com', 'trello\\.com', 'clickup\\.com', 'loom\\.com', 'dropbox\\.com',
  'calendly\\.com', 'discord\\.com', 'monday\\.com',
  // platform accounts
  'apple\\.com', 'amazon\\.com', 'google\\.com', 'microsoft\\.com',
].join('|')})$`, 'i')
// Specific phrases rather than bare words, so a newsletter about CI, an outage, a
// bill in Congress, password managers or security news still reads as one.
const TRANSACTIONAL_SUBJECT = new RegExp(`(${[
  // orders, payments and bank mail
  'receipt', 'invoice', 'order\\s*(#|no\\.?|number|confirm\\w*)', 'your order', 'order (was )?(filled|placed|executed|cancel\\w*)', 'order shipped',
  'payment (received|due|failed|declined|sent|posted|scheduled|confirm\\w*|reminder)', 'your payment', 'your refund', 'refund (issued|processed|request\\w*|of \\$)',
  'your (\\w+ )?statement', 'statement is (ready|available)', 'billing (issue|problem|update|info\\w*|alert|notice|failed|error)', 'update your billing', 'your bill\\b',
  'subscription (renew\\w*|confirm\\w*)',
  '(free |your )trial (ends|ending|expires|expiring|is ending|will end|has ended|ended|is over)', 'trial (ends|expires) (in|on|today|tomorrow|soon)',
  '(subscription|membership|plan) (will |is set to )?(auto[- ]?)?(renew|renews|renewing|renewed|expires?|expiring|expired|lapsed)', 'will (auto[- ]?)?renew', 'auto[- ]?renew(al)? (failed|is on|reminder|notice)',
  '(upcoming|your) renewal', 'renewal (reminder|confirm\\w*|failed|receipt)',
  '(subscription|membership|order|account|plan|booking|reservation|appointment) (has been |was |is )?(cancell?ed|terminated)', 'your cancellation',
  'card (on file )?(is |will be |has )?(expir\\w*)', 'card on file', '(update|add|change|confirm) (your )?payment (method|details|info\\w*)', '(your|default|primary) payment method', 'payment method (expir\\w*|declined|failed|updated|on file)',
  'account (summary|statement)', '(monthly|quarterly|annual|yearly) (account )?statement', 'autopay', 'your wire', 'wire (transfer )?(sent|received|completed|initiated)', 'your (\\w+ )?transfer',
  'your (\\w+ )?purchase', 'purchase of \\$', 'trade confirm\\w*', 'unusual activity', 'transaction (alert|of \\$)', '^\\W*you (received|sent) \\$?[\\d.,]+',
  'card (was |has been )?(charged|declined)', 'direct deposit', 'deposit (received|posted)', '\\b1099\\b', '\\bW-?2\\b', 'pay ?stub', 'return was accepted', 'tax (form|document)s? (is |are )?(ready|available)',
  // sign-ins and accounts
  'verify your (e-?mail|account|identity|address|phone|number|device|login|sign[- ]?in|payment|card|bank)', 'verification (code|email|link)', 'confirm your',
  '(reset|change|update|forgot) (your )?password', 'password (reset|change[ds]?|expir\\w*|was|update)', 'your password',
  'security (alert|notice|code)', 'new (device|login|log[- ]?in|sign[- ]?in)', 'unusual (login|log[- ]?in|sign[- ]?in)', 'logged in', 'two[- ]factor', '\\b2fa\\b',
  'account (is |has been |was |will be )?(locked|suspended|disabled|compromised|on hold|deactivated|reactivated|deleted|closed|terminated|restricted)',
  '(api|access|secret|deploy) (key|token)s? (expir\\w*|will expire|rotat\\w*|revoked|created|leaked|exposed)', 'your (api|access|personal access) (key|token)', '^\\W*sign[- ]?in to\\b', 'sign[- ]?in (attempt|code|link|request)',
  'log[- ]?in (attempt|code|link)', 'one[- ]time (code|pass\\w*)', '\\botp\\b', 'passcode', 'auth\\w* code', 'magic link',
  '(your|verification|security|login|log[- ]?in|sign[- ]?in|2fa|one[- ]time|access|confirmation|auth\\w*) code is', 'code is:? ?\\d{4}',
  // code, CI and monitoring
  '(opened|merged|closed|approved|reviewed|commented on) (a |your |the )?(pull|merge) request', '(pull|merge) request (#|!|opened|merged|closed|reviewed|review requested)', '\\bPR #\\d+', '\\(PR #\\d+\\)',
  'build #?\\d*.{0,40}\\b(failed|passed|succeeded|broken|finished|completed|errored|fixed)', '^\\W*(passed|failed|broken|fixed|canceled|cancelled|failure|alert|investigating|resolved|down|critical)\\s*:', '^\\W*(down|up) alert',
  'monitor (is )?(down|up)\\b', 'run (failed|succeeded|cancelled)', 'deploy(ment)? (failed|succeeded)', '\\bCI (failed|passed|is failing)', 'checks? (failed|passed)',
  'alarm (triggered|raised|state|in )', '^\\W*alarm\\b', 'incident (#|report for|opened|resolved|update)', 'new incident', 'outage (notification|notice|alert|resolved|update)', 'scheduled maintenance',
  'budget (alert|exceeded|threshold)', 'quota (exceeded|reached|limit|alert|warning)', 'over (your |the )?quota', 'credit (balance|alert|running low)',
  'your (app|site|service|server|droplet|instance|project|database|deploy\\w*)\\b.{0,40}(crashed|is down|went down|powered off|ran out|will be paused|suspended)', 'action required',
  // deliveries, trips and contracts
  'delivery (update|scheduled|attempt|exception|notification)', 'was delivered', 'been delivered', 'your (\\w+ )?(order|package|item|shipment)s? (has |have )?shipped',
  'out for delivery', '(package|order|delivery|shipment|parcel)s? (arrives|arriving|will arrive|is arriving|arrived|has arrived)', 'arriving (today|tomorrow)', 'tracking (number|update)', 'your \\w+ is on (the|its) way',
  'your (ride|trip|reservation|booking|flight|stay)', 'itinerary', 'flight check[- ]?in', 'check[- ]?in (now|for your|is open|opens)', 'gate change', 'boarding pass',
  'upcoming (stay|trip|reservation|booking|flight)', 'check[- ]?in (starts|begins) (today|tomorrow|soon|in)', 'thanks for (riding|your (order|purchase|payment|booking|reservation|stay))',
  'appointment (reminder|confirm\\w*|scheduled|resched\\w*|request\\w*|tomorrow|today|is (confirmed|scheduled|coming up))', '(your|upcoming) appointment',
  'your (e-?)?tickets? (for|to) .{0,60}(are|is) (ready|confirmed|attached|here)', 'tickets? (are|is) ready', 'e-?tickets?\\b',
  '(ticket|case|request) #?\\d+ (has been |was )?(updated|resolved|closed|opened|received|created|answered)', '\\[(ticket|case|request) #?\\d+\\]', 'support (ticket|case|request)',
  '(your|new) (test|lab|exam) results?', 'test results? (are|is) (ready|available|in)', 'new message from your (doctor|provider|care team)', 'patient portal', 'prescription (is )?(ready|refill)',
  'docusign', 'please sign', 'review and sign', 'asked to sign', 'waiting for your signature', 'signature (request|required|needed)',
  // other mail about the owner's own things
  'domain.{0,40}(renew|expir)', 'renewal notice', 'mentioned you', 'invited you', 'assigned (to )?you', 'commented on (your |["“])', 'replied to (an?|your) (update|comment|message|post|thread)',
  'shared .{1,80} with you', '^\\W*new event:', 'unread messages?', 'new message from',
].join('|')})`, 'i')
const SENDER_ADDRESS = /<([^>]+)>/
const REPLY = /^\s*((re|fwd?|fw|aw|wg|tr|rv|sv|vs|antw|odp|ynt|enc)\s*(\[\d+\])?\s*:|(回复|回覆|答复|转发|轉寄|返信|転送)\s*[:：])/i

export function looksTransactional(m: { from?: string; subject?: string }): boolean {
  const from = String(m?.from || '')
  const address = (SENDER_ADDRESS.exec(from)?.[1] || from).trim().toLowerCase()
  const domain = address.includes('@') ? address.split('@').pop() : ''
  if (domain && TRANSACTIONAL_SENDERS.test(`@${domain}`)) return true
  // Many newsletters send from noreply@, so only the mailboxes accounts send from,
  // with or without a +tag (receipts+acct@).
  if (/^(notifications?|notify|alerts?|security|billing|receipts?|invoices?|orders?|accounts?|support|no-?reply-?(billing|security))([+._@-])/.test(address)) return true
  return TRANSACTIONAL_SUBJECT.test(String(m?.subject || ''))
}

/** A message the digest may show (and so, once shown, archive). */
export function isNewsletter(m: { from?: string; subject?: string; hasListHeader?: boolean; labels?: string[] }): boolean {
  if (m?.hasListHeader !== true) return false
  if (Array.isArray(m.labels) && (m.labels.includes('CATEGORY_PERSONAL') || m.labels.includes('CATEGORY_FORUMS'))) return false
  if (REPLY.test(String(m.subject || ''))) return false
  return !looksTransactional(m)
}

/**
 * What a source keeps between reads: the newsletters a shown digest could not
 * archive at the time (Gmail failed), each with the attempts made so far, tried
 * again on later reads. One per Feed, handed in by bridge.ts, so two sources never
 * share it by accident.
 */
export interface NewsletterState { pending: Map<string, number> }

/** Attempts at one message before it is left in the inbox for good. */
export const MAX_ARCHIVE_TRIES = 3

function accountOf(id: string) {
  const at = id.lastIndexOf(':')
  return at > 0 ? id.slice(0, at) : null
}

/**
 * Each waiting message on its own (#476 r3 F12), so one Gmail always refuses (a
 * deleted message) never holds back the rest: dropped once its account is gone,
 * after MAX_ARCHIVE_TRIES, or as soon as archiving is switched off.
 */
async function retryPending(gmail: NewsletterGmail, state: NewsletterState, archiveOn: () => boolean) {
  if (!state.pending.size) return 0
  const accounts = new Set(gmail.accounts())
  let done = 0
  for (const [id, tries] of [...state.pending]) {
    if (!archiveOn()) { state.pending.clear(); break }
    const account = accountOf(id)
    if (!account || !accounts.has(account)) { state.pending.delete(id); continue }
    try {
      await gmail.archive([id])
      state.pending.delete(id)
      done += 1
    } catch {
      if (tries + 1 >= MAX_ARCHIVE_TRIES) state.pending.delete(id)
      else state.pending.set(id, tries + 1)
    }
  }
  return done
}

// `archiveOn` reads the setting as it is now: a read started before archiving was
// switched off must not archive after it.
export function newsletterSource({ gmail, query, archive = true, archiveOn = null, state = { pending: new Map() } }: { gmail: NewsletterGmail; query: string; archive?: boolean; archiveOn?: (() => boolean) | null; state?: NewsletterState }): FeedSource {
  const live = () => archive && (archiveOn ? archiveOn() !== false : true)
  const source: FeedSource = {
    id: 'newsletters',
    label: 'Newsletters',
    kind: 'custom',
    itemKind: 'newsletter',
    topics: ['newsletters'],
    salience: 45,
    maxAgeDays: 3,
    credit: false,
    everyMs: 30 * 60_000,
    roundup: { label: 'Your newsletters', lines: 12, type: 'digest', minLines: 1, oncePerDay: true },
    raw: null,
    async read() {
      if (!gmail.accounts().length) throw Object.assign(new Error('No Gmail account is connected (Settings → Connections → Accounts).'), { status: 409 })
      const found = await gmail.search({ query, max: 25 })
      // Every account failing (an expired sign-in) is the source failing, not a quiet day.
      if (!found.messages?.length && found.errors?.length) throw Object.assign(new Error(`Gmail: ${found.errors.join('; ').slice(0, 240)}`), { status: 502 })
      // What a digest showed earlier and Gmail would not archive then; with archiving
      // switched off since, nothing is archived and the list is dropped.
      if (!live()) state.pending.clear()
      else await retryPending(gmail, state, live)
      return (found.messages || []).filter((m) => m?.id && m.inInbox !== false && isNewsletter(m)).map((m) => {
        const at = Date.parse(m.date)
        return {
          sourceId: 'newsletters',
          externalId: String(m.id),
          kind: 'newsletter',
          title: clip(m.subject || '(no subject)', 200),
          summary: m.snippet ? clip(m.snippet, 240) : null,
          url: gmailLink(gmail, m.threadId, m.account),
          author: senderName(m.from),
          topics: ['newsletters'],
          minutes: null,
          // Archivable only if archiving is on as it is read: the card says it will leave the
          // inbox, and mail read while it was off stays there.
          data: { messageId: String(m.id), account: m.account || null, archivable: live() },
          publishedAt: Number.isFinite(at) ? at : null,
        }
      })
    },
    /**
     * Called the first time a digest card is shown: its `seen` signal, or `opened`
     * for one folded past its first two lines (feed/service.ts). Archives the
     * newsletters on it that passed the check above. A line not marked archivable,
     * or one whose subject now reads as account mail, is left in the inbox.
     */
    async afterShown(cards) {
      const ids = []
      for (const card of cards) {
        if (card.type !== 'digest') continue
        for (const line of card.data.lines || []) {
          if (line?.archivable !== true || typeof line.messageId !== 'string') continue
          if (REPLY.test(String(line.subject || '')) || looksTransactional({ subject: line.subject })) continue
          ids.push(line.messageId)
        }
      }
      if (!ids.length) return 0
      // One account at a time, each only while archiving is still on: switched off part
      // way, nothing more is archived and nothing is kept to retry; one account failing
      // keeps only its own messages for the next read (#476 r4 F12).
      const byAccount = new Map<string, string[]>()
      for (const id of ids) byAccount.set(accountOf(id), [...(byAccount.get(accountOf(id)) || []), id])
      let archived = 0
      let failure: unknown = null
      for (const group of byAccount.values()) {
        if (!live()) break
        try {
          await gmail.archive(group)
          archived += group.length
        } catch (e) {
          if (live()) for (const id of group) if (!state.pending.has(id)) state.pending.set(id, 1)
          failure ||= e
        }
      }
      if (failure) throw failure
      return archived
    },
  }
  if (!archive) delete source.afterShown
  return source
}
