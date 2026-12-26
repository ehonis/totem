import React, { useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { NOTE_MAX } from '../../../../lib/feed/taste/model'
import { colors } from '../../../../theme'
import { T } from '../../../../ui/Text'
import { tasteStyles as ts } from './styles'

/** A note under a taste card (the web's NoteBox), wrapping as it grows: Save keeps it, Cancel closes it. */
export default function NoteBox({ initial, placeholder, onSave, onClose }: {
  initial: string
  placeholder: string
  onSave: (text: string) => Promise<void> | void
  onClose: () => void
}) {
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { await onSave(text); onClose() } catch { /* the screen said why */ } finally { setBusy(false) }
  }
  return (
    <View style={ts.note}>
      <TextInput
        autoFocus value={text} maxLength={NOTE_MAX} placeholder={placeholder} placeholderTextColor={colors.muted}
        accessibilityLabel={placeholder} onChangeText={(t) => setText(t.replace(/\n/g, ' '))} onSubmitEditing={() => void save()} returnKeyType="done"
        multiline submitBehavior="submit"
        style={ts.noteInput}
      />
      <Pressable style={ts.noteBtn} onPress={onClose} accessibilityRole="button"><T style={ts.actText}>Cancel</T></Pressable>
      <Pressable style={[ts.noteBtn, ts.noteSave]} onPress={() => void save()} disabled={busy} accessibilityRole="button">
        <T size={13} weight={600} color={colors.bg}>Save</T>
      </Pressable>
    </View>
  )
}
