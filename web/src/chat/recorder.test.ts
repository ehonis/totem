// Closing voice mode at the mic prompt and opening it again asks for the mic twice at once.
import { afterEach, expect, it, vi } from 'vitest'
import { closeMic, openMic } from './recorder'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('two requests waiting on one prompt share one microphone, which is let go', async () => {
  vi.useFakeTimers()
  const streams: any[] = []
  let allow!: () => void
  const prompt = new Promise<void>((r) => { allow = r })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => {
    await prompt
    const track = { enabled: true, readyState: 'live', stop() { this.readyState = 'ended' } }
    streams.push({ track, getTracks: () => [track], getAudioTracks: () => [track] })
    return streams.at(-1)
  } } })
  const asked = [openMic(), openMic()]
  allow()
  const [first, second] = await Promise.all(asked)
  closeMic(first)
  expect(streams.map((s) => s.track.enabled)).toEqual([true]) // the second still listens
  closeMic(second)
  expect(streams.map((s) => s.track.enabled)).toEqual([false])
  vi.advanceTimersByTime(11 * 60_000)
  expect(streams.map((s) => s.track.readyState)).toEqual(['ended'])
})
