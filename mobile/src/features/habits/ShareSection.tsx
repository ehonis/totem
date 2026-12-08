// "Shared with" in the habit sheet (HabitsView.tsx ShareSection on the web): who a
// habit is shared with, each with their link, and a line to add someone. The link
// goes out through the share sheet, so it can be texted straight from here.
import React, { useState } from 'react'
import { Share, StyleSheet, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Press } from '../../ui/kit'
import { confirm } from '../../ui/menu'
import { ArrowPathIcon, Hi, LinkIcon, TrashIcon } from '../../lib/icons'
// Heroicons' link-slash, which react-native-heroicons lacks: the web's glyph for "stop sharing".
import Unlink from 'lucide-react-native/icons/unlink'
import { shareHabit, unshareHabit, updateSharePerson } from '../../lib/api'
import { getBaseUrl } from '../../lib/connection'
import { pushToast } from '../../lib/toast'
import { sharedWith, shareLink, type SharesPayload } from '../../lib/habits/shares'
import { Field, FieldInput } from './form'
import { setHabitShares, useHabitShares } from './store'
import type { Habit } from './logic'

export default function ShareSection({ habit }: { habit: Habit }) {
  const shares = useHabitShares()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const people = sharedWith(shares, habit.id)

  const run = async (fn: () => Promise<SharesPayload>, then?: (next: SharesPayload) => void) => {
    setBusy(true)
    try { const next = await fn(); setHabitShares(next); then?.(next) } catch (e: any) { pushToast(e.message) } finally { setBusy(false) }
  }
  const send = async (url: string) => {
    try { await Share.share({ message: url }) } catch {
      await Clipboard.setStringAsync(url).catch(() => {})
      pushToast('Link copied.', 'success')
    }
  }
  const add = () => {
    const who = name.trim()
    if (!who) return
    void run(() => shareHabit(habit.id, who), (next) => {
      setName('')
      const p = next.people.find((x) => x.name.toLowerCase() === who.toLowerCase())
      if (p) void send(shareLink(p, getBaseUrl()))
    })
  }

  return (
    <Field
      label="Shared with"
      hint="They get a link: they tick their own day, leave a note, and see your marks and this week's notes on this habit, with no account. You hear when they finish; they can turn on a ping for when you do. One link per name, for every habit you share with them."
    >
      {people.map((p) => {
        const url = shareLink(p, getBaseUrl())
        return (
          <View key={p.id} style={s.row}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size={14} weight={600} numberOfLines={1}>{p.name}</T>
              <T size={11.5} muted numberOfLines={1}>
                {p.lastSeenAt ? `Opened ${new Date(p.lastSeenAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : 'Not opened yet'}
                {p.devices > 0 ? ' · notifications on' : ''}
              </T>
            </View>
            <Btn compact icon={LinkIcon} title="Send link" onPress={() => void send(url)} style={{ minHeight: 40 }} />
            <Press
              haptic
              hitSlop={6}
              disabled={busy}
              accessibilityLabel={`Give ${p.name} a new link`}
              style={s.icon}
              onPress={async () => {
                if (await confirm(`Give ${p.name} a new link?`, { message: 'The old one stops working at once.', confirmLabel: 'New link' })) void run(() => updateSharePerson(p.id, 'rotate'))
              }}
            >
              <Hi icon={ArrowPathIcon} size={18} color={colors.muted} />
            </Press>
            <Press
              haptic
              hitSlop={6}
              disabled={busy}
              accessibilityLabel={`End ${p.name}’s link`}
              style={s.icon}
              onPress={async () => {
                if (await confirm(`End ${p.name}’s link?`, { message: `It stops working for every habit you share with ${p.name}, and their marks are deleted.`, confirmLabel: 'End link' })) void run(() => updateSharePerson(p.id, 'remove'))
              }}
            >
              <Hi icon={TrashIcon} size={18} color={colors.muted} />
            </Press>
            <Press
              haptic
              hitSlop={6}
              disabled={busy}
              accessibilityLabel={`Stop sharing ${habit.name} with ${p.name}`}
              style={s.icon}
              onPress={() => void run(() => unshareHabit(habit.id, p.id))}
            >
              <Unlink size={18} color={colors.muted} strokeWidth={1.5} />
            </Press>
          </View>
        )
      })}
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <FieldInput value={name} onChangeText={setName} placeholder="Their name, e.g. Alex" maxLength={40} returnKeyType="done" onSubmitEditing={add} accessibilityLabel="Share with" />
        </View>
        <Btn compact title={busy ? 'Sharing…' : 'Share'} onPress={add} disabled={busy || !name.trim()} style={{ minHeight: 40 }} />
      </View>
    </Field>
  )
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  icon: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
})
