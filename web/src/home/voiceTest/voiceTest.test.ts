import { describe, expect, it } from 'vitest'
import { PreRoll, Resampler, level } from './pcm'
import { OUTPUT_PROFILES, profileById } from './sound'
import { agentOf, applyMessage, continues, heardOf, ms, newTurn, speechOf, stageRows, wakeTimedOut } from './turn'
import type { ServerMessage, VoiceEvent } from './api'

describe('the resampler', () => {
  it('turns 48 kHz into 16 kHz across chunk boundaries without drift', () => {
    const r = new Resampler(48_000)
    let total = 0
    // 1 s in 10 ms chunks of 480 samples, a constant level.
    for (let i = 0; i < 100; i++) total += r.push(new Float32Array(480).fill(0.5)).length
    expect(total).toBe(16_000)
    const out = r.push(new Float32Array(3).fill(0.5))
    expect(out.length).toBe(1)
    expect(out[0]).toBe(Math.round(0.5 * 0x7fff))
  })

  it('handles a rate that does not divide evenly (44.1 kHz) and odd chunk sizes', () => {
    const r = new Resampler(44_100)
    let total = 0
    for (let i = 0; i < 100; i++) total += r.push(new Float32Array(441)).length
    expect(Math.abs(total - 16_000)).toBeLessThanOrEqual(1)
  })

  it('clips to 16 bits', () => {
    const r = new Resampler(16_000)
    expect(Array.from(r.push(Float32Array.from([2, -2, 0])))).toEqual([0x7fff, -0x8000, 0])
  })

  it('keeps only the newest pre-roll', () => {
    const p = new PreRoll(1600)
    for (let i = 0; i < 10; i++) p.push(new Int16Array(800).fill(i))
    const kept = p.take()
    expect(kept.map((c) => c[0])).toEqual([8, 9])
    expect(p.take()).toEqual([])
  })

  it('reads a level for the orb', () => {
    expect(level(new Float32Array(10))).toBe(0)
    expect(level(new Float32Array(10).fill(0.1))).toBeCloseTo(0.4)
    expect(level(new Float32Array(10).fill(1))).toBe(1)
  })
})

describe('output sounds like', () => {
  it('offers Raw, the Voice PE and the Pebble, each labelled as an approximation but Raw', () => {
    expect(OUTPUT_PROFILES.map((p) => p.id)).toEqual(['raw', 'voice-pe', 'pebble'])
    expect(profileById('raw').filters).toEqual([])
    for (const p of OUTPUT_PROFILES.slice(1)) expect(p.note).toMatch(/Approximation/)
    expect(profileById('nope').id).toBe('raw')
  })

  it('shapes the Voice PE as a small driver and the Pebble gently', () => {
    const pe = profileById('voice-pe').filters
    expect(pe.filter((f) => f.type === 'highpass').map((f) => f.frequency)).toEqual([250, 250])
    expect(pe.find((f) => f.type === 'lowpass')?.frequency).toBe(7000)
    expect(pe.find((f) => f.type === 'peaking')?.gain).toBeGreaterThan(0)
    const pebble = profileById('pebble').filters
    expect(pebble).toEqual([{ type: 'highpass', frequency: 90, Q: 0.5 }, { type: 'lowpass', frequency: 16000, Q: 0.5 }])
  })
})

describe('a turn', () => {
  const ev = (type: string, at: number, data: Record<string, unknown> = {}): ServerMessage => ({ t: 'event', id: 't1', event: { type, at, data } as VoiceEvent })
  const run = (mode: 'ptt' | 'vad' | 'wake', msgs: ServerMessage[], nowAt = 0) => msgs.reduce((t, m, i) => applyMessage(t, m, nowAt + i), newTurn('t1', mode, 'Totem', 0))

  it('lights the strip stage by stage as HA reports it', () => {
    let t = run('ptt', [ev('run-start', 0), ev('stt-start', 5)])
    expect(stageRows(t).map((r) => `${r.key}:${r.state}`)).toEqual(['listen:active', 'stt:pending', 'intent:pending', 'tts:pending'])
    t = { ...t, speechEndAt: 1500 }
    expect(stageRows(t).map((r) => r.state)).toEqual(['done', 'active', 'pending', 'pending'])
    t = run('ptt', [ev('run-start', 0), ev('stt-start', 5), ev('stt-end', 2000, { text: 'what is the weather' }), ev('intent-start', 2010, { engine: 'conversation.totem', agent: { kind: 'totem', label: 'Totem voice lane', engine: 'conversation.totem' } }), ev('intent-end', 2800, { speech: 'Sunny.', processedLocally: false })])
    const rows = stageRows(t)
    expect(rows.find((r) => r.key === 'intent')).toEqual({ key: 'intent', label: 'Thinking', state: 'done', ms: 790 })
    expect(rows.find((r) => r.key === 'tts')?.state).toBe('pending')
    expect(heardOf(t)).toBe('what is the weather')
    expect(speechOf(t)).toBe('Sunny.')
    expect(agentOf(t)?.label).toBe('Totem voice lane')
  })

  it('takes the bridge\'s summary as the final word, and says when HA answered locally', () => {
    const summary = {
      stages: [{ key: 'listen', label: 'Listening', ms: 1200, start: 0, end: 1 }, { key: 'stt', label: 'Speech to text', ms: 310, start: 0, end: 1 }, { key: 'intent', label: 'Thinking', ms: 40, start: 0, end: 1 }, { key: 'tts', label: 'Text to speech', ms: 200, start: 0, end: 1 }],
      responseMs: 550, totalMs: 1800, heard: 'turn off the lights', speech: 'Turned off the lights.',
      agent: { kind: 'local', label: 'Home Assistant (local intent)', engine: 'conversation.totem' }, wakePhrase: null, done: true, error: null,
    } as const
    const t = run('vad', [ev('run-start', 0), ev('stt-start', 1), ev('stt-vad-end', 1200), ev('stt-end', 1500, { text: 'turn off the lights' }), ev('intent-start', 1501), ev('intent-end', 1541, { speech: 'Turned off the lights.', processedLocally: true }), ev('tts-end', 1741, { audioId: 'a1' }), { t: 'done', id: 't1', summary: summary as any }], 100)
    expect(t.speechEndAt).toBe(102)
    expect(t.audioId).toBe('a1')
    expect(stageRows(t).map((r) => r.ms)).toEqual([1200, 310, 40, 200])
    expect(agentOf(t)?.kind).toBe('local')
    expect(continues(t)).toBe(false)
  })

  it('a failed run marks where it stopped, skips what never happened, keeps the words', () => {
    const t = run('wake', [ev('run-start', 0), ev('wake_word-start', 1), ev('wake_word-end', 900), ev('stt-start', 901), ev('error', 1000, { message: 'No text recognized' })])
    expect(t.error).toBe('No text recognized')
    expect(stageRows(t).map((r) => `${r.key}:${r.state}`)).toEqual(['wake:done', 'listen:failed', 'stt:skipped', 'intent:skipped', 'tts:skipped'])
    expect(stageRows(t)[0].ms).toBe(899)
  })

  it('a wake window nobody spoke into is not a turn; a wake word that was heard and then failed is', () => {
    const quiet = run('wake', [ev('run-start', 0), ev('wake_word-start', 1), ev('error', 30_000, { code: 'wake-word-timeout', message: 'Wake word was not detected' }), ev('run-end', 30_001)])
    expect(wakeTimedOut(quiet)).toBe(true)
    const heard = run('wake', [ev('run-start', 0), ev('wake_word-start', 1), ev('wake_word-end', 900), ev('stt-start', 901), ev('error', 1000, { code: 'stt-no-text-recognized', message: 'No text recognized' })])
    expect(wakeTimedOut(heard)).toBe(false)
    const other = run('wake', [ev('run-start', 0), ev('wake_word-start', 1), ev('error', 5, { code: 'wake-stream-failed', message: 'Engine down' })])
    expect(wakeTimedOut(other)).toBe(false)
    expect(wakeTimedOut(run('vad', [ev('error', 5, { code: 'wake-word-timeout' })]))).toBe(false)
  })

  it('writes times for a glance', () => {
    expect(ms(null)).toBe('—')
    expect(ms(412.4)).toBe('412 ms')
    expect(ms(12_345)).toBe('12.3 s')
  })
})
