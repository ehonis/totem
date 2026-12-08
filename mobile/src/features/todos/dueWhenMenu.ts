// The "Time of day" group in a due menu (the task page's Due row, the composer's due
// chip): one inline level, since native menus drop anything nested deeper. Picks come
// back as `when:<morning|midday|night>` or `when:any`.
import type { MenuAction } from '@react-native-menu/menu'
import { DUE_WHEN_DETAIL, DUE_WHEN_LABEL, DUE_WHEN_ORDER } from './format'
import type { DueWhen } from '../../lib/todos/types'

/** SF Symbols beside the web's Tabler sunrise, sun and moon (web/src/todos/taskIcons.tsx). */
const SYMBOL: Record<DueWhen, string> = { morning: 'sunrise', midday: 'sun.max', night: 'moon' }

export function dueWhenActions(current: DueWhen | null | undefined): MenuAction {
  return {
    id: 'due-when', title: 'Time of day', displayInline: true, subactions: [
      ...DUE_WHEN_ORDER.map((when): MenuAction => ({
        id: `when:${when}`, title: DUE_WHEN_LABEL[when], subtitle: DUE_WHEN_DETAIL[when], image: SYMBOL[when],
        state: current === when ? 'on' : 'off',
      })),
      ...(current ? [{ id: 'when:any', title: 'Any time', subtitle: 'That day' }] : []),
    ],
  }
}

/** The part of the day a `when:` pick names (null for Any time), or undefined for any other id. */
export function dueWhenPicked(id: string): DueWhen | null | undefined {
  if (id === 'when:any') return null
  const when = id.startsWith('when:') ? id.slice(5) : ''
  return when === 'morning' || when === 'midday' || when === 'night' ? when : undefined
}
