import { describe, expect, it } from 'vitest'
import { resolveTarget, toRoute, withDefaults } from './router'

describe('Productivity', () => {
  it('opens on Tasks', () => {
    expect(withDefaults(toRoute('productivity'))).toMatchObject({ tab: 'productivity', app: 'todos' })
    expect(resolveTarget(toRoute('overview'), 'productivity')).toMatchObject({ app: 'todos' })
  })

  it('still opens on the app the landing pref or the last visit names', () => {
    expect(withDefaults(toRoute('productivity'), 'habits')).toMatchObject({ app: 'habits' })
    expect(resolveTarget(toRoute('overview'), 'productivity', { app: 'calendar' })).toMatchObject({ app: 'calendar' })
  })
})
