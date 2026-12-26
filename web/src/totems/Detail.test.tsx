import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api', async (original) => ({ ...(await original<object>()), getJobs: async () => ({ jobs: [] }), getJobRuns: async () => ({ runs: [] }), api: async () => ({}) }))
import Detail from './Detail'

const job = (over: object) => ({
  id: 'trail', name: 'Trail conditions', iconName: 'eye', enabled: true, schedule: { type: 'daily', time: '07:00' }, scheduleLabel: 'Every day at 7:00 AM',
  prompt: 'Read the trail report.', notify: 'agent', provider: 'default', recommendations: [], ...over,
})
const draw = (over: object) => {
  const { container } = render(<Detail job={job(over)} onBack={() => {}} onChanged={() => {}} onDeleted={() => {}} onOpenChat={() => {}} />)
  return container.querySelector('.tm-hero .tm-icon')!
}
afterEach(cleanup)

describe("a totem's page", () => {
  it('its icon is red with the banner when the last run went wrong', () => {
    const icon = draw({ lastRun: { status: 'ok', problem: true, ts: Date.now(), preview: 'Trail report FAILED RUN: no access.' } })
    expect(icon.className).toBe('tm-icon lg bad')
    expect(screen.getByRole('alert').textContent).toContain('Last run hit a problem')
  })
  it('a paused one keeps its banner and its faint icon', () => {
    expect(draw({ enabled: false, lastRun: { status: 'error', ts: Date.now(), error: 'Timed out.' } }).className).toBe('tm-icon lg off')
    expect(screen.getByRole('alert').textContent).toContain('Timed out.')
  })
  it('a good run draws neither', () => {
    expect(draw({ lastRun: { status: 'ok', ts: Date.now(), preview: 'The loop is dry.' } }).className).toBe('tm-icon lg')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
