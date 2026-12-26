import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError } from '../../api'
import { getFeedSources, removeYoutube, saveFeedSources, signOutX, startYoutubeAuth, type YoutubeAuthStart } from '../../feed/sourcesApi'
import { copyText } from '../../clipboard'
import PasteBack from '../../connections/PasteBack'
import { finishesAlone } from '../../connections/signin'
import type { FeedSourceRun, FeedSourcesView } from '../../feed/types'
import { newsToFeedStatus } from '../../feed/model'
import { pushError, pushSuccess } from '../../toast'
import { SettingsRow, SettingsSection, Switch } from './ui'

// Settings → Feed › Sources (feed/sources/, docs/feed.md → Sources): where the Feed's
// cards come from beyond the news it always reads, each source behind its own switch
// (all off on a fresh install), whether the news pushes become cards, and the one
// optional push. X is signed in from a chat (its browser hand-off), never here.

const ago = (ms: number) => {
  const min = Math.round((Date.now() - ms) / 60_000)
  if (min < 2) return 'just now'
  if (min < 90) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 36 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

/** The last read, in a few words. */
const runLine = (run?: FeedSourceRun) => (!run ? null : run.ok ? `Read ${ago(run.lastAt)} · ${run.added} new` : `Last read failed ${ago(run.lastAt)}: ${run.error || 'unknown error'}`)

/** Feed addresses: one a line (a comma can be part of a URL). */
const lines = (text: string) => text.split(/\s+/).map((s) => s.trim()).filter(Boolean)
/** X profiles: spaces or commas between them. */
const handles = (text: string) => text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i])

export default function FeedSourcesSection({ onAuthError, onNavigate, feedOn }: { onAuthError: () => void; onNavigate: (id: string, hash?: string | null) => void; feedOn?: boolean }) {
  const [view, setView] = useState<FeedSourcesView | null>(null)
  const [loadError, setLoadError] = useState('')
  const [signIn, setSignIn] = useState<YoutubeAuthStart | null>(null)
  const [busy, setBusy] = useState(false)
  const [feeds, setFeeds] = useState('')
  const [languages, setLanguages] = useState('')
  const [minStars, setMinStars] = useState('')
  const [query, setQuery] = useState('')
  const [profiles, setProfiles] = useState('')
  const authError = useRef(onAuthError)
  authError.current = onAuthError

  const take = useCallback((v: FeedSourcesView) => {
    setView(v)
    setFeeds(v.sources.rss.feeds.join('\n'))
    setLanguages(v.sources.trending.languages.join(', '))
    setMinStars(String(v.sources.trending.minStars))
    setQuery(v.sources.newsletters.query)
    setProfiles(v.sources.x.profiles.map((p) => `@${p}`).join(' '))
  }, [])

  const fail = useCallback((e: any, what: string) => {
    if (e instanceof AuthError) authError.current()
    else pushError(`${what}: ${e?.message || e}`)
  }, [])

  const load = useCallback(() => {
    setLoadError('')
    getFeedSources().then(take).catch((e) => {
      if (e instanceof AuthError) authError.current()
      else setLoadError(String(e?.message || e))
    })
  }, [take])
  useEffect(load, [load])
  // Back from Google's page: only a finished sign-in redraws, so nothing typed here is lost.
  useEffect(() => {
    if (!signIn) return
    const look = async () => {
      const v = await getFeedSources().catch(() => null)
      if (v?.youtube.accounts.length) { take(v); setSignIn(null) }
    }
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [signIn, take])
  // The Feed switch above is saved on its own; read the news line again when it moves.
  useEffect(() => { if (view && feedOn !== undefined && feedOn !== view.news.feedOn) load() }, [feedOn]) // eslint-disable-line react-hooks/exhaustive-deps

  async function save(patch: Parameters<typeof saveFeedSources>[0], done?: string) {
    setBusy(true)
    try { take(await saveFeedSources(patch)); if (done) pushSuccess(done) } catch (e) { fail(e, "Couldn't save") } finally { setBusy(false) }
  }

  const description = 'Where cards come from beyond the news the Feed always reads. Each is off until you turn it on.'
  if (!view) {
    return (
      <SettingsSection id="feed-sources" title="Sources" description={description}>
        {loadError
          ? <SettingsRow title="Couldn't load the sources" description={loadError} control={<button type="button" className="btn compact" onClick={load}>Retry</button>} />
          : <SettingsRow title="Loading the sources…" description=" " />}
      </SettingsSection>
    )
  }
  const s = view.sources
  const alone = !!signIn && finishesAlone(signIn, window.location.host)
  const x = view.x
  const xLine = !x ? 'This Totem has no browser to read X with.'
    : x.connected ? `Signed in${x.signedInAt ? ` since ${new Date(x.signedInAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''} · ${x.pagesLastHour}/${x.pageLimit ?? '–'} pages this hour`
      : x.state === 'signed-out' ? 'X signed Totem out. Ask any chat to “sign in to X for the Feed” to sign in again.'
        : x.state === 'unavailable' ? 'This Totem has no browser to read X with.'
          : 'Not signed in. Ask any chat to “sign in to X for the Feed”: you sign in in its browser panel yourself.'

  return (
    <SettingsSection id="feed-sources" title="Sources" description={description}>
      {loadError && (
        <SettingsRow title="Couldn't refresh the sources" description={`${loadError} What is shown may be out of date.`} control={<button type="button" className="btn compact" onClick={load}>Retry</button>} />
      )}
      <SettingsRow
        id="feed-news"
        title="News pushes become cards"
        description="With the Feed on, world news, good news, Theo and Hacker News arrive as cards instead of pushes. Releases, CI and quota still push."
        status={newsToFeedStatus(feedOn ?? view.news.feedOn, view.news)}
        control={<Switch checked={view.news.on} disabled={busy} label="News pushes become cards" onChange={(on) => save({ newsToFeed: on })} />}
      />
      <SettingsRow
        id="feed-edition-push"
        title="Edition ready"
        description="One push when the 4:00 AM edition is built. Nothing else in the Feed pushes."
        control={<Switch checked={s.editionPush} disabled={busy} label="Edition ready push" onChange={(on) => save({ editionPush: on })} />}
      />

      <SettingsRow
        id="feed-youtube"
        title="YouTube"
        description="New videos from your subscriptions and the channels you liked, summarised from their transcripts. Its own read-only YouTube sign-in."
        status={runLine(view.runs.youtube) || (view.youtube.accounts.length ? null : 'Not signed in')}
        control={<Switch checked={s.youtube.on} disabled={busy} label="YouTube" onChange={(on) => save({ youtube: { on } })} />}
      >
        <div className="feed-row-actions start">
          {view.youtube.accounts.map((a) => (
            <span key={a.label} className="feed-src-chip">
              {a.channel || a.label}{a.status === 'error' ? ' (needs a new sign-in)' : ''}
              <button type="button" className="btn compact danger" disabled={busy} onClick={async () => {
                try { await removeYoutube(a.label); take(await getFeedSources()) } catch (e) { fail(e, "Couldn't remove it") }
              }}>Remove</button>
            </span>
          ))}
          {!view.youtube.accounts.length && (
            <button type="button" className="btn compact" disabled={busy || !view.youtube.configured} onClick={async () => {
              try { const started = await startYoutubeAuth('youtube'); window.open(started.authUrl, '_blank', 'noopener'); setSignIn(started) } catch (e) { fail(e, "Couldn't start the sign-in") }
            }}>{view.youtube.configured ? 'Sign in to YouTube' : 'Set up Google sign-in first'}</button>
          )}
          {signIn && !view.youtube.accounts.length && (
            <div className="gcal-auth-note">
              <p>
                A Google sign-in tab opened. {alone ? 'Approve access there, then come back here' : 'Approve access there. The last page then won’t open: copy its address and paste it here'}. It needs YouTube Data API v3 enabled on the Google Cloud project.
                {' '}<button type="button" className="link-btn inline" onClick={async () => { if (await copyText(signIn.authUrl)) pushSuccess('Link copied') }}>Copy the sign-in link</button> to approve on another device.
              </p>
              <PasteBack kind="youtube" id={signIn.label} folded={alone} returns={signIn.returns} onAuthError={onAuthError} onDone={() => { setSignIn(null); load() }} />
            </div>
          )}
          <label className="feed-check">
            <Switch checked={s.youtube.likes} disabled={busy} label="Include channels you liked" onChange={(likes) => save({ youtube: { likes } })} />
            Channels you liked
          </label>
        </div>
      </SettingsRow>

      <SettingsRow
        id="feed-rss"
        title="RSS feeds"
        description="Short reads from blogs you follow, opened in the Feed's reader. One feed address a line."
        status={runLine(view.runs.rss)}
        control={<Switch checked={s.rss.on} disabled={busy} label="RSS feeds" onChange={(on) => save({ rss: { on } })} />}
      >
        <form className="feed-row-actions start" onSubmit={(e) => { e.preventDefault(); save({ rss: { feeds: lines(feeds) } }, 'Feeds saved') }}>
          <textarea className="s-input feed-taste short" rows={3} value={feeds} placeholder="https://simonwillison.net/atom/everything/" aria-label="RSS feed addresses" onChange={(e) => setFeeds(e.target.value)} />
          <button type="submit" className="btn compact" disabled={busy || sameList(lines(feeds), s.rss.feeds)}>Save</button>
        </form>
      </SettingsRow>

      <SettingsRow
        id="feed-trending"
        title="GitHub trending"
        description="At most one card a day: new repositories in your languages over a star floor, and only when there are some."
        status={runLine(view.runs.trending)}
        control={<Switch checked={s.trending.on} disabled={busy} label="GitHub trending" onChange={(on) => save({ trending: { on } })} />}
      >
        <form className="feed-row-actions start feed-trending-form" onSubmit={(e) => { e.preventDefault(); save({ trending: { languages: languages.split(',').map((l) => l.trim()).filter(Boolean), minStars: Number(minStars) } }, 'Saved') }}>
          <input className="s-input wide" value={languages} placeholder="TypeScript, Rust" aria-label="Languages" onChange={(e) => setLanguages(e.target.value)} />
          <input className="s-input feed-num" inputMode="numeric" value={minStars} aria-label="Minimum stars" onChange={(e) => setMinStars(e.target.value.replace(/\D/g, ''))} />
          <span className="muted">stars or more</span>
          <button type="submit" className="btn compact" disabled={busy || (languages === s.trending.languages.join(', ') && minStars === String(s.trending.minStars))}>Save</button>
        </form>
      </SettingsRow>

      <SettingsRow
        id="feed-newsletters"
        title="Newsletter digest"
        description="One card a day summing up the newsletters in your Gmail inbox, opening into the list. It reads and archives them; it never sends anything."
        status={view.gmail.connected ? runLine(view.runs.newsletters) : 'Connect a Gmail account first (Settings → Connections)'}
        control={<Switch checked={s.newsletters.on} disabled={busy} label="Newsletter digest" onChange={(on) => save({ newsletters: { on } })} />}
      >
        <div className="feed-row-actions start">
          <label className="feed-check">
            <Switch checked={s.newsletters.archive} disabled={busy} label="Archive them once shown" onChange={(archive) => save({ newsletters: { archive } })} />
            Archive them once shown
          </label>
          {!view.gmail.connected && <button type="button" className="btn compact" onClick={() => onNavigate('connections')}>Open Connections</button>}
        </div>
        <form className="feed-row-actions start" onSubmit={(e) => { e.preventDefault(); save({ newsletters: { query } }, 'Search saved') }}>
          <input className="s-input wide" value={query} maxLength={300} aria-label="Gmail search for newsletters" onChange={(e) => setQuery(e.target.value)} />
          <button type="submit" className="btn compact" disabled={busy || query.trim() === s.newsletters.query}>Save</button>
        </form>
      </SettingsRow>

      <SettingsRow
        id="feed-x"
        title="X"
        description="A few profiles you pick, read slowly through Totem's browser a few times a day. Read-only: nothing posts, likes or follows."
        status={x?.connected && view.runs.x ? `${runLine(view.runs.x)} · ${x.pagesLastHour}/${x.pageLimit ?? '–'} pages this hour` : xLine}
        control={<Switch checked={s.x.on} disabled={busy} label="X" onChange={(on) => save({ x: { on } })} />}
      >
        <form className="feed-row-actions start" onSubmit={(e) => { e.preventDefault(); save({ x: { profiles: handles(profiles) } }, 'Profiles saved') }}>
          <input className="s-input wide" value={profiles} placeholder="@theo @simonw" aria-label="X profiles" onChange={(e) => setProfiles(e.target.value)} />
          <button type="submit" className="btn compact" disabled={busy || sameList(handles(profiles).map((h) => h.replace(/^@/, '').toLowerCase()), s.x.profiles.map((h) => h.toLowerCase()))}>Save</button>
          {x?.connected && (
            <button type="button" className="btn compact danger" disabled={busy} onClick={async () => {
              try { take(await signOutX()); pushSuccess('Signed out of X') } catch (e) { fail(e, "Couldn't sign out") }
            }}>Sign out</button>
          )}
        </form>
      </SettingsRow>
    </SettingsSection>
  )
}
