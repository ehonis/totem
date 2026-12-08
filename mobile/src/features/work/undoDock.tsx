// The app's Undo line, drawn in the dock that undoDockState.ts says he can see: the
// drawer's foot (AppDrawer) or the chat screen, over its composer (ChatScreen).
import React, { useCallback, useSyncExternalStore } from 'react'
import { View } from 'react-native'
import { UndoLine } from '../todos/detail/bits'
import { currentUndo, dockOf, isDrawerOpen, showUndo, subscribeUndo, type UndoDock } from './undoDockState'

export { showUndo, type DockedLine, type UndoDock } from './undoDockState'

/** The line, if it is drawn here: the drawer's foot (the default) or the chat screen. */
export function DockedUndo({ where = 'drawer' }: { where?: UndoDock }) {
  const undo = useSyncExternalStore(subscribeUndo, currentUndo, currentUndo)
  const open = useSyncExternalStore(subscribeUndo, isDrawerOpen, isDrawerOpen)
  const done = useCallback(() => showUndo(null), [])
  if (!undo || dockOf(undo, open) !== where) return null
  // On the chat screen it sits over the composer, spaced like the other rows docked there (HandoffBar's 6).
  return <View style={where === 'chat' ? { marginBottom: 8 } : { paddingTop: 8 }}><UndoLine undo={undo} onDone={done} /></View>
}
