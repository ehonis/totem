// Settings → Providers › Computers (web/src/hosts/HostsSection.tsx; docs/agent-hosts.md):
// the owner's other computers that can run a chat's AI, how each is, a pairing code
// for one more, and Remove. Pairing itself happens on that computer: the desktop
// app's "Run AI on this computer", or the runner script with the code shown here.
import React, { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import Laptop from 'lucide-react-native/icons/laptop'
import Server from 'lucide-react-native/icons/server'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn } from '../../../ui/kit'
import { confirm } from '../../../ui/menu'
import { pushToast } from '../../../lib/toast'
import { ACCESS_NAMES, createPairing, fetchHosts, hostStatus, platformName, removeHost, type Host, type HostsList } from '../../../lib/hosts'
import { Code, Note, Pill, Row, Section } from '../ui'

function useHostsList() {
  const [data, setData] = useState<HostsList | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => fetchHosts().then((d) => { setData(d); setError('') }, (e) => setError(String(e?.message || e))), [])
  // While the pane is open: on focus and every 20 seconds, so a computer going to sleep shows.
  useFocusEffect(useCallback(() => {
    void load()
    const t = setInterval(() => { void load() }, 20_000)
    return () => clearInterval(t)
  }, [load]))
  return { data, error, load }
}

function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const left = Math.max(0, until - now)
  return <T size={12} muted>{left ? `Expires in ${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}` : 'Expired'}</T>
}

export function ComputersSection() {
  const { data, error, load } = useHostsList()
  const [pair, setPair] = useState<{ code: string; expiresAt: number } | null>(null)
  const [busy, setBusy] = useState('')
  const hosts: Host[] = data?.hosts || []

  async function addOne() {
    setBusy('pair')
    try { setPair(await createPairing()) } catch (e: any) { pushToast(e?.message || String(e)) } finally { setBusy('') }
  }
  async function remove(h: Host) {
    if (!(await confirm(`Remove ${h.name}?`, { message: 'Its runner stops, and chats that ran there move to Totem’s server with their next message.', confirmLabel: 'Remove' }))) return
    setBusy(h.id)
    try { await removeHost(h.id); await load() } catch (e: any) { pushToast(e?.message || String(e)) } finally { setBusy('') }
  }

  return (
    <Section
      id="computers"
      title="Computers"
      description="Chats can run their AI on your other computers, with their own Claude Code or Codex, files and shell. The chat, its history and approvals stay here."
      footer={error ? <Note text={error} error /> : undefined}
    >
      <Row
        title="Totem server"
        icon={<Server size={18} color={colors.muted} strokeWidth={1.75} />}
        description={`${data?.server.name ? `${data.server.name} · ` : ''}every account above. Where chats run unless you pick a computer.`}
      />
      {hosts.map((h) => {
        const st = hostStatus(h)
        return (
          <Row
            key={h.id}
            id={`computer-${h.id}`}
            title={h.name}
            icon={<Laptop size={18} color={h.online ? colors.text : colors.muted} strokeWidth={1.75} />}
            description={`${platformName(h.platform)} · ${st.text}`}
            status={
              <View style={{ flexDirection: 'row', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                <Pill label={h.online ? 'Online' : 'Offline'} tone={st.tone === 'ok' ? 'ok' : st.tone === 'warn' ? 'warn' : undefined} />
                {/* Said by its runner: a computer that never connected has not said yet. */}
                {h.runnerVersion ? <Pill label={`Up to ${ACCESS_NAMES[h.maxAccess] || h.maxAccess}`} /> : null}
              </View>
            }
            control={<Btn kind="danger" title="Remove" disabled={busy === h.id} onPress={() => void remove(h)} />}
          />
        )
      })}
      {pair ? (
        <Row
          id="computers-pair"
          title="Pairing code"
          stacked
          description="On that computer: open the Totem desktop app and switch on Run AI on this computer (it pairs itself), or run the runner script with this code."
          control={
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Code>{pair.code}</Code>
                <Btn title="Copy" onPress={() => { void Clipboard.setStringAsync(pair.code).then(() => pushToast('Copied', 'success')) }} />
              </View>
              <Countdown until={pair.expiresAt} />
            </View>
          }
        />
      ) : (
        <Row
          title="Add a computer"
          tone="accent"
          icon={<Laptop size={16} color={colors.accent} strokeWidth={1.75} />}
          description={hosts.length ? undefined : 'Get a code for one; pairing happens on that computer.'}
          disabled={busy === 'pair'}
          onPress={() => void addOne()}
        />
      )}
      {!data && !error ? <Row title="Loading…" /> : null}
    </Section>
  )
}

export default ComputersSection
