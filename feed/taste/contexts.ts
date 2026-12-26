// The contexts a writing card names: a channel and an audience
// (docs/feed.md → Taste training). The clients' labels are in
// web/src/feed/taste/model.ts (byte copy in the app); the shared test checks the
// ids agree with these.

export const CHANNELS = ['imessage', 'teams', 'email'] as const
export const AUDIENCES = ['friend_family', 'colleague', 'manager', 'client'] as const
export type Channel = (typeof CHANNELS)[number]
export type Audience = (typeof AUDIENCES)[number]

export const CHANNEL_NAMES: Record<Channel, string> = { imessage: 'iMessage', teams: 'Teams', email: 'Email' }
export const AUDIENCE_NAMES: Record<Audience, string> = {
  friend_family: 'a friend or family member',
  colleague: 'an informal colleague',
  manager: 'their manager',
  client: 'a formal client',
}

export const isChannel = (v: unknown): v is Channel => (CHANNELS as readonly string[]).includes(v as string)
export const isAudience = (v: unknown): v is Audience => (AUDIENCES as readonly string[]).includes(v as string)

/** `email-client`: the key a context's taste file and ratings are filed under. */
export const contextKey = (channel: Channel, audience: Audience) => `${channel}-${audience}`

/** Every channel × audience pair, in a fixed order. */
export const ALL_CONTEXTS = CHANNELS.flatMap((channel) => AUDIENCES.map((audience) => ({ channel, audience })))

/**
 * What kind of message someone sent, worked out on the box from its words alone
 * (feed/taste/situations.ts). Only this label, never the words, goes into a
 * prompt for drafts.
 */
export const SITUATIONS = {
  scheduling: 'They want to find or move a time to meet',
  thanks: 'They are thanking them',
  question: 'They are asking a question',
  request: 'They are asking them to do something',
  apology: 'They are apologising or delayed',
  invitation: 'They are inviting them to something',
  update: 'They are sharing news or an update',
  checking_in: 'They are checking in',
} as const
export type Situation = keyof typeof SITUATIONS
export const isSituation = (v: unknown): v is Situation => typeof v === 'string' && Object.hasOwn(SITUATIONS, v)
