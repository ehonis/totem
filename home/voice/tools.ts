// home/voice/tools.ts — the voice lane's narrow tools (docs/home.md § Voice).
//
// Each one reuses a service Totem already has, in-process: Home Assistant through
// the home service and its allowlist (home/allowlist.ts; nothing here calls HA's
// client directly), the calendar the dashboard reads, the task service, the
// notification queue, and the keyword search over memory. No new way around a
// rule: a refused service call is refused here too, and audited by the service.
//
// Every tool answers a short JSON object the model reads back; an error is
// `{ error }` with a scrubbed message, never a throw, so one failed tool does not
// cost the whole answer.
import { addDays, todayKey } from '../../goals/periods.ts'
import { zonedToUtc } from '../../jobs/schedule.ts'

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
  fn('hand_off', 'Hand what he said to a full Totem chat, which answers on his phone. Use for anything these tools cannot do: research, the web, writing or sending anything, email, code, multi-step work, or a long answer. His own words go to the chat; you give it only a title.', {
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
 *  handoff({ heard, earlier, title, signal }) -> { threadId }
 *  ctx: the audit context ({ actor, channel })
 */
export function createVoiceTools({ home, homeReady = () => true, weatherEntity = () => '', timerEntity = () => '', calendar, tasks, remind, memory, handoff, ctx = { actor: 'agent', channel: 'voice' }, tz = 'UTC', now = () => Date.now(), scrub = (t) => String(t) }) {
  const today = () => todayKey(new Date(now()), tz)
  const fail = (e) => ({ error: scrub(e?.message || e).slice(0, 200) })

  async function firstOf(domain, configured) {
    if (configured) return configured
    const { entities } = await home.listEntities({ domain, limit: 1 })
    return entities[0]?.id || ''
  }

  /** The narrower voice rule (VOICE_CONTROL), before the home service's allowlist. Returns an error or null. */
  async function voiceRule(domain, service, ids, data) {
    const services = Object.hasOwn(VOICE_CONTROL, domain) ? VOICE_CONTROL[domain] : null
    if (!services || !Object.hasOwn(services, service)) return `${domain}.${service} is not something the voice lane does`
    if (!ids.length) return 'name the devices by entity id'
    for (const id of ids) {
      if (!ENTITY_ID.test(id) || id.split('.')[0] !== domain) return `${id} is not a ${domain} from the device list`
      if (!await home.getState(id)) return `${id} is not in the device list`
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
      const open = tasks.list({ status: 'todo', snoozed: false, sort: 'due' })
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

    async memory({ query }) {
      const { results = [] } = await memory(String(query || '').slice(0, 200))
      return { results: results.slice(0, 4).map((r) => ({ title: r.title, text: String(r.snippet || '').slice(0, 300) })) }
    },

    // His words, never the model's: the chat opens with what Home Assistant heard.
    async hand_off({ title }, { signal, began, heard, earlier }) {
      if (!String(heard || '').trim()) return { error: 'nothing was heard to hand off' }
      if (signal?.aborted) return TOO_LATE
      began('hand_off')
      const { threadId } = await handoff({ heard: String(heard), earlier: Array.isArray(earlier) ? earlier : [], title: String(title || '').trim().slice(0, 80), signal })
      return { ok: true, threadId }
    },
  }

  /**
   * Runs one tool call `{ name, arguments }` (arguments a JSON string). Never throws.
   * `turn`: { signal (the answer's cap), heard and earlier (what he said), began(name)
   * (called just before a side effect starts) }.
   */
  async function call({ name, arguments: raw }, turn: { signal?: AbortSignal; heard?: string; earlier?: any; began?: (name: string) => void } = {}) {
    if (!Object.hasOwn(run, name)) return { error: `no tool ${String(name).slice(0, 40)}` }
    let args = {}
    try { args = raw ? JSON.parse(raw) : {} } catch { return { error: 'arguments were not JSON' } }
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {}
    const t = { signal: turn.signal, heard: turn.heard, earlier: turn.earlier, began: turn.began || (() => {}) }
    try { return await run[name](args, t) } catch (e) { return fail(e) }
  }

  return { call }
}
