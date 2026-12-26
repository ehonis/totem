import React from 'react'
import { afterEach, it, vi, expect } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import Composer from './chat/Composer'
import { manualReload } from './newBuild'

vi.mock('./chat/recorder', () => ({
  micUnavailableReason: () => null, openMic: async () => ({}), closeMic: vi.fn(),
  recordUntilStopped: () => ({ stop: async () => new Blob(['speech']) }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('holds Reload during recording and transcription', async () => {
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  render(<Composer value="" onChange={vi.fn()} onSend={vi.fn()} onStop={vi.fn()} busy={false} />)
  const reload = vi.fn()
  fireEvent.click(screen.getByLabelText('Dictate'))
  await screen.findByText(/Listening ·/)
  expect(manualReload(reload)).toMatch(/dictation/)
  fireEvent.click(screen.getByLabelText('Finish dictation'))
  await screen.findByText('Transcribing…')
  expect(manualReload(reload)).toMatch(/dictation/)
  expect(reload).toHaveBeenCalledTimes(0)
})
