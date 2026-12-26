// Settings → Skills (web SkillsView.tsx): every prompt Totem runs, the built-in
// ones included, each a Markdown file on the server. The list switches a skill on
// or off in place; a row opens its editor (app/settings/skill.tsx).
import React, { useCallback, useMemo, useState } from 'react'
import { View } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { AuthError, getSkills, updateSkill } from '../../../lib/api'
import { Hi, PlusIcon } from '../../../lib/icons'
import { isEdited, scheduleWords } from '../../../lib/components/settings/skillRows'
import { iconFor } from '../../../lib/studio'
import { pushError } from '../../../lib/toast'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn } from '../../../ui/kit'
import { Failed, Link, Loading, Notice, Row, Section, Switch, copy } from '../ui'

export const openSkill = (id: string) => router.push({ pathname: '/settings/skill', params: { id } })
export const newSkill = () => router.push({ pathname: '/settings/skill', params: { new: '1' } })

function SkillRow({ skill, busy, onToggle }: { skill: any; busy: boolean; onToggle: (on: boolean) => void }) {
  const Icon = iconFor(skill.iconName, skill.kind === 'seeded' ? 'sparkles' : 'command')
  const on = skill.enabled !== false
  const schedule = scheduleWords(skill)
  return (
    <Row
      title={skill.name}
      icon={<Hi icon={Icon} size={17} color={colors.muted} />}
      onPress={() => openSkill(skill.id)}
      chevron
      control={<Switch value={on} disabled={busy} label={`${on ? 'Turn off' : 'Turn on'} ${skill.name}`} onChange={onToggle} />}
      description={
        <View style={{ gap: 3 }}>
          <T size={12.5} muted numberOfLines={1} lineHeight={17}>{skill.description || 'No description'}</T>
          {skill.command || schedule || isEdited(skill) ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10 }}>
              {skill.command ? <T size={12} mono muted>{skill.command}</T> : null}
              {schedule ? <T size={12} muted>{schedule}</T> : null}
              {isEdited(skill) ? <T size={12} color={colors.accent}>Edited</T> : null}
            </View>
          ) : null}
        </View>
      }
    />
  )
}

export default function SkillsPane(_: { target?: string }) {
  const [payload, setPayload] = useState<any>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(() => {
    getSkills().then((p) => { setPayload(p); setError('') }).catch((e: any) => {
      if (!(e instanceof AuthError)) setError(e?.message || 'Could not load skills.')
    })
  }, [])
  // On focus, so an edit made in the editor shows on the way back.
  useFocusEffect(load)

  const skills: any[] = payload?.skills || []
  // Yours first, as the web lists them, so New skill is at the top.
  const [seeded, mine] = useMemo(() => [skills.filter((s) => s.kind === 'seeded'), skills.filter((s) => s.kind !== 'seeded')], [skills])

  async function toggle(skill: any, enabled: boolean) {
    setBusy(skill.id)
    // Flip it at once; the server's answer replaces the list either way.
    setPayload((p: any) => p && { ...p, skills: p.skills.map((s: any) => (s.id === skill.id ? { ...s, enabled } : s)) })
    try {
      const next = await updateSkill(skill.id, { enabled })
      if (next?.skills) setPayload(next)
    } catch (e: any) {
      pushError(e?.message || 'That did not work.')
      load()
    } finally {
      setBusy(null)
    }
  }

  if (!payload) return error ? <Failed title="Couldn’t load the skills" error={error} onRetry={load} /> : <Loading />

  return (
    <>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Section id="skills" title="Yours" action={<Btn compact icon={PlusIcon} title="New skill" onPress={newSkill} />}>
        {mine.length ? mine.map((s) => <SkillRow key={s.id} skill={s} busy={busy === s.id} onToggle={(v) => void toggle(s, v)} />) : (
          <Row
            title="None yet"
            description="Write one here, or change a skill that ships with Totem."
          />
        )}
      </Section>

      <Section
        title="Ships with Totem"
        description={
          <View style={{ gap: 6, alignItems: 'flex-start' }}>
            <T size={12.5} muted lineHeight={17}>The instructions Totem runs. Each is a Markdown file on the server, so your own editor works too.</T>
            {payload.dir ? <Link title="Copy the folder path" onPress={() => void copy(payload.dir, 'Folder path copied')} /> : null}
          </View>
        }
      >
        {seeded.length ? seeded.map((s) => <SkillRow key={s.id} skill={s} busy={busy === s.id} onToggle={(v) => void toggle(s, v)} />) : (
          <Row
            title="No default skills"
            description="You deleted them all. New ones still arrive when Totem ships them."
          />
        )}
      </Section>
    </>
  )
}
