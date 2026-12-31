import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ShippedCard from '../components/ShippedCard'
import { getDevShipped, setDevShippedHidden } from '../api'
import { writeDevCache } from '../devCache'

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getDevShipped: vi.fn(),
  setDevShippedHidden: vi.fn(),
}))

afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); vi.useRealTimers() })

async function show(repos: string[]) {
  vi.setSystemTime(new Date(2026, 5, 12, 12))
  const now = new Date().toISOString()
  vi.mocked(getDevShipped).mockResolvedValue({
    days: 30, fetchedAt: now, hidden: [],
    groups: [{ name: 'Work', repos: ['org/api', 'org/web'] }],
    pulls: repos.map((repo, i) => ({ repo, number: i, title: `Change ${i}`, url: `/pull/${i}`, mergedAt: now })),
  })
  const { container } = render(<ShippedCard onAuthError={() => {}} />)
  const slider = await screen.findByRole('slider', { name: 'PRs per day' })
  const lines = () => [...container.querySelectorAll('.an-plot g[stroke] path')]
  return { slider, lines }
}

it('opens Both as group lines with repo counts, including zero days and keyboard picks', async () => {
  writeDevCache('shippedGroupBy', 'both')
  const { slider, lines } = await show(['org/web', 'org/api', 'org/api', 'org/docs'])
  expect(screen.getByRole('button', { name: 'Groups' })).toHaveAttribute('aria-pressed', 'true')
  expect(lines()).toHaveLength(2)
  expect(new Set(lines().map((p) => p.parentElement!.getAttribute('stroke'))).size).toBe(2)
  expect(slider.getAttribute('aria-valuetext')).toContain('4 PRs: Work 3 PRs, docs 1 PR')
  fireEvent.change(slider, { target: { value: '28' } })
  expect(slider.getAttribute('aria-valuetext')).toContain('0 PRs: Work 0 PRs, docs 0 PRs')
  fireEvent.keyDown(slider, { key: 'Enter' })
  expect(screen.queryByText('Click to list them')).toBeNull()
  expect(screen.getByText('Nothing merged.')).toBeTruthy()
  fireEvent.change(slider, { target: { value: '29' } })
  expect(screen.getByText('api 2 · web 1')).toBeTruthy()
  fireEvent.keyDown(slider, { key: 'Enter' })
  expect(screen.getAllByRole('link')).toHaveLength(4)
  fireEvent.click(screen.getByRole('button', { name: 'Repos' }))
  expect(lines()).toHaveLength(3)
  expect(screen.getAllByRole('link')).toHaveLength(4)
})

it('recounts group lines and the picked list when hiding repos, then lets the last repo be restored', async () => {
  const { slider, lines } = await show(['org/api', 'org/web'])
  fireEvent.keyDown(slider, { key: 'Enter' })
  async function toggle(repo: string, shippedHidden: string[]) {
    vi.mocked(setDevShippedHidden).mockResolvedValueOnce({ repo, hidden: shippedHidden.includes(repo), shippedHidden })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: `${repo.split('/')[1]} 1` })) })
  }
  await toggle('org/api', ['org/api'])
  expect(slider.getAttribute('aria-valuetext')).toMatch(/^[^·]+: 1 PR$/)
  expect(screen.getByRole('link').textContent).toBe('Change 1')
  await toggle('org/web', ['org/api', 'org/web'])
  expect(lines()).toHaveLength(0)
  expect(screen.getByText(/All repos hidden/)).toBeTruthy()
  await toggle('org/api', ['org/web'])
  expect(lines()).toHaveLength(1)
})

it('preserves a saved repo view and combines repos beyond the palette into one line', async () => {
  writeDevCache('shippedGroupBy', 'repo')
  const { slider, lines } = await show(['org/api', 'org/web', ...Array.from({ length: 8 }, (_, i) => `org/repo${i}`)])
  expect(screen.getByRole('button', { name: 'Repos' })).toHaveAttribute('aria-pressed', 'true')
  expect(lines()).toHaveLength(9)
  expect(slider.getAttribute('aria-valuetext')).toContain('2 other repos 2 PRs')
  fireEvent.change(slider, { target: { value: '28' } })
  fireEvent.change(slider, { target: { value: '29' } })
  expect(screen.getByText('web 1 · repo7 1')).toBeTruthy()
})
