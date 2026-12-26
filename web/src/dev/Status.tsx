import React from 'react'
import { relTime } from '../usageMeta'

// How every state on the Dev tab is drawn: a dot and its word. Red is for something
// broken now, amber for running or waiting, green for good, grey for the rest.
export type Tone = 'success' | 'failure' | 'pending' | 'neutral'

export function Dot({ tone }: { tone: Tone }) {
  return <span className={`dev-dot dev-dot-${tone}`} aria-hidden="true" />
}

export function Status({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className="dev-inline"><Dot tone={tone} />{children}</span>
}

export const ago = (iso?: string | null) => (iso ? relTime(new Date(iso).getTime()) : null)
