// Settings → Feed › Sources, the app's copy of web components/settings/FeedSourcesSection.tsx:
// each source behind its own switch (all off on a fresh install), whether the news pushes
// become cards, and the one optional push. X is signed in from a chat's browser, never here.
import React, { useCallback, useEffect, useState } from 'react'
import { AppState, StyleSheet, TextInput, View } from 'react-native'
import { ApiError, AuthError } from '../../../lib/api'
import { finishesAlone } from '../../../lib/connections/signin'
import { getFeedSources, removeYoutube, saveFeedSources, signOutX, startYoutubeAuth, type YoutubeAuthStart } from '../../../lib/feed/sourcesApi'
import type { FeedSourceRun, FeedSourcesView } from '../../../lib/feed/types'
import { newsToFeedStatus } from '../../../lib/feed/model'
import { pushError, pushSuccess } from '../../../lib/toast'
import { colors, fonts, radius } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn, Input } from '../../../ui/kit'
import { SignInHelper } from '../connections/shared'
import { openPane } from '../open'
import { Loading, Row, Section, Switch } from '../ui'

const ago = (ms: number) => {
  const min = Math.round((Date.now() - ms) / 60_000)
  if (min < 2) return 'just now'
  if (min < 90) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 36 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

const runLine = (run?: FeedSourceRun) => (!run ? null : run.ok ? `Read ${ago(run.lastAt)} · ${run.added} new` : `Last read failed ${ago(run.lastAt)}: ${run.error || 'unknown error'}`)

/** Feed addresses: one a line (a comma can be part of a URL). */
const lines = (text: string) => text.split(/\s+/).map((s) => s.trim()).filter(Boolean)
/** X profiles: spaces or commas between them. */
const handles = (text: string) => text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i])

export default function FeedSourcesSection({ feedOn }: { feedOn?: boolean }) {
  const [view, setView] = useState<FeedSourcesView | null>(null)
  const [loadError, setLoadError] = useState('')
  const [signIn, setSignIn] = useState<YoutubeAuthStart | null>(null)
  const [busy, setBusy] = useState(false)
  const [feeds, setFeeds] = useState('')
  const [languages, setLanguages] = useState('')
  const [minStars, setMinStars] = useState('')
  const [query, setQuery] = useState('')
  const [profiles, setProfiles] = useState('')

  const take = useCallback((v: FeedSourcesView) => {
    setView(v)
    setFeeds(v.sources.rss.feeds.join('\n'))
    setLanguages(v.sources.trending.languages.join(', '))
    setMinStars(String(v.sources.trending.minStars))
    setQuery(v.sources.newsletters.query)
    setProfiles(v.sources.x.profiles.map((p) => `@${p}`).join(' '))
  }, [])

  const fail = useCallback((e: any, what: string) => {
    if (!(e instanceof AuthError)) pushError(`${what}: ${e instanceof ApiError ? e.message : String(e?.message || e)}`)
  }, [])

  const load = useCallback(() => {
    setLoadError('')
    getFeedSources().then(take).catch((e) => { if (!(e instanceof AuthError)) setLoadError(e instanceof ApiError ? e.message : String(e?.message || e)) })
  }, [take])
  useEffect(load, [load])
  // Back from Safari: only a finished sign-in redraws, so nothing typed here is lost.
  useEffect(() => {
    if (!signIn) return
    const back = AppState.addEventListener('change', async (state) => {
      if (state !== 'active') return
      const v = await getFeedSources().catch(() => null)
      if (v?.youtube.accounts.length) { take(v); setSignIn(null) }
    })
    return () => back.remove()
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
      <Section id="feed-sources" title="Sources" description={description}>
        {loadError
          ? <Row title="Couldn't load the sources" description={loadError} control={<Btn title="Retry" compact onPress={load} />} />
          : <Loading />}
      </Section>
    )
  }
  const s = view.sources
  const x = view.x
  const xLine = !x ? 'This Totem has no browser to read X with.'
    : x.connected ? `Signed in${x.signedInAt ? ` since ${new Date(x.signedInAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''} · ${x.pagesLastHour}/${x.pageLimit ?? '–'} pages this hour`
      : x.state === 'signed-out' ? 'X signed Totem out. Ask any chat to “sign in to X for the Feed” to sign in again.'
        : x.state === 'unavailable' ? 'This Totem has no browser to read X with.'
          : 'Not signed in. Ask any chat to “sign in to X for the Feed”: you sign in in its browser panel yourself.'

  return (
    <Section id="feed-sources" title="Sources" description={description}>
      {loadError ? (
        <Row
          title="Couldn't refresh the sources"
          description={`${loadError} What is shown may be out of date.`}
          control={<Btn title="Retry" compact onPress={load} />}
        />
      ) : null}
      <Row
        id="feed-news"
        title="News pushes become cards"
        description="With the Feed on, world news, good news, Theo and Hacker News arrive as cards instead of pushes. Releases, CI and quota still push."
        status={newsToFeedStatus(feedOn ?? view.news.feedOn, view.news)}
        control={<Switch value={view.news.on} disabled={busy} label="News pushes become cards" onChange={(on) => void save({ newsToFeed: on })} />}
      />
      <Row
        id="feed-edition-push"
        title="Edition ready"
        description="One push when the 4:00 AM edition is built. Nothing else in the Feed pushes."
        control={<Switch value={s.editionPush} disabled={busy} label="Edition ready push" onChange={(on) => void save({ editionPush: on })} />}
      />

      <Row
        id="feed-youtube"
        title="YouTube"
        description="New videos from your subscriptions and the channels you liked, summarised from their transcripts. Its own read-only YouTube sign-in."
        status={runLine(view.runs.youtube) || (view.youtube.accounts.length ? null : 'Not signed in')}
        control={<Switch value={s.youtube.on} disabled={busy} label="YouTube" onChange={(on) => void save({ youtube: { on } })} />}
      />
      {view.youtube.accounts.map((a) => (
        <Row
          key={a.label}
          title={a.channel || a.label}
          description={a.status === 'error' ? 'Needs a new sign-in' : 'YouTube account'}
          control={<Btn title="Remove" compact kind="danger" disabled={busy} onPress={async () => {
            try { await removeYoutube(a.label); take(await getFeedSources()) } catch (e) { fail(e, "Couldn't remove it") }
          }} />}
        />
      ))}
      {!view.youtube.accounts.length && (
        <Row
          title={view.youtube.configured ? 'Sign in to YouTube' : 'Set up Google sign-in first'}
          description="Google's sign-in, in Safari."
          control={<Btn title="Sign in" compact disabled={busy || !view.youtube.configured} onPress={async () => {
            try { setSignIn(await startYoutubeAuth('youtube')) } catch (e) { fail(e, "Couldn't start the sign-in") }
          }} />}
        />
      )}
      {signIn && !view.youtube.accounts.length ? (
        <Row title="Finish the YouTube sign-in" description="It needs YouTube Data API v3 enabled on the Google Cloud project." stacked>
          <SignInHelper
            key={signIn.authUrl}
            name="YouTube"
            kind="youtube"
            target={signIn.label}
            authUrl={signIn.authUrl}
            alone={finishesAlone(signIn)}
            onDone={() => { setSignIn(null); load() }}
            onCancel={() => setSignIn(null)}
          />
        </Row>
      ) : null}
      <Row
        title="Channels you liked"
        description="Include channels whose videos you liked, as well as your subscriptions."
        control={<Switch value={s.youtube.likes} disabled={busy} label="Include channels you liked" onChange={(likes) => void save({ youtube: { likes } })} />}
      />

      <Row
        id="feed-rss"
        title="RSS feeds"
        description="Short reads from blogs you follow, opened in the Feed's reader. One feed address a line."
        status={runLine(view.runs.rss)}
        control={<Switch value={s.rss.on} disabled={busy} label="RSS feeds" onChange={(on) => void save({ rss: { on } })} />}
      />
      <Row title="Feed addresses" stacked>
        <TextInput
          style={st.area}
          multiline
          value={feeds}
          onChangeText={setFeeds}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://simonwillison.net/atom/everything/"
          placeholderTextColor={colors.muted}
          keyboardAppearance="dark"
          accessibilityLabel="RSS feed addresses"
        />
        <View style={st.actions}>
          <Btn title="Save" compact kind="primary" disabled={busy || sameList(lines(feeds), s.rss.feeds)} onPress={() => void save({ rss: { feeds: lines(feeds) } }, 'Feeds saved')} />
        </View>
      </Row>

      <Row
        id="feed-trending"
        title="GitHub trending"
        description="At most one card a day: new repositories in your languages over a star floor, and only when there are some."
        status={runLine(view.runs.trending)}
        control={<Switch value={s.trending.on} disabled={busy} label="GitHub trending" onChange={(on) => void save({ trending: { on } })} />}
      />
      <Row title="Languages and stars" stacked>
        <View style={st.line}>
          <Input style={{ flex: 1 }} value={languages} placeholder="TypeScript, Rust" autoCapitalize="none" onChangeText={setLanguages} accessibilityLabel="Languages" />
          <Input style={st.num} value={minStars} keyboardType="number-pad" onChangeText={(t) => setMinStars(t.replace(/\D/g, ''))} accessibilityLabel="Minimum stars" />
          <T size={13} color={colors.muted}>stars+</T>
        </View>
        <View style={st.actions}>
          <Btn title="Save" compact kind="primary" disabled={busy || (languages === s.trending.languages.join(', ') && minStars === String(s.trending.minStars))} onPress={() => void save({ trending: { languages: languages.split(',').map((l) => l.trim()).filter(Boolean), minStars: Number(minStars) } }, 'Saved')} />
        </View>
      </Row>

      <Row
        id="feed-newsletters"
        title="Newsletter digest"
        description="One card a day summing up the newsletters in your Gmail inbox, opening into the list. It reads and archives them; it never sends anything."
        status={view.gmail.connected ? runLine(view.runs.newsletters) : 'Connect a Gmail account first (Settings → Connections)'}
        control={<Switch value={s.newsletters.on} disabled={busy} label="Newsletter digest" onChange={(on) => void save({ newsletters: { on } })} />}
        onPress={view.gmail.connected ? undefined : () => openPane('connections')}
        chevron={!view.gmail.connected}
      />
      <Row
        title="Archive them once shown"
        control={<Switch value={s.newsletters.archive} disabled={busy} label="Archive them once shown" onChange={(archive) => void save({ newsletters: { archive } })} />}
      />
      <Row title="Gmail search" stacked>
        <Input value={query} maxLength={300} autoCapitalize="none" autoCorrect={false} onChangeText={setQuery} accessibilityLabel="Gmail search for newsletters" />
        <View style={st.actions}>
          <Btn title="Save" compact kind="primary" disabled={busy || query.trim() === s.newsletters.query} onPress={() => void save({ newsletters: { query } }, 'Search saved')} />
        </View>
      </Row>

      <Row
        id="feed-x"
        title="X"
        description="A few profiles you pick, read slowly through Totem's browser a few times a day. Read-only: nothing posts, likes or follows."
        status={x?.connected && view.runs.x ? `${runLine(view.runs.x)} · ${x.pagesLastHour}/${x.pageLimit ?? '–'} pages this hour` : xLine}
        control={<Switch value={s.x.on} disabled={busy} label="X" onChange={(on) => void save({ x: { on } })} />}
      />
      <Row title="Profiles" stacked>
        <Input value={profiles} placeholder="@theo @simonw" autoCapitalize="none" autoCorrect={false} onChangeText={setProfiles} accessibilityLabel="X profiles" />
        <View style={st.actions}>
          {x?.connected && (
            <Btn title="Sign out" compact kind="danger" disabled={busy} onPress={async () => {
              try { take(await signOutX()); pushSuccess('Signed out of X') } catch (e) { fail(e, "Couldn't sign out") }
            }} />
          )}
          <Btn title="Save" compact kind="primary" disabled={busy || sameList(handles(profiles).map((h) => h.replace(/^@/, '').toLowerCase()), s.x.profiles.map((h) => h.toLowerCase()))} onPress={() => void save({ x: { profiles: handles(profiles) } }, 'Profiles saved')} />
        </View>
      </Row>
    </Section>
  )
}

const st = StyleSheet.create({
  area: {
    minHeight: 84, color: colors.text, fontSize: 14, lineHeight: 20, fontFamily: fonts[400],
    backgroundColor: colors.bg3, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line,
    paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, textAlignVertical: 'top', marginTop: 8,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  num: { width: 84 },
})
