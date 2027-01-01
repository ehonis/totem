// analytics/sections/index.ts — every section `/api/analytics/<section>` answers.
// Adding one: a function here, and what the bridge must hand it in `inputs` (bridge.ts).
import type { Section } from '../sources.ts'
import { t3Usage } from './t3.ts'
import { agentTime, aiUsage, connectors, cost, models, workPattern } from './chats.ts'
import { development, habits, shipped, sleep, spending, tasks } from './days.ts'
import { activity, tools } from './logs.ts'
import { fleetPower, limits, proxy } from './machines.ts'

export const SECTIONS: Record<string, Section> = {
  tools, activity, habits, 'ai-usage': aiUsage, 't3-code': t3Usage, proxy, development,
  'work-pattern': workPattern, shipped, cost, limits, sleep, tasks,
  'agent-time': agentTime, models, connectors, 'fleet-power': fleetPower, spending,
}
