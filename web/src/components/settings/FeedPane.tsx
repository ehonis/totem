import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError } from '../../api'
import {
  FEED_SETTINGS_SAVED, addFeedPrompt, getFeedProfile, getFeedPrompts, getFeedSettings, removeFeedPrompt, saveFeedProfile, saveFeedSettings,
} from '../../feed/api'
import { getTasteSettings, saveTasteSettings } from '../../feed/api'
import { DEFAULT_MIX, MIX_OPTIONS, isMix } from '../../feed/deck'
import { pendingNote } from '../../feed/model'
import type { FeedProfile, FeedPrompt, FeedSettings } from '../../feed/types'
import { pushError, pushSuccess } from '../../toast'
import { SettingsLoading, SettingsPage, SettingsRow, SettingsSection, Switch } from './ui'
import FeedSourcesSection from './FeedSourcesSection'

// Settings → Feed (docs/feed.md): whether the Feed is on, how many refreshes a day
// (a change applies from the next 4:00 AM, never today), the taste profile the
// Curator rewrites weekly, and the saved prompts the page shows as chips.

const MAX_REFRESHES = 20

export default function FeedPane({ onAuthError, onNavigate }: { onAuthError: () => void; onNavigate: (id: string, hash?: string | null) => void }) {
  const [settings, setSettings] = useState<FeedSettings | null>(null)
  const [profile, setProfile] = useState<FeedProfile | null>(null)
  const [draft, setDraft] = useState('')
  const [prompts, setPrompts] = useState<FeedPrompt[]>([])
  const [newPrompt, setNewPrompt] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [taste, setTaste] = useState<boolean | null>(null)
  const [tasteError, setTasteError] = useState(false)
  const authError = useRef(onAuthError)
  authError.current = onAuthError

  const fail = useCallback((e: any, what: string) => {
    if (e instanceof AuthError) authError.current()
    else pushError(`${what}: ${e?.message || e}`)
  }, [])

  useEffect(() => {
    Promise.all([getFeedSettings(), getFeedProfile(), getFeedPrompts()])
      .then(([s, p, list]) => { setSettings(s); setProfile(p); setDraft(p.text); setPrompts(list.prompts) })
      .catch((e) => { if (e instanceof AuthError) authError.current(); else setError(e?.message || String(e)) })
    loadTaste()
  }, [])

  function loadTaste() {
    setTasteError(false)
    getTasteSettings().then((t) => setTaste(t.enabled), (e) => { if (e instanceof AuthError) authError.current(); else setTasteError(true) })
  }

  async function save(patch: Partial<Pick<FeedSettings, 'enabled' | 'refreshesPerDay' | 'mix'>>) {
    setBusy(true)
    try {
      setSettings(await saveFeedSettings(patch))
      window.dispatchEvent(new Event(FEED_SETTINGS_SAVED))
    } catch (e) { fail(e, "Couldn't save") } finally { setBusy(false) }
  }

  if (!settings || !profile) return <SettingsLoading error={error} />

  // What tomorrow will be: the pending number if one waits, else today's.
  const planned = settings.pending ? settings.pending.perDay : settings.refreshesPerDay
  const stepper = (
    <div className="feed-stepper">
      <button type="button" className="btn compact" aria-label="Fewer refreshes" disabled={busy || planned <= 0} onClick={() => save({ refreshesPerDay: planned - 1 })}>−</button>
      <span aria-live="polite">{planned}</span>
      <button type="button" className="btn compact" aria-label="More refreshes" disabled={busy || planned >= MAX_REFRESHES} onClick={() => save({ refreshesPerDay: planned + 1 })}>+</button>
    </div>
  )
  const mix = MIX_OPTIONS.find((m) => m.id === settings.mix) || MIX_OPTIONS.find((m) => m.id === DEFAULT_MIX)!
  const profileLine = profile.at
    ? `${profile.by === 'curator' ? 'Rewritten by the Curator' : 'Edited by you'} ${new Date(profile.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
    : 'Empty until the Curator writes it, or you do.'

  return (
    <SettingsPage>
      <SettingsSection title="Feed" description="A short deck of facts, games and a few stories that ends, with a new one every day at 4:00 AM.">
        <SettingsRow
          id="feed-enabled"
          title="Show the Feed"
          description="Puts Feed under More in the sidebar and in the iPhone's Overview. Off until you turn it on."
          control={<Switch checked={settings.enabled} disabled={busy} label="Show the Feed" onChange={(enabled) => save({ enabled })} />}
        />
        <SettingsRow
          id="feed-mix"
          title="What the deck is made of"
          description="How much of each day's deck is facts and games, and how much is news. A change applies to the next deck dealt."
          status={mix.note}
          control={(
            <select className="model-select" aria-label="What the deck is made of" value={mix.id} disabled={busy} onChange={(e) => { if (isMix(e.target.value)) save({ mix: e.target.value }) }}>
              {MIX_OPTIONS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          )}
        />
        <SettingsRow
          id="feed-refreshes"
          title="Refreshes a day"
          description="Each refresh or prompt brings about 10 new cards. A change applies from tomorrow; unused ones never roll over."
          status={pendingNote(settings.pending) || `${settings.refreshesPerDay} today`}
          control={stepper}
        />
        <SettingsRow
          id="feed-curator"
          title="Feed Curator"
          description="A totem that picks and summarises the 4:00 AM edition and rewrites the taste profile weekly. Off until you turn it on. It and the prompt box run only on a Claude account."
          control={<button type="button" className="btn compact" onClick={() => onNavigate('totems')}>Open Totems</button>}
        />
        <SettingsRow
          id="feed-wrapped"
          title="Weekly Wrapped"
          description="A totem that wraps your week as slides on Sunday evening, once three parts have enough to show, ending on suggestions you accept or not. Off until you turn it on. A wrap from the Feed's chips is free any time."
          control={<button type="button" className="btn compact" onClick={() => onNavigate('totems')}>Open Totems</button>}
        />
        {(taste !== null || tasteError) && (
          <SettingsRow
            id="feed-taste-training"
            title="Taste training"
            description="One or two design and writing cards an edition, made by the Feed Curator (turn it on too). Weekly, a skill edit from your answers waits in the Inbox for you to approve. Messages, and notes you write about them, stay on this machine."
            control={tasteError || taste === null ? <button type="button" className="btn compact" onClick={loadTaste}>Couldn't load · Retry</button> : <Switch checked={taste} disabled={busy} label="Taste training" onChange={async (enabled) => {
              setBusy(true)
              try { setTaste((await saveTasteSettings(enabled)).enabled) } catch (e) { fail(e, "Couldn't save") } finally { setBusy(false) }
            }} />}
          />
        )}
      </SettingsSection>

      <FeedSourcesSection onAuthError={onAuthError} onNavigate={onNavigate} feedOn={settings.enabled} />

      <SettingsSection id="feed-taste" title="Taste profile" description="What the Curator knows you like, in plain words. Edit it as you like; the Curator reads it every run.">
        <SettingsRow title="Profile" description={profileLine} stack>
          <textarea
            className="s-input feed-taste"
            rows={7}
            maxLength={4000}
            value={draft}
            placeholder="e.g. Short takes on AI tooling and agent work; climbing; good news. Skip celebrity and sports."
            aria-label="Taste profile"
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="feed-row-actions">
            <button
              type="button"
              className="btn compact primary"
              disabled={busy || draft.trim() === profile.text}
              onClick={async () => {
                setBusy(true)
                try { const p = await saveFeedProfile(draft); setProfile(p); setDraft(p.text); pushSuccess('Taste profile saved') } catch (e) { fail(e, "Couldn't save it") } finally { setBusy(false) }
              }}
            >Save</button>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection id="feed-prompts" title="Saved prompts" description="Chips under the Feed's prompt box. Each one costs a refresh when tapped.">
        {prompts.map((p) => (
          <SettingsRow
            key={p.id}
            title={p.text}
            control={(
              <button type="button" className="btn compact danger" aria-label={`Remove ${p.text}`} onClick={async () => {
                try { setPrompts((await removeFeedPrompt(p.id)).prompts) } catch (e) { fail(e, "Couldn't remove it") }
              }}>Remove</button>
            )}
          />
        ))}
        <SettingsRow title="Add a prompt" description={prompts.length ? undefined : 'None saved yet.'} stack>
          <form
            className="feed-row-actions"
            onSubmit={async (e) => {
              e.preventDefault()
              const text = newPrompt.trim()
              if (!text) return
              try { setPrompts((await addFeedPrompt(text)).prompts); setNewPrompt('') } catch (err) { fail(err, "Couldn't add it") }
            }}
          >
            <input className="s-input wide" value={newPrompt} maxLength={120} placeholder="AI news this week" aria-label="New saved prompt" onChange={(e) => setNewPrompt(e.target.value)} />
            <button type="submit" className="btn compact" disabled={!newPrompt.trim()}>Add</button>
          </form>
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  )
}
