import type React from 'react'
import { Agents } from '../reports/Agents'
import { Machines } from '../reports/Machines'
import { Sleep } from '../reports/Sleep'
import { Spending } from '../reports/Spending'
import { Work } from '../reports/Work'
import { Activity } from './Activity'
import { T3Usage } from './T3Usage'
import { AiUsage } from './AiUsage'
import { Development } from './Development'
import { Habits } from './Habits'
import { Overview } from './Overview'
import { ProxyHistory } from './Proxy'
import { Tools } from './Tools'

export type SectionId = 'overview' | 'work' | 'activity' | 'dev' | 'agents' | 'ai' | 't3-code' | 'tools' | 'cliproxy' | 'sleep' | 'habits' | 'spending' | 'machines'
export type Group = 'Overview' | 'Work' | 'AI' | 'Health' | 'Money' | 'Machines'

export interface AnalyticsSection { id: SectionId; group: Group; label: string; Section: React.ComponentType; proxyOnly?: boolean }

/** The page's sections, in the order they are offered; a group opens on its first. Each reads the page's dates through `useReport`. */
export const SECTIONS: AnalyticsSection[] = [
  { id: 'overview', group: 'Overview', label: 'Overview', Section: Overview },
  { id: 'work', group: 'Work', label: 'Summary', Section: Work },
  { id: 'activity', group: 'Work', label: 'Activity', Section: Activity },
  { id: 'dev', group: 'Work', label: 'Development', Section: Development },
  { id: 'agents', group: 'AI', label: 'Summary', Section: Agents },
  { id: 'ai', group: 'AI', label: 'AI usage', Section: AiUsage },
  { id: 't3-code', group: 'AI', label: 'T3 Code', Section: T3Usage },
  { id: 'tools', group: 'AI', label: 'MCP tools', Section: Tools },
  { id: 'cliproxy', group: 'AI', label: 'CLIProxy', Section: ProxyHistory, proxyOnly: true },
  { id: 'sleep', group: 'Health', label: 'Sleep', Section: Sleep },
  { id: 'habits', group: 'Health', label: 'Habits', Section: Habits },
  { id: 'spending', group: 'Money', label: 'Spending', Section: Spending },
  { id: 'machines', group: 'Machines', label: 'Machines', Section: Machines },
]
