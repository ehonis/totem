import React from 'react'
import { Linking, StyleSheet, TextInput, View } from 'react-native'
import { outcome, useSecret, type SecretProps } from '../../lib/chat/useSecret'
import { alpha, colors } from '../../theme'
import { Press } from '../../ui/kit'
import { T } from '../../ui/Text'
import { TI, vc } from './ui'
import { IconShield } from './icons'

export default function SecretCard(props: SecretProps) {
  const { part, live } = props
  if (!live || part.status !== 'pending') return <T size={13} color={vc.soft}>{part.label} · {outcome[part.status]}</T>
  return <PrivateForm {...props} />
}

function PrivateForm(props: SecretProps) {
  const { part } = props
  const form = useSecret(props)
  if (form.done) return <T size={13} color={vc.soft}>{part.label} · {form.done}</T>
  const link = form.link
  return (
    <View style={st.card} accessibilityLabel="Private input">
      <View style={st.row}>
        <TI icon={IconShield} size={16} color={colors.amber} />
        <T size={14} weight={600} color={colors.text} style={{ flex: 1 }}>{part.label}</T>
      </View>
      <T size={14} color={colors.text}>{part.reason}</T>
      {link && <Press style={st.link} accessibilityRole="link" onPress={() => void Linking.openURL(link.href).catch(() => {})}>
        <T size={14} color={colors.text} style={{ textDecorationLine: 'underline' }}>Open {link.host} ↗</T>
      </Press>}
      <T size={13} color={vc.soft}>Kept out of chat. {form.note} Requests expire 15 minutes after Totem asks.</T>
      {part.fields.map(f => (
        <View key={f.name} style={{ gap: 4 }}>
          <T size={13} color={colors.text}>{f.label}{f.optional ? ' (optional)' : ''}</T>
          <View style={st.row}>
            <TextInput style={st.input} accessibilityLabel={f.label} secureTextEntry={f.secret && !form.shown[f.name]}
              autoComplete="off" textContentType="none" autoCapitalize="none" autoCorrect={false} spellCheck={false}
              maxLength={4096} editable={!form.busy} placeholder={f.placeholder} placeholderTextColor={vc.soft}
              value={form.values[f.name] || ''} onChangeText={v => form.edit(f.name, v)} />
            {f.secret && <Press style={st.button} accessibilityRole="button" onPress={() => form.toggle(f.name)}>
              <T size={13} color={vc.text}>{form.shown[f.name] ? 'Hide' : 'Show'}</T>
            </Press>}
          </View>
        </View>
      ))}
      {form.error ? <T size={13} color={colors.red} accessibilityRole="alert">{form.error}</T> : null}
      <View style={[st.row, { justifyContent: 'flex-end', flexWrap: 'wrap' }]}>
        <Press style={st.button} disabled={form.busy} accessibilityRole="button" onPress={() => void form.respond(false)}>
          <T size={13} color={vc.text}>Decline</T>
        </Press>
        <Press style={[st.button, { backgroundColor: colors.text, opacity: form.busy || !form.ready ? 0.5 : 1 }]}
          disabled={form.busy || !form.ready} accessibilityRole="button" onPress={() => void form.respond(true)}>
          <T size={13} weight={600} color={colors.bg}>Provide privately</T>
        </Press>
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  card: { marginVertical: 8, padding: 12, gap: 10, borderRadius: 12, borderWidth: 1, borderColor: alpha(colors.amber, 0.45), backgroundColor: alpha(colors.amber, 0.06) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { flex: 1, minHeight: 44, borderWidth: 1, borderColor: vc.line, borderRadius: 9, paddingHorizontal: 10, fontSize: 16, color: colors.text, backgroundColor: colors.bg },
  button: { minHeight: 44, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, borderColor: vc.line, justifyContent: 'center' },
})
