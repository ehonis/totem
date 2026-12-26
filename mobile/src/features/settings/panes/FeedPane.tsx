// Settings → Feed (web components/settings/FeedPane.tsx): whether the Feed is on,
// refreshes a day (a change applies from the next 4:00 AM, never today), the taste
// profile the Curator rewrites weekly, and the saved prompts shown as chips.
import React, { useCallback, useEffect, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { ApiError, AuthError } from '../../../lib/api'
import {
  addFeedPrompt, feedSettingsSaved, getFeedProfile, getFeedPrompts, getFeedSettings, removeFeedPrompt, saveFeedProfile, saveFeedSettings,
} from '../../../lib/feed/api'
import { getTasteSettings, saveTasteSettings } from '../../../lib/feed/api'
import { DEFAULT_MIX, MIX_OPTIONS, isMix } from '../../../lib/feed/deck'
import { pendingNote } from '../../../lib/feed/model'
import type { FeedProfile, FeedPrompt, FeedSettings } from '../../../lib/feed/types'
import { pushError, pushSuccess } from '../../../lib/toast'
import { colors, fonts, radius } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn, Input } from '../../../ui/kit'
import { success, tap } from '../../../ui/haptics'
import { navigateTo } from '../../../shell/nav'
import { Loading, Picker, Row, Section, Switch } from '../ui'
import FeedSourcesSection from './FeedSourcesSection'

const MAX_REFRESHES = 20

export default function FeedPane() {
  const [settings, setSettings] = useState<FeedSettings | null>(null)
  const [profile, setProfile] = useState<FeedProfile | null>(null)
  const [draft, setDraft] = useState('')
  const [prompts, setPrompts] = useState<FeedPrompt[]>([])
  const [newPrompt, setNewPrompt] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [taste, setTaste] = useState<boolean | null>(null)
  const [tasteError, setTasteError] = useState(false)

  const fail = useCallback((e: any, what: string) => {
    if (!(e instanceof AuthError)) pushError(`${what}: ${e instanceof ApiError ? e.message : String(e?.message || e)}`)
  }, [])

  useEffect(() => {
    Promise.all([getFeedSettings(), getFeedProfile(), getFeedPrompts()])
      .then(([s, p, list]) => { setSettings(s); setProfile(p); setDraft(p.text); setPrompts(list.prompts) })
      .catch((e) => { if (!(e instanceof AuthError)) setError(e instanceof ApiError ? e.message : String(e)) })
    loadTaste()
  }, [])

  function loadTaste() {
    setTasteError(false)
    getTasteSettings().then((t) => setTaste(t.enabled), (e) => { if (!(e instanceof AuthError)) setTasteError(true) })
  }

  async function save(patch: Partial<Pick<FeedSettings, 'enabled' | 'refreshesPerDay' | 'mix'>>) {
    tap()
    setBusy(true)
    try {
      setSettings(await saveFeedSettings(patch))
      feedSettingsSaved()
    } catch (e) { fail(e, "Couldn't save") } finally { setBusy(false) }
  }

  if (!settings || !profile) return <Section title="Feed"><Loading error={error} /></Section>

  const planned = settings.pending ? settings.pending.perDay : settings.refreshesPerDay
  const mix = MIX_OPTIONS.find((m) => m.id === settings.mix) || MIX_OPTIONS.find((m) => m.id === DEFAULT_MIX)!
  const profileLine = profile.at
    ? `${profile.by === 'curator' ? 'Rewritten by the Curator' : 'Edited by you'} ${new Date(profile.at).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
    : 'Empty until the Curator writes it, or you do.'

  return (
    <>
      <Section title="Feed" description="A short deck of facts, games and a few stories that ends, with a new one every day at 4:00 AM.">
        <Row
          id="feed-enabled"
          title="Show the Feed"
          description="Adds Feed to the Overview's apps. Off until you turn it on."
          control={<Switch value={settings.enabled} disabled={busy} label="Show the Feed" onChange={(enabled) => void save({ enabled })} />}
        />
        <Row
          id="feed-mix"
          title="What the deck is made of"
          description="How much of each day's deck is facts and games, and how much is news. A change applies to the next deck dealt."
          status={mix.note}
          control={<Picker label="What the deck is made of" value={mix.id} disabled={busy} options={MIX_OPTIONS.map((m) => ({ value: m.id, label: m.label }))} onChange={(id) => { if (id !== mix.id && isMix(id)) void save({ mix: id }) }} />}
        />
        <Row
          id="feed-refreshes"
          title="Refreshes a day"
          description="Each refresh or prompt brings about 10 new cards. A change applies from tomorrow; unused ones never roll over."
          status={pendingNote(settings.pending) || `${settings.refreshesPerDay} today`}
          control={(
            <View style={st.stepper}>
              <Btn title="−" compact disabled={busy || planned <= 0} onPress={() => void save({ refreshesPerDay: planned - 1 })} />
              <T size={15} weight={600} style={st.count} accessibilityLiveRegion="polite">{planned}</T>
              <Btn title="+" compact disabled={busy || planned >= MAX_REFRESHES} onPress={() => void save({ refreshesPerDay: planned + 1 })} />
            </View>
          )}
        />
        <Row
          id="feed-curator"
          title="Feed Curator"
          description="A totem that picks and summarises the 4:00 AM edition and rewrites the taste profile weekly. Off until you turn it on. It and the prompt box run only on a Claude account."
          onPress={() => navigateTo('totems')}
          chevron
        />
        <Row
          id="feed-wrapped"
          title="Weekly Wrapped"
          description="A totem that wraps your week as slides on Sunday evening, once three parts have enough to show, ending on suggestions you accept or not. Off until you turn it on. A wrap from the Feed's chips is free any time."
          onPress={() => navigateTo('totems')}
          chevron
        />
        {tasteError ? (
          <Row
            id="feed-taste-training"
            title="Taste training"
            description="Couldn't load this setting. Tap to try again."
            onPress={loadTaste}
          />
        ) : null}
        {taste !== null && !tasteError ? (
          <Row
            id="feed-taste-training"
            title="Taste training"
            description="One or two design and writing cards an edition, made by the Feed Curator (turn it on too). Weekly, a skill edit from your answers waits in the Inbox for you to approve. Messages, and notes you write about them, stay on this machine."
            control={<Switch value={taste} disabled={busy} label="Taste training" onChange={async (enabled) => {
              tap()
              setBusy(true)
              try { setTaste((await saveTasteSettings(enabled)).enabled) } catch (e) { fail(e, "Couldn't save") } finally { setBusy(false) }
            }} />}
          />
        ) : null}
      </Section>

      <FeedSourcesSection feedOn={settings.enabled} />

      <Section id="feed-taste" title="Taste profile" description="What the Curator knows you like, in plain words. The Curator reads it every run.">
        <Row title="Profile" description={profileLine} stacked>
          <TextInput
            style={st.taste}
            multiline
            maxLength={4000}
            value={draft}
            onChangeText={setDraft}
            placeholder="e.g. Short takes on AI tooling and agent work; climbing; good news. Skip celebrity and sports."
            placeholderTextColor={colors.muted}
            keyboardAppearance="dark"
            accessibilityLabel="Taste profile"
          />
          <View style={st.actions}>
            <Btn
              title="Save"
              kind="primary"
              compact
              disabled={busy || draft.trim() === profile.text}
              onPress={async () => {
                setBusy(true)
                try { const p = await saveFeedProfile(draft); setProfile(p); setDraft(p.text); success(); pushSuccess('Taste profile saved') } catch (e) { fail(e, "Couldn't save it") } finally { setBusy(false) }
              }}
            />
          </View>
        </Row>
      </Section>

      <Section id="feed-prompts" title="Saved prompts" description="Chips under the Feed's prompt box. Each one costs a refresh when tapped.">
        {prompts.map((p) => (
          <Row
            key={p.id}
            title={p.text}
            control={<Btn title="Remove" compact kind="danger" onPress={async () => { try { setPrompts((await removeFeedPrompt(p.id)).prompts) } catch (e) { fail(e, "Couldn't remove it") } }} />}
          />
        ))}
        <Row title="Add a prompt" description={prompts.length ? undefined : 'None saved yet.'} stacked>
          <View style={st.add}>
            <Input
              style={{ flex: 1 }}
              value={newPrompt}
              maxLength={120}
              placeholder="AI news this week"
              onChangeText={setNewPrompt}
              returnKeyType="done"
              accessibilityLabel="New saved prompt"
              onSubmitEditing={async () => {
                const text = newPrompt.trim()
                if (!text) return
                try { setPrompts((await addFeedPrompt(text)).prompts); setNewPrompt('') } catch (e) { fail(e, "Couldn't add it") }
              }}
            />
            <Btn
              title="Add"
              compact
              disabled={!newPrompt.trim()}
              onPress={async () => {
                const text = newPrompt.trim()
                try { setPrompts((await addFeedPrompt(text)).prompts); setNewPrompt('') } catch (e) { fail(e, "Couldn't add it") }
              }}
            />
          </View>
        </Row>
      </Section>
    </>
  )
}

const st = StyleSheet.create({
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  count: { minWidth: 22, textAlign: 'center', fontVariant: ['tabular-nums'] },
  taste: {
    minHeight: 130, color: colors.text, fontSize: 15, lineHeight: 21, fontFamily: fonts[400],
    backgroundColor: colors.bg3, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line,
    paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, textAlignVertical: 'top', marginTop: 8,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 8 },
  add: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
})
