// "Output sounds like": the answer (and the room noise) through WebAudio filters that
// approximate the speaker it will come out of. These are approximations from the
// drivers' sizes and published ranges, not measurements of the speakers.

export type FilterSpec = { type: BiquadFilterType; frequency: number; Q: number; gain?: number }
export type OutputProfile = { id: 'raw' | 'voice-pe' | 'pebble'; label: string; note: string; filters: FilterSpec[] }

export const OUTPUT_PROFILES: readonly OutputProfile[] = Object.freeze([
  { id: 'raw', label: 'Raw', note: 'The audio as Home Assistant sent it', filters: [] },
  {
    id: 'voice-pe',
    label: 'Voice PE built-in speaker',
    note: 'Approximation of its small driver: little below 250 Hz, nothing above 7 kHz, a forward midrange',
    filters: [
      // Two stacked high-passes: a small driver falls off steeply below its resonance.
      { type: 'highpass', frequency: 250, Q: 0.71 },
      { type: 'highpass', frequency: 250, Q: 0.71 },
      { type: 'lowpass', frequency: 7000, Q: 0.71 },
      { type: 'peaking', frequency: 1800, Q: 1.1, gain: 3 },
    ],
  },
  {
    id: 'pebble',
    label: 'Creative Pebble V2',
    note: 'Approximation of the desktop speakers: a gentle roll-off below 90 Hz and above 16 kHz',
    filters: [
      { type: 'highpass', frequency: 90, Q: 0.5 },
      { type: 'lowpass', frequency: 16000, Q: 0.5 },
    ],
  },
])

export const profileById = (id: string | null | undefined): OutputProfile => OUTPUT_PROFILES.find((p) => p.id === id) || OUTPUT_PROFILES[0]

/** The profile's filters, in order, between `input` and `output`. Returns the nodes (to disconnect later). */
export function wireProfile(ctx: BaseAudioContext, input: AudioNode, output: AudioNode, profile: OutputProfile): AudioNode[] {
  const nodes: AudioNode[] = profile.filters.map((f) => {
    const n = ctx.createBiquadFilter()
    n.type = f.type
    n.frequency.value = f.frequency
    n.Q.value = f.Q
    if (f.gain !== undefined) n.gain.value = f.gain
    return n
  })
  let at: AudioNode = input
  for (const n of nodes) { at.connect(n); at = n }
  at.connect(output)
  return nodes
}

// The brown noise under the session: its level, and how far it ducks while an answer plays
// (about what the satellite's announce ducking does to Music Assistant).
export const NOISE_LEVEL = 0.18
export const NOISE_DUCKED = 0.18 * 0.25
export const DUCK_SECONDS = 0.25
