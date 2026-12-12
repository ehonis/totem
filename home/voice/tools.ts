// home/voice/tools.ts — the voice lane's narrow tools (docs/home.md § Voice).
//
// Each one reuses a service Totem already has, in-process: Home Assistant through
// the home service and its allowlist (home/allowlist.ts; nothing here calls HA's
// client directly), the calendar the dashboard reads, the task service, the
// notification queue, the keyword search over memory, and the Dev tab's sources for
// T3 Code and pull-request status. No new way around a rule: a refused service call
// is refused here too, and audited by the service.
//
// Every tool answers a short JSON object the model reads back; an error is
// `{ error }` with a scrubbed message, never a throw, so one failed tool does not
// cost the whole answer.
import { addDays, todayKey } from '../../goals/periods.ts'
import { zonedToUtc } from '../../jobs/schedule.ts'
import { BROWN_NOISE_OFF, SLEEP_SOUNDS, sleepSoundOf } from '../brown-noise.ts'

// What the voice lane can switch, as the prompt lists it (names to ids). Voice
// controls are narrower than an agent's (docs/home.md → Voice): these services, with
// these data fields, on named entities of the call's own domain. Timers are set_timer
// and cancel_timer, on the configured helper only. No announce, tts, automation,
// input_*, button or timer here.
export const VOICE_CONTROL = Object.freeze({
  light: { turn_on: ['brightness_pct', 'brightness', 'color_temp_kelvin', 'rgb_color', 'color_name', 'transition'], turn_off: ['transition'], toggle: [] },
  switch: { turn_on: [], turn_off: [], toggle: [] },
  scene: { turn_on: ['transition'] },
  script: { turn_on: [] },
  media_player: {
    media_play: [], media_pause: [], media_stop: [], media_play_pause: [], media_next_track: [], media_previous_track: [],
    volume_set: ['volume_level'], volume_up: [], volume_down: [], volume_mute: ['is_volume_muted'],
  },
})
export const CONTROL_DOMAINS = ['light', 'switch', 'scene', 'script', 'media_player']
// The satellite's own parts the lane never lists or switches: its LED ring is a light and
// its mute is a switch, and "turn on the lights" must not light the ring (home.satelliteParts).
export const SATELLITE_PART_DOMAINS = ['light', 'switch']
export const MEDIA_KINDS = ['artist', 'playlist', 'track', 'album']
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/
const MAX_LIST = 12
export const TIMER_MAX_MINUTES = 24 * 60

const fn = (name, description, properties = {}, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
})
const S = (description) => ({ type: 'string', description })

export const VOICE_TOOLS = Object.freeze([
  fn('home_control', 'Control a device from the device list: light turn_on/turn_off/toggle (data: brightness_pct, color_temp_kelvin), switch turn_on/turn_off/toggle, scene turn_on, script turn_on, media_player media_play/media_pause/media_stop/media_play_pause/media_next_track/media_previous_track/volume_set (data: volume_level 0-1)/volume_up/volume_down. For a big volume change ("much louder", "half volume") use volume_set with a level, not repeated volume_up/down. Nothing else; timers are set_timer and cancel_timer.', {
    domain: S('e.g. light'),
    service: S('e.g. turn_on'),
    entity_id: { type: 'array', items: { type: 'string' }, description: 'One or more entity ids from the device list.' },
    data: { type: 'object', description: 'The service\'s fields, e.g. {"brightness_pct": 30}.' },
  }, ['domain', 'service', 'entity_id']),
  fn('weather', 'The weather from Home Assistant: now, or the forecast for today, tomorrow or the week.', { when: { type: 'string', enum: ['now', 'today', 'tomorrow', 'week'] } }, ['when']),
  fn('calendar', 'The owner\'s calendar events for one day.', { day: { type: 'string', enum: ['today', 'tomorrow'] } }, ['day']),
  fn('tasks', 'The owner\'s open tasks: due today and overdue, or all open ones.', { which: { type: 'string', enum: ['today', 'all'] } }, ['which']),
  fn('add_task', 'Add a task to the owner\'s task list.', {
    title: S('The task, in a few words.'),
    due: S('Optional due day, YYYY-MM-DD.'),
  }, ['title']),
  fn('remind', 'Remind the owner at a time: a push to his phone then, and a task on that day. For "in N minutes" pass minutes; for a clock time pass at.', {
    text: S('What to remind him of.'),
    at: S('Local date and time, YYYY-MM-DDTHH:MM.'),
    minutes: { type: 'number', description: 'Minutes from now, instead of at.' },
  }, ['text']),
  fn('set_timer', 'Start a countdown timer ("set a timer for 10 minutes"), one minute to a day long.', {
    minutes: { type: 'number', description: 'Length in minutes, 1 to 1440.' },
    label: S('Optional: what it is for.'),
  }, ['minutes']),
  fn('cancel_timer', 'Cancel the running countdown timer ("cancel the timer", "stop the timer").'),
  fn('memory', 'Search the owner\'s notes and memory for a fact (a name, a number, something he wrote down).', { query: S('A few keywords.') }, ['query']),
  fn('play', 'Play something on the speaker, or stop it: brown noise (the local loop, never music; use it for any sleep or background noise he asks for: white, pink, fan, airplane or cabin noise, sleep sounds, "some noise"), rain or ocean sounds (local loops of their own, never music), or music from Spotify through Music Assistant (an artist, playlist, song or album, by name). what=stop stops whatever is playing.', {
    what: { type: 'string', enum: ['brown_noise', 'rain', 'ocean', 'music', 'stop'] },
    query: S('For music: what to play, as he said it ("Daft Punk", "Discover Weekly").'),
    kind: { type: 'string', enum: MEDIA_KINDS, description: 'For music: what the query names. Default artist.' },
  }, ['what']),
  fn('dev_status', 'Read only: what is going on with his T3 Code threads (running, waiting on him) and his pull requests (open, waiting on him to merge), and orchestrated runs that need him. Use for "check on my threads", "any PRs waiting on me". It starts or changes nothing; starting or steering a thread is t3_thread.'),
  fn('t3_thread', 'Start a new T3 Code thread for a coding task he asks for ("start a thread to fix the login page"), or send a message to one of his threads to steer it ("tell the habits thread to use the new colours"). A stronger model scopes it first and this speaker reads it back and waits for his yes; nothing starts or is sent without it. Only start and steer: merging, deploying, stopping, restarting or deleting a thread, or running a command, is not done by voice. When he asks for a fix that may be merged if it stays small, start it anyway: Totem offers that merge itself when it reads the plan back.', {
    action: { type: 'string', enum: ['start', 'steer'] },
    thread: S('For steer: the thread as he named it (its title or what it is about).'),
  }, ['action']),
  fn('hand_off', 'Hand what he said to a full Totem chat, a stronger model with the tools Totem has (it cannot send or post, it stages those for him; starting or steering a T3 Code thread is t3_thread), whose answer is spoken back on this speaker when it is done. Use it when your own tools cannot answer, or you are not sure you would answer correctly: research, the web, writing or sending anything, email, code, multi-step work. Never guess instead. His own words go to the chat; you give it only a title.', {
    title: S('A short title for the chat, a few words.'),
  }, ['title']),
])

/** Minutes to HA's timer duration, "HH:MM:SS". */
export function timerDuration(minutes) {
  const total = Math.max(1, Math.round(Number(minutes) * 60))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':')
}

/** "YYYY-MM-DDTHH:MM" in `tz` to an instant (ms), or null. */
export function localTimeToMs(text, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/.exec(String(text || '').trim())
  if (!m) return null
  const [, year, month, day, hour, minute] = m.map(Number)
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  const at = zonedToUtc({ year, month, day, hour, minute }, tz)
  return Number.isFinite(at) ? at : null
}

const clockOf = (ms, tz) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })

// A tool asked to act after the answer's time ran out does nothing: the speaker has
// already said something, and a retry would do it twice.
const TOO_LATE = Object.freeze({ error: 'too late: the answer was already given', late: true })

/**
 * The tool runner. `deps`:
 *  home: the home service (callService, listEntities, getState, forecast); homeReady(): HA is set up
 *  weatherEntity(): the setting, '' for the first one HA has; timerEntity(): the timer helper, '' for none
 *  calendar({ start, end, signal }) -> { events: [{ title, start, end, allDay }] }
 *  tasks: { list(query), create(input, ctx) }
 *  remind({ title, at }): queues a push at `at` (ms) and audits it
 *  memory(query) -> { results: [{ title, snippet }] }
 *  handoff({ heard, earlier, title, satellite, signal }) -> { threadId, speakBack }
 *  musicPlayer(satellite): the Music Assistant player to play on, '' for none
 *  devStatus({ signal }) -> { threads, pullRequests, runs, unreadable } (read only)
 *  t3Threads({ action, heard, earlier, thread, satellite }) -> { ok } | { error }: starts the scoped
 *    start or steer flow (home/voice/t3-threads.ts `begin`), which runs on after the answer
 *  ctx: the audit context ({ actor, channel })
 */
export function createVoiceTools({ home, homeReady = () => true, weatherEntity = () => '', timerEntity = () => '', musicPlayer = (_satellite?: string | null) => '', calendar, tasks, remind, memory, handoff, devStatus = null, t3Threads = null, ctx = { actor: 'agent', channel: 'voice' }, tz = 'UTC', now = () => Date.now(), scrub = (t) => String(t) }: any) {
  const today = () => todayKey(new Date(now()), tz)
  const fail = (e) => ({ error: scrub(e?.message || e).slice(0, 200) })

  async function firstOf(domain, configured) {
    if (configured) return configured
    const { entities } = await home.listEntities({ domain, limit: 1 })
    return entities[0]?.id || ''
  }

  async function satelliteParts() {
    try { return new Set(await home.satelliteParts?.() || []) } catch { return new Set() }
  }

  /** The narrower voice rule (VOICE_CONTROL), before the home service's allowlist. Returns an error or null. */
  async function voiceRule(domain, service, ids, data) {
    const services = Object.hasOwn(VOICE_CONTROL, domain) ? VOICE_CONTROL[domain] : null
    if (!services || !Object.hasOwn(services, service)) return `${domain}.${service} is not something the voice lane does`
    if (!ids.length) return 'name the devices by entity id'
    const parts = SATELLITE_PART_DOMAINS.includes(domain) ? await satelliteParts() : null
    for (const id of ids) {
      if (!ENTITY_ID.test(id) || id.split('.')[0] !== domain) return `${id} is not a ${domain} from the device list`
      if (parts?.has(id) || !await home.getState(id)) return `${id} is not in the device list`
    }
    const extra = Object.keys(data || {}).filter((k) => !services[service].includes(k))
    if (extra.length) return `${domain}.${service} takes no ${extra.join(', ')}`
    return null
  }

  const run = {
    async home_control({ domain, service, entity_id: ids, data }, { signal, began }) {
      if (!homeReady()) return { error: 'Home Assistant is not set up' }
      const list = (Array.isArray(ids) ? ids : [ids]).filter((v) => typeof v === 'string')
      const d = typeof domain === 'string' ? domain : ''
      const sv = typeof service === 'string' ? service : ''
      const body = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
      const refused = await voiceRule(d, sv, list, body)
      if (refused) return { error: refused }
      if (signal?.aborted) return TOO_LATE
      began('home_control')
      const out = await home.callService({ domain: d, service: sv, target: { entity_id: list }, ...(Object.keys(body).length ? { data: body } : {}) }, ctx)
      return { ok: true, changed: out.changed.map((e) => ({ id: e.id, state: e.state })).slice(0, MAX_LIST) }
    },

    async weather({ when = 'now' }) {
      if (!homeReady()) return { error: 'Home Assistant is not set up' }
      const id = await firstOf('weather', weatherEntity())
      const e = id ? await home.getState(id) : null
      if (!e) return { error: 'No weather entity in Home Assistant' }
      const a = e.attrs || {}
      const now = {
        condition: e.state,
        temperature: a.temperature, unit: a.temperature_unit,
        humidity: a.humidity,
        wind: a.wind_speed, windUnit: a.wind_speed_unit,
      }
      if (when === 'now') return { now }
      // The daily forecast, through the home service's one fixed read (service.forecast).
      const days = when === 'week' ? null : new Set([when === 'tomorrow' ? addDays(today(), 1) : today()])
      try {
        const { forecast } = await home.forecast(id, 'daily')
        const picked = forecast.filter((f) => !days || days.has(todayKey(new Date(f.datetime), tz))).slice(0, 7)
        return { now, forecast: picked.map((f) => ({ day: todayKey(new Date(f.datetime), tz), condition: f.condition, high: f.temperature, low: f.templow, rainChance: f.precipitation_probability })) }
      } catch (err) {
        return { now, forecastError: scrub(err?.message || err).slice(0, 120) }
      }
    },

    async calendar({ day }, { signal }) {
      const key = day === 'tomorrow' ? addDays(today(), 1) : today()
      const [y, mo, d] = key.split('-').map(Number)
      const start = zonedToUtc({ year: y, month: mo, day: d, hour: 0, minute: 0 }, tz)
      const [y2, mo2, d2] = addDays(key, 1).split('-').map(Number)
      const end = zonedToUtc({ year: y2, month: mo2, day: d2, hour: 0, minute: 0 }, tz)
      const { events = [], errors = [] } = await calendar({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), signal })
      return {
        day: key,
        events: events.slice(0, MAX_LIST).map((e) => ({ title: e.title, time: e.allDay ? 'all day' : clockOf(Date.parse(e.start), tz) })),
        count: events.length,
        ...(errors.length ? { unreadable: errors.length } : {}),
      }
    },

    async tasks({ which }) {
      const open = tasks.list({ status: 'todo', sort: 'due' })
      const t = today()
      const picked = which === 'all' ? open : open.filter((x) => x.dueDate && x.dueDate <= t)
      return {
        tasks: picked.slice(0, MAX_LIST).map((x) => ({ title: x.title, ...(x.dueDate ? { due: x.dueDate < t ? 'overdue' : x.dueDate === t ? 'today' : x.dueDate } : {}) })),
        count: picked.length,
      }
    },

    async add_task({ title, due }, { signal, began }) {
      if (signal?.aborted) return TOO_LATE
      began('add_task')
      const created = tasks.create({ title: String(title || '').slice(0, 200), ...(due ? { dueDate: due } : {}) }, ctx)
      return { ok: true, title: created.title, ...(created.dueDate ? { due: created.dueDate } : {}) }
    },

    async remind({ text, at, minutes }, { signal, began }) {
      if (minutes !== undefined && minutes !== null) {
        const m = Number(minutes)
        if (!Number.isFinite(m) || m < 1 || m > TIMER_MAX_MINUTES) return { error: 'A reminder in minutes can be from one minute to a day away.' }
      }
      const when = minutes !== undefined && minutes !== null ? now() + Number(minutes) * 60_000 : localTimeToMs(at, tz)
      if (!when || when <= now() - 60_000) return { error: 'say when: a time later than now' }
      const title = String(text || '').trim().slice(0, 160) || 'Reminder'
      const day = todayKey(new Date(when), tz)
      const clock = clockOf(when, tz)
      if (signal?.aborted) return TOO_LATE
      began('remind')
      await remind({ title, at: when })
      // On the task list too, so it is there if the push is missed. Tasks have days, not times.
      tasks.create({ title: `${title} (${clock})`, dueDate: day }, ctx)
      const weekday = new Date(when).toLocaleDateString('en-US', { weekday: 'long', timeZone: tz })
      return { ok: true, at: clock, day: day === today() ? 'today' : day, weekday }
    },

    async set_timer({ minutes, label }, { signal, began }) {
      const m = Number(minutes)
      if (!Number.isFinite(m) || m < 1 || m > TIMER_MAX_MINUTES) return { error: 'A timer can be from one minute to a day long.' }
      const id = homeReady() ? timerEntity() : ''
      if (signal?.aborted) return TOO_LATE
      began('set_timer')
      if (!id) {
        // No timer helper configured: a push at the time does the job.
        await remind({ title: label ? `Timer: ${String(label).slice(0, 80)}` : 'Timer done', at: now() + m * 60_000 })
        return { ok: true, via: 'phone', note: 'No timer helper is set up, so it will go to his phone.' }
      }
      try {
        await home.callService({ domain: 'timer', service: 'start', target: { entity_id: [id] }, data: { duration: timerDuration(m) } }, ctx)
      } catch {
        return { error: 'The timer could not be started in Home Assistant.' }
      }
      return { ok: true, via: 'home', duration: timerDuration(m) }
    },

    async cancel_timer(_args, { signal, began }) {
      const id = homeReady() ? timerEntity() : ''
      if (!id) return { error: 'No timer helper is set up, so there is no timer to cancel.' }
      if (signal?.aborted) return TOO_LATE
      began('cancel_timer')
      try {
        await home.callService({ domain: 'timer', service: 'cancel', target: { entity_id: [id] } }, ctx)
      } catch {
        return { error: 'The timer could not be cancelled in Home Assistant.' }
      }
      return { ok: true }
    },

    // Through the home service like home_control, so the allowlist and the audit apply.
    async play({ what, query, kind }, { signal, began, satellite }) {
      if (!homeReady()) return { error: 'Home Assistant is not set up' }
      const asked = what === 'music' ? sleepSoundOf(query) : null
      if (asked) what = asked === 'brown' ? 'brown_noise' : asked
      const sound = what === 'brown_noise' ? 'brown' : what === 'rain' || what === 'ocean' ? what : null
      if (sound) {
        const script = SLEEP_SOUNDS[sound]
        const named = { brown: 'brown noise', rain: 'rain', ocean: 'ocean sounds' }[sound]
        if (!await home.getState(script)) return { error: `The ${named} loop is not set up in Home Assistant (totem-home installs it).` }
        if (signal?.aborted) return TOO_LATE
        began('play')
        await home.callService({ domain: 'script', service: 'turn_on', target: { entity_id: [script] } }, ctx)
        return { ok: true, playing: named }
      }
      const player = String(musicPlayer(satellite) || '')
      if (what === 'stop') {
        const calls = []
        if (await home.getState(BROWN_NOISE_OFF)) calls.push({ domain: 'script', service: 'turn_on', target: { entity_id: [BROWN_NOISE_OFF] } })
        if (player && await home.getState(player)) calls.push({ domain: 'media_player', service: 'media_stop', target: { entity_id: [player] } })
        if (!calls.length) return { error: 'Nothing here can be stopped.' }
        if (signal?.aborted) return TOO_LATE
        began('play')
        const stops = calls.map((c) => home.callService(c, ctx))
        const done = await Promise.allSettled(stops)
        return done.some((d) => d.status === 'fulfilled') ? { ok: true, stopped: true } : { error: 'It could not be stopped.' }
      }
      if (what !== 'music') return { error: 'what is brown_noise, rain, ocean, music or stop' }
      const name = String(query || '').trim().slice(0, 200)
      if (!name) return { error: 'say what to play' }
      const current = player && await home.getState(player)
      if (!current) return { error: 'No Music Assistant player is set up.' }
      if (signal?.aborted) return TOO_LATE
      began('play')
      const type = MEDIA_KINDS.includes(kind) ? kind : 'artist'
      try {
        await home.callService({ domain: 'music_assistant', service: 'play_media', target: { entity_id: [player] }, data: { media_id: name, media_type: type, enqueue: 'replace' } }, ctx)
      } catch {
        return { error: `Music Assistant could not play ${name}.` }
      }
      // Music Assistant keeps repeat-one (the loop's) across a new queue, so it would repeat the first track.
      if (current.attrs?.repeat === 'one') await home.callService({ domain: 'media_player', service: 'repeat_set', target: { entity_id: [player] }, data: { repeat: 'off' } }, ctx).catch(() => {})
      return { ok: true, playing: name, kind: type }
    },

    async dev_status(_args, { signal }) {
      if (!devStatus) return { error: 'Status is not available here.' }
      const s = await devStatus({ signal })
      const short = (list) => (Array.isArray(list) ? list : []).slice(0, MAX_LIST)
      return {
        threads: short(s.threads),
        pullRequests: short(s.pullRequests),
        runs: short(s.runs),
        counts: { threads: s.threads?.length || 0, pullRequests: s.pullRequests?.length || 0, runs: s.runs?.length || 0 },
        ...(s.unreadable?.length ? { unreadable: s.unreadable } : {}),
      }
    },

    async memory({ query }) {
      const { results = [] } = await memory(String(query || '').slice(0, 200))
      return { results: results.slice(0, 4).map((r) => ({ title: r.title, text: String(r.snippet || '').slice(0, 300) })) }
    },

    // His words go to the scoping model, which the flow runs after this answer.
    async t3_thread({ action, thread }, { signal, began, heard, earlier, satellite }) {
      if (!t3Threads) return { error: 'Starting threads by voice is not available here.' }
      if (action !== 'start' && action !== 'steer') return { error: 'only start or steer' }
      if (signal?.aborted) return TOO_LATE
      began('t3_thread')
      return t3Threads({ action, heard: String(heard || ''), earlier: Array.isArray(earlier) ? earlier : [], thread: String(thread || '').slice(0, 200), satellite: satellite || null })
    },

    // His words, never the model's: the chat opens with what Home Assistant heard.
    async hand_off({ title }, { signal, began, heard, earlier, satellite }) {
      if (!String(heard || '').trim()) return { error: 'nothing was heard to hand off' }
      if (signal?.aborted) return TOO_LATE
      began('hand_off')
      const { threadId, speakBack = false } = await handoff({ heard: String(heard), earlier: Array.isArray(earlier) ? earlier : [], title: String(title || '').trim().slice(0, 80), satellite: satellite || null, signal })
      return { ok: true, threadId, speakBack }
    },
  }

  /**
   * Runs one tool call `{ name, arguments }` (arguments a JSON string). Never throws.
   * `turn`: { signal (the answer's cap), heard and earlier (what he said), satellite (the
   * assist satellite that heard him, or null), began(name) (called just before a side
   * effect starts) }.
   */
  async function call({ name, arguments: raw }, turn: { signal?: AbortSignal; heard?: string; earlier?: any; satellite?: string | null; began?: (name: string) => void } = {}) {
    if (!Object.hasOwn(run, name)) return { error: `no tool ${String(name).slice(0, 40)}` }
    let args = {}
    try { args = raw ? JSON.parse(raw) : {} } catch { return { error: 'arguments were not JSON' } }
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {}
    const t = { signal: turn.signal, heard: turn.heard, earlier: turn.earlier, satellite: turn.satellite || null, began: turn.began || (() => {}) }
    try { return await run[name](args, t) } catch (e) { return fail(e) }
  }

  return {
    call,
    threadStatus: (signal: AbortSignal) => devStatus?.({ signal, threadsOnly: true }) ?? { error: 'Status unavailable' },
  }
}
