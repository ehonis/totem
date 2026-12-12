// home/settings.ts — where Totem finds Home Assistant (Settings → Connections ›
// Home Assistant, or the environment). Read on every call, so a save applies
// without a restart.
//
// Unlike the other integration values these never go into the bridge's
// environment: every agent CLI Totem spawns inherits that environment, and the
// HA token must not leave the server process (docs/home-design.md invariant 2).
// The store keeps its values in a private object, and an HA_TOKEN that came from
// the real environment (.env) is taken out of process.env once read. The file is
// data/home-tokens.json, so the `data/*-tokens.json` rules cover it: Claude's
// file tools are denied it, and the change flow refuses a change that carries it.
import { createEnvBackedSettings } from '../ai/settings.ts'

export const HOME_SETTING_KEYS = Object.freeze([
  { name: 'HA_URL', label: 'Home Assistant URL', secret: false, group: 'home' },
  { name: 'HA_TOKEN', label: 'Long-lived access token', secret: true, group: 'home' },
  // Optional: which entities the Home tab's health and the alarm checks watch.
  // Unset, the first assist satellite and the speaker on its device are used.
  { name: 'HOME_SATELLITE_ENTITY', label: 'Voice satellite entity (optional)', secret: false, group: 'home' },
  { name: 'HOME_SPEAKER_ENTITY', label: 'Speaker entity (optional)', secret: false, group: 'home' },
  // The voice lane (home/voice/, docs/home.md § Voice): Home Assistant's conversation
  // agent calls /api/home/converse with HOME_VOICE_TOKEN, and Totem answers through
  // one direct model call to an OpenAI-compatible API (CLIProxy's).
  { name: 'HOME_VOICE_TOKEN', label: 'Voice token (Home Assistant sends it to /api/home/converse)', secret: true, group: 'home' },
  { name: 'HOME_VOICE_LLM_URL', label: 'Voice model API URL (OpenAI-compatible, e.g. CLIProxy\'s …/v1)', secret: false, group: 'home' },
  { name: 'HOME_VOICE_LLM_KEY', label: 'Voice model API key', secret: true, group: 'home' },
  { name: 'HOME_VOICE_MODEL', label: 'Voice model (default claude-haiku-5-5)', secret: false, group: 'home' },
  { name: 'HOME_VOICE_FALLBACK_MODEL', label: 'Backup voice models in order (optional, comma-separated, same API)', secret: false, group: 'home' },
  { name: 'HOME_WEATHER_ENTITY', label: 'Weather entity (optional; default the first weather.*)', secret: false, group: 'home' },
  { name: 'HOME_VOICE_TIMER_ENTITY', label: 'Timer helper the voice lane starts and cancels (optional; unset, timers go to the phone)', secret: false, group: 'home' },
  { name: 'HOME_VOICE_T3_ENVIRONMENT', label: 'T3 Code environment id voice starts threads in (optional; unset, the t3code connection\'s own machine)', secret: false, group: 'home' },
  // Alarms (home/alarms/, docs/home.md § Alarms).
  { name: 'HOME_MA_PLAYER_ENTITY', label: 'Music Assistant player for Spotify alarms (optional)', secret: false, group: 'home' },
  { name: 'HOME_ALARM_TONE_MEDIA', label: 'Alarm tone in HA\'s media folder (optional)', secret: false, group: 'home' },
  { name: 'HOME_BEDTIME_CHECK', label: 'Bedtime check time, HH:MM (optional)', secret: false, group: 'home' },
  // The backup ringer reaches the satellite over the ESPHome native API, not through HA.
  { name: 'HOME_SATELLITE_HOST', label: 'Satellite host name or address, for the backup ringer', secret: false, group: 'home' },
  { name: 'HOME_SATELLITE_KEY', label: 'Satellite API encryption key', secret: true, group: 'home' },
  { name: 'HOME_RINGER_URL', label: 'Totem\'s address as the satellite sees it (optional)', secret: false, group: 'home' },
])
const NAMES = new Set(HOME_SETTING_KEYS.map((k) => k.name))
// The secrets are taken out of the process environment; the rest are not secret.
const PRIVATE = ['HA_TOKEN', 'HOME_VOICE_TOKEN', 'HOME_VOICE_LLM_KEY', 'HOME_SATELLITE_KEY']
// Each secret that is sent somewhere goes only to the URL it was saved with.
const BOUND = [['HA_URL', 'HA_TOKEN'], ['HOME_VOICE_LLM_URL', 'HOME_VOICE_LLM_KEY']]
const EXAMPLE = { HA_URL: 'http://homeassistant.local:8123', HOME_VOICE_LLM_URL: 'http://cliproxy.local:8317/v1' }

export function createHomeSettings({ file, env = process.env, log = () => {} }: { file: string; env?: Record<string, string | undefined>; log?: (...args: any[]) => void }) {
  const own: Record<string, string> = {}
  for (const name of NAMES) if (env[name]) own[name] = env[name]
  for (const name of PRIVATE) delete env[name]
  const store = createEnvBackedSettings({ file, keys: HOME_SETTING_KEYS, env: own, log })
  const sourceOf = (name) => store.describe().find((k) => k.name === name)?.source || null
  const normUrl = (v) => String(v ?? '').trim().replace(/\/+$/, '')

  /**
   * A save from Settings. The token goes only to the URL it was saved with: a save
   * that moves HA_URL without a new HA_TOKEN clears the stored token, or the next
   * call would send it to the new address (anyone holding the bridge secret can
   * save). A token from the environment cannot be cleared here, so its URL cannot
   * be moved here either. The voice model's key and URL follow the same rule.
   * Returns `{ tokenCleared }`, plus `voiceKeyCleared: true` when that key went.
   */
  // One save at a time: two at once would each decide about the token from the same
  // old URL, and write the same temporary file.
  let saving: Promise<unknown> = Promise.resolve()
  function save(values = {}) {
    const next = saving.then(() => saveNow(values), () => saveNow(values))
    saving = next.catch(() => {})
    return next
  }

  async function saveNow(values) {
    const next = { ...values }
    const cleared = []
    for (const [urlKey, secretKey] of BOUND) {
      // A URL is an http(s) URL or nothing: what is saved is where the secret goes.
      if (Object.hasOwn(values, urlKey) && String(values[urlKey] ?? '').trim()) {
        let ok = false
        try { ok = /^https?:$/.test(new URL(String(values[urlKey]).trim()).protocol) } catch {}
        if (!ok) throw new Error(`${urlKey} must be an http:// or https:// URL, like ${EXAMPLE[urlKey]}`)
      }
      const urlMoves = Object.hasOwn(values, urlKey) && normUrl(values[urlKey]) !== normUrl(own[urlKey])
      const newSecret = Object.hasOwn(values, secretKey) && String(values[secretKey] ?? '').trim()
      if (urlMoves && !newSecret && own[secretKey]) {
        if (sourceOf(secretKey) === 'env') throw new Error(`${secretKey} is set in the server environment, so ${urlKey} must be changed there too`)
        next[secretKey] = null
        cleared.push(secretKey)
      }
    }
    await store.updateKeys(next)
    return { tokenCleared: cleared.includes('HA_TOKEN'), ...(cleared.includes('HOME_VOICE_LLM_KEY') ? { voiceKeyCleared: true } : {}) }
  }

  return {
    ...store,
    save,
    /** The current value of one setting (environment first, then the saved one). */
    get: (name) => (NAMES.has(name) ? own[name] || '' : ''),
    /** Whether a settings save names one of these keys. */
    owns: (name) => NAMES.has(name),
    /**
     * `env` with the secrets put back, for a secret scan that reads the environment
     * (the change flow's collectSecrets): an HA_TOKEN or voice secret from .env is
     * no longer in it.
     */
    scanEnv: (env = process.env) => {
      const out = { ...env }
      for (const name of PRIVATE) if (own[name]) out[name] = own[name]
      return out
    },
    /** On unless both the URL and the token are set. */
    configured: () => Boolean(String(own.HA_URL || '').trim() && String(own.HA_TOKEN || '').trim()),
  }
}
