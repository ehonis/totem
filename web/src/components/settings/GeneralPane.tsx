import React from 'react'
import { toRoute } from '../../router'
import { copyText } from '../../clipboard'
import { googleReturnCopy, publicUrlNote } from '../../connections/signin'
import { pushSuccess } from '../../toast'
import { DEFAULTS, setSetting, useSettings } from '../../settings'
import { IntegrationFieldRow, useIntegrations } from '../IntegrationsSettings'
import { SettingsPage, SettingsRow, SettingsSection, Switch } from './ui'

// Settings → General: where Totem opens, whether it polls, the address other
// devices reach it at, and which build is running.

// Only pages the router actually has (router.ts TAB_IDS / PRODUCTIVITY_APPS).
const PAGES: { group?: string; options: [string, string][] }[] = [
  { options: [['overview', 'Overview'], ['chat', 'Chat'], ['inbox', 'Inbox'], ['search', 'Search']] },
  { group: 'Productivity', options: [['productivity', 'Last app you used'], ['calendar', 'Calendar'], ['todos', 'Tasks'], ['habits', 'Habits'], ['lists', 'Lists']] },
  { group: 'More', options: [['totems', 'Totems'], ['dev', 'Dev'], ['fleet', 'Fleet'], ['brain', 'Brain']] },
]

export default function GeneralPane({ onAuthError }: { onAuthError: () => void }) {
  const s = useSettings()
  const { data, saving, save, error } = useIntegrations(onAuthError)
  const { version, date, commit } = __TOTEM_VERSION__
  const google = data?.googleRedirect
  const googleCopy = google && googleReturnCopy(google)
  // A page that has since gone still opens somewhere (router.ts): show that one.
  const landing = [s.landingTab, toRoute(s.landingTab).tab].find((id) => PAGES.some((g) => g.options.some(([o]) => o === id))) ?? 'overview'
  return (
    <SettingsPage>
      <SettingsSection title="Startup">
        <SettingsRow
          id="landing-tab"
          title="Open on"
          description="The page Totem shows when you open it fresh on this device."
          onReset={s.landingTab !== DEFAULTS.landingTab ? () => setSetting('landingTab', DEFAULTS.landingTab) : undefined}
          control={
            <select className="model-select" aria-label="Open on" value={landing} onChange={(e) => setSetting('landingTab', e.target.value)}>
              {PAGES.map((g) => {
                const opts = g.options.map(([id, label]) => <option key={id} value={id}>{label}</option>)
                return g.group ? <optgroup key={g.group} label={g.group}>{opts}</optgroup> : opts
              })}
            </select>
          }
        />
        <SettingsRow
          id="auto-refresh"
          title="Keep pages live"
          description="Refresh open pages like Usage in the background. Off saves battery; pages still load fresh when you open them."
          onReset={s.autoRefresh !== DEFAULTS.autoRefresh ? () => setSetting('autoRefresh', DEFAULTS.autoRefresh) : undefined}
          control={<Switch label="Keep pages live" checked={s.autoRefresh} onChange={(v) => setSetting('autoRefresh', v)} />}
        />
      </SettingsSection>

      <SettingsSection id="server" title="This server" description="Shared by every device that signs in to this Totem.">
        {data ? (
          <IntegrationFieldRow
            id="public-url"
            field={data.publicUrl}
            placeholder="https://totem.example.com"
            description="The address you open Totem at from other devices. Setup links are built from it."
            note={publicUrlNote(data)}
            saving={saving}
            onSave={(v) => save({ [data.publicUrl.name]: v })}
          />
        ) : <p className={error ? 's-error' : 'muted'}>{error || 'Loading…'}</p>}
        {google && googleCopy && (
          <SettingsRow
            id="google-return"
            title="Google sign-ins finish by themselves"
            description="Google sends you back to the public URL, so there is no address to paste. Calendar, Gmail, Drive and YouTube."
            status={googleCopy.note}
            control={
              <Switch
                label="Google sign-ins finish by themselves"
                checked={google.on}
                disabled={saving || google.field.source === 'env' || (!googleCopy.ready && !google.on)}
                onChange={(on) => void save({ [google.field.name]: on ? 'true' : null })}
              />
            }
          >
            {googleCopy.ready && (
              <ul className="s-addresses">
                {google.addresses.map((a) => (
                  <li key={a}><code>{a}</code><button type="button" className="btn compact" aria-label={`Copy ${a}`} onClick={async () => { if (await copyText(a)) pushSuccess('Address copied') }}>Copy</button></li>
                ))}
              </ul>
            )}
          </SettingsRow>
        )}
      </SettingsSection>

      <SettingsSection id="about" title="About">
        <SettingsRow
          title="Version"
          description={`Built ${date}${commit ? ` from ${commit}` : ''}. It goes up by one with every change merged to main.`}
          control={<span className="muted">Totem {version}</span>}
        />
      </SettingsSection>
    </SettingsPage>
  )
}
