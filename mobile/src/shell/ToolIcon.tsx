// The same glyphs as Overview and the web Productivity strip.
import React from 'react'
import { IconChecklist, IconCalendarEvent, IconFlame, IconListCheck } from '../lib/components/overview/icons'
import { colors } from '../theme'
import type { ProductivityApp } from './routes'

const TOOLS = {
  todos: IconChecklist,
  calendar: IconCalendarEvent,
  habits: IconFlame,
  lists: IconListCheck,
}

export function ToolIcon({ app, size = 22, color = colors.text }: { app: ProductivityApp; size?: number; color?: string }) {
  const Icon = TOOLS[app]
  return <Icon size={size} strokeWidth={1.75} color={color} />
}
