import { useState } from 'react'
import { answerSecret } from './api'
import { getState } from './store'
import type { SecretPart } from './types'

export type SecretProps = { part: SecretPart; messageId: string; live: boolean }
export const outcome = { provided: 'Provided', declined: 'Declined', expired: 'Expired', pending: 'Expired' }

export function useSecret({ part, messageId }: SecretProps) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const ready = part.fields.every(f => f.optional || values[f.name]) && Object.values(values).some(Boolean)
  const link = part.url ? new URL(part.url) : null
  const note = part.delivery === 'file'
    ? 'The agent can read your input in private files on the Totem server. Totem removes them when this reply ends or after one hour.'
    : `Totem can fill one password field on ${link?.origin}. Only continue if you trust this site and the agent.`

  async function respond(provide: boolean) {
    const id = getState().activeId
    if (busy || !id || (provide && !ready)) return
    setBusy(true)
    setShown({})
    setError('')
    const supplied = Object.fromEntries(Object.entries(values).filter(([, v]) => v))
    setValues({})
    try {
      await answerSecret(id, messageId, part.id, provide ? supplied : undefined)
      setDone(provide ? outcome.provided : outcome.declined)
    } catch (e) {
      const status = (e as { status?: number }).status
      if (status === 409) setDone(outcome.expired)
      else setError(status === 403 ? 'Check your approval code in Settings, then re-enter your input.' : 'Could not confirm delivery. Check the chat before entering anything again.')
    } finally { setBusy(false) }
  }
  return {
    ready, busy, done, error, link, note, respond, shown, values,
    edit: (name: string, value: string) => setValues(v => ({ ...v, [name]: value })),
    toggle: (name: string) => setShown(s => ({ ...s, [name]: !s[name] })),
  }
}
