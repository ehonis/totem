import React from 'react'
import { Panel } from '../parts'
import { useAnalytics } from '../useReport'

/**
 * One report of several on a page: its question, and the answer in whichever state it is in. The
 * answer has the same room in every one of them (analytics.css, `--room`), so the reports under it
 * stay where they are while it loads and from one stretch of days to the next.
 */
export function Part({ title, room, state, instead, ...panel }: Omit<React.ComponentProps<typeof Panel>, 'titled' | 'below'> & {
  title: string
  /** What is drawn in it, for how much room that takes. */
  room: 'grid' | 'list' | 'chart' | 'split' | 'table' | 'rows'
  /** In place of an answer that was not asked for. */
  instead?: React.ReactNode
}) {
  const { range } = useAnalytics()
  const one = range.days === 1
  // One day is laid out in less room than many, so neither waits in the other's.
  const other = !!state.report && (state.report.range.days === 1) !== one
  return <section className={`an-report${one ? ' one' : ''}`} data-room={room} aria-label={title}>
    <h2>{title}</h2>
    {instead || <Panel {...panel} titled below state={other ? { ...state, report: null } : state} />}
  </section>
}
