import { IconShield } from './icons'
import { TI } from './ui'
import { outcome, useSecret, type SecretProps } from './useSecret'

export default function SecretCard(props: SecretProps) {
  const { part, live } = props
  if (!live || part.status !== 'pending') return <div className="vc-approval settled">{part.label} · {outcome[part.status]}</div>
  return <PrivateForm {...props} />
}

function PrivateForm(props: SecretProps) {
  const { part } = props
  const form = useSecret(props)
  if (form.done) return <div className="vc-approval settled">{part.label} · {form.done}</div>
  return (
    <form className="vc-approval pending vc-secret" autoComplete="off" aria-label="Private input"
      onKeyDown={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); void form.respond(true) }}>
      <div className="vc-approval-head">
        <span className="vc-approval-icon"><TI icon={IconShield} size={16} /></span>
        <strong className="vc-approval-title">{part.label}</strong>
      </div>
      <div>{part.reason}</div>
      {form.link && <a href={form.link.href} target="_blank" rel="noopener noreferrer">Open {form.link.host} ↗</a>}
      <div className="vc-secret-note">Kept out of chat. {form.note} Requests expire 15 minutes after Totem asks.</div>
      {part.fields.map(f => (
        <div key={f.name}>
          <label htmlFor={part.id + f.name}>{f.label}{f.optional && ' (optional)'}</label>
          <div className="vc-secret-field">
            <input id={part.id + f.name} type={f.secret && !form.shown[f.name] ? 'password' : 'text'}
              autoComplete={f.secret ? 'new-password' : 'off'} autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={4096}
              disabled={form.busy} placeholder={f.placeholder} value={form.values[f.name] || ''}
              onChange={e => form.edit(f.name, e.target.value)} />
            {f.secret && <button type="button" className="vc-approval-btn" aria-label={`${form.shown[f.name] ? 'Hide' : 'Show'} ${f.label}`}
              onClick={() => form.toggle(f.name)}>{form.shown[f.name] ? 'Hide' : 'Show'}</button>}
          </div>
        </div>
      ))}
      {form.error && <div role="alert">{form.error}</div>}
      <div className="vc-approval-actions">
        <button type="button" className="vc-approval-btn" disabled={form.busy} onClick={() => void form.respond(false)}>Decline</button>
        <button type="submit" className="vc-approval-btn primary" disabled={form.busy || !form.ready}>Provide privately</button>
      </div>
    </form>
  )
}
