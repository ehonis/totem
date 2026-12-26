import React, { useEffect, useRef } from 'react'
import TodosView from './TodosView'
import CalendarView from './CalendarView'
import HabitsView from './HabitsView'
import ListsView from './ListsView'
import { IconChecklist, IconFlame, IconListCheck, IconCalendarEvent } from './overview/icons'
import '../productivity/kit.css'

// Use the same glyphs as Overview's shortcuts to these tools.
const APPS = [
  { id: 'todos', label: 'Tasks', Icon: IconChecklist, View: TodosView },
  { id: 'habits', label: 'Habits', Icon: IconFlame, View: HabitsView },
  { id: 'lists', label: 'Lists', Icon: IconListCheck, View: ListsView },
  { id: 'calendar', label: 'Calendar', Icon: IconCalendarEvent, View: CalendarView },
]

interface ProductivityViewProps {
  app: string
  onApp: (id: string) => void
  onAuthError: () => void
}

export default function ProductivityView({ app, onApp, onAuthError }: ProductivityViewProps) {
  const active = APPS.find((a) => a.id === app) || APPS[0]
  // The strip scrolls once there are more apps than fit a phone, so landing on one
  // directly (a saved link, `g a`) has to bring its own tab into view - otherwise you
  // arrive on Calendar looking at the Tasks tab.
  const activeTab = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [active.id])

  return (
    <div className="productivity">
      <div className="app-tabs" role="tablist" aria-label="Productivity apps">
        {APPS.map((a) => (
          <button
            key={a.id}
            ref={active.id === a.id ? activeTab : undefined}
            role="tab"
            aria-selected={active.id === a.id}
            className={`app-tab ${active.id === a.id ? 'active' : ''}`}
            onClick={() => onApp(a.id)}
          >
            <a.Icon className="app-tab-ico" size={17} stroke={1.75} aria-hidden="true" />
            <span>{a.label}</span>
          </button>
        ))}
      </div>
      <div className="app-panel">
        <active.View onAuthError={onAuthError} />
      </div>
    </div>
  )
}
