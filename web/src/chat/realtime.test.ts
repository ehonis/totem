// Closing voice mode while it is still connecting must leave nothing running:
// VoiceMode's unmount calls stop(), and nothing on screen could stop it afterwards.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ closed: [] as any[], turns: { started: 0, stopped: 0 }, mic: null as any }))
vi.mock('./recorder', () => ({ openMic: () => h.mic, closeMic: (s: any) => { if (s) h.closed.push(s) } }))
vi.mock('./turn/controller', () => ({
  TurnController: class {
    async start() { h.turns.started++ }
    stop() { h.turns.stopped++ }
  },
}))

import { RealtimeVoice } from './realtime'

function gate<T = any>() {
  let open!: (v: T) => void
  const promise = new Promise<T>((r) => { open = r })
  return { promise, open }
}
const stream = { getAudioTracks: () => [{ enabled: true }] }
const json = (body: any) => ({ ok: true, status: 200, json: async () => body, text: async () => 'answer-sdp' })
const minted = { value: 'fake-key', model: 'm', session: {} }

let peers: any[]
let mic: ReturnType<typeof gate>, session: ReturnType<typeof gate>, offer: ReturnType<typeof gate>, call: ReturnType<typeof gate>
let fetched: string[]
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  peers = []; fetched = []; h.closed = []; h.turns = { started: 0, stopped: 0 }
  mic = gate(); session = gate(); offer = gate(); call = gate()
  h.mic = mic.promise
  vi.stubGlobal('Audio', class { pause() {} play() { return Promise.resolve() } })
  vi.stubGlobal('RTCPeerConnection', class {
    open = true; answered = false
    constructor() { peers.push(this) }
    addTrack() {}
    createDataChannel() { return { close() {}, readyState: 'connecting' } }
    createOffer() { return offer.promise }
    async setLocalDescription() {}
    async setRemoteDescription() { this.answered = true }
    close() { this.open = false }
  })
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(String(url))
    return url === '/api/voice/session' ? session.promise : call.promise
  })
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const handlers = (phases: string[]) => ({
  onPhase: (p: string) => phases.push(p), onUserText() {}, onAssistantText() {}, onTool() {}, onLevel() {}, onError() {}, onSaved() {},
}) as any

describe('closing voice mode while it connects', () => {
  // How far connecting had got when he closed it, and what is let through before and after.
  const steps: [string, number][] = [['the mic prompt', 0], ['the voice key', 1], ['the offer', 2], ['the call', 3]]
  it.each(steps)('leaves no mic, call or timer when closed at %s', async (_name, at) => {
    const intervals = vi.spyOn(globalThis, 'setInterval')
    const phases: string[] = []
    const rt = new RealtimeVoice('t', 'regular', handlers(phases))
    const started = rt.start()
    const gates = [() => mic.open(stream), () => session.open(json(minted)), () => offer.open({ sdp: 'offer' }), () => call.open(json({}))]
    for (const open of gates.slice(0, at)) { open(); await settle() }
    await rt.stop()
    const asked = fetched.length
    for (const open of gates.slice(at)) { open(); await settle() }
    await started

    expect(h.closed).toEqual([stream])
    expect(h.turns.stopped).toBe(h.turns.started)
    expect(peers.filter((p) => p.open)).toEqual([])
    expect(peers.filter((p) => p.answered)).toEqual([])
    expect(fetched.length).toBe(asked)
    expect(intervals).not.toHaveBeenCalled()
    expect(phases).toEqual(['connecting', 'closed'])
  })

  it('lets go of the mic and the call before the last exchange is saved', async () => {
    const rt = new RealtimeVoice('t', 'regular', handlers([]))
    const started = rt.start()
    for (const open of [() => mic.open(stream), () => session.open(json(minted)), () => offer.open({ sdp: 'offer' }), () => call.open(json({}))]) { open(); await settle() }
    await started
    ;(rt as any).flush = () => new Promise(() => {}) // the bridge never answers
    void rt.stop()
    expect(h.closed).toEqual([stream])
    expect(peers.filter((p) => p.open)).toEqual([])
  })
})
