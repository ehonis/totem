import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { COMMANDS } from '../shortcuts'
import { useCommand } from '../useShortcuts'
import { type QuickPanelId } from '../quickPanels'
import {
  getAiUsage,
  getAssistantUsage,
  getGithubRepos,
  getProductivity,
  getUsage,
  AuthError,
} from '../api'
import { useAiUsageLive } from '../useAiUsageLive'
import type { NavTarget } from '../router'
import {
  ACTIVITY_META,
  ACTIVITY_ORDER,
  CHANNEL_META,
  CHANNEL_ORDER,
  ComboActivityChart,
  fmtInt,
  fmtUsd,
  relTime,
  UsageChip,
} from '../usageMeta'
import { ProviderLogo } from '../chat/ui'
import { QuotaMeter } from './AiUsagePanel'
import { mainMeters, poolSubtitle, providerGroups, shortName, stateLabel } from '../usagePools'
import {
  Hi,
  ArrowPathIcon,
  BoltIcon,
  ChartBarIcon,
  ChevronRightIcon,
  FolderIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  WarnIcon,
} from '../icons'

const USAGE_SECTION = { tab: 'settings', sub: 'usage' }

interface UsageQuickPanelsProps {
  onNavigate: (target: NavTarget) => void
  onAuthError: () => void
}

function PanelSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="insight-skeleton" aria-label="Loading usage data">
      {Array.from({ length: rows }, (_, i) => (
        <div className="insight-skeleton-row" key={i}>
          <span />
          <span />
        </div>
      ))}
    </div>
  )
}

/** The quick panels, opened from More on the rail (Shell.tsx) or their shortcuts; each comes over its command. */
export default function UsageQuickPanels({ onNavigate, onAuthError }: UsageQuickPanelsProps) {
  const [open, setOpen] = useState<QuickPanelId | null>(null)
  const [limits, setLimits] = useState<any>(null)
  const [activity, setActivity] = useState<any>(null)
  const [repositories, setRepositories] = useState<any>(null)
  const [repoQuery, setRepoQuery] = useState('')
  const [errors, setErrors] = useState<Record<QuickPanelId, string | null>>({ limits: null, activity: null, repositories: null })
  const [busy, setBusy] = useState<QuickPanelId | null>(null)
  const repoSearchRef = useRef<HTMLInputElement>(null)
  // Live quota while this drawer is open — the stream is what makes the bars
  // move after a chat turn, instead of a 30s snapshot re-read.
  const { data: liveAi } = useAiUsageLive({ onAuthError, enabled: open === 'limits' })

  const fail = useCallback((panel: QuickPanelId, e: any) => {
    if (e instanceof AuthError) {
      onAuthError()
      return
    }
    setErrors((prev) => ({ ...prev, [panel]: e?.message || String(e) }))
  }, [onAuthError])

  const loadLimits = useCallback(async (refresh = false) => {
    setBusy('limits')
    try {
      // Monthly spend still comes from /api/usage. Live quota arrives on the
      // stream; a refresh=true here is the force-credential-refresh button.
      const [ai, usage] = await Promise.all([
        refresh ? getAiUsage(true) : Promise.resolve(null),
        getUsage().catch(() => null),
      ])
      setLimits((current: any) => ({ ai: ai || current?.ai || null, usage }))
      setErrors((prev) => ({ ...prev, limits: null }))
    } catch (e) {
      fail('limits', e)
    } finally {
      setBusy((current) => current === 'limits' ? null : current)
    }
  }, [fail])

  const loadActivity = useCallback(async () => {
    setBusy('activity')
    try {
      const [assistant, productivity] = await Promise.all([getAssistantUsage(), getProductivity()])
      setActivity({ assistant, productivity })
      setErrors((prev) => ({ ...prev, activity: null }))
    } catch (e) {
      fail('activity', e)
    } finally {
      setBusy((current) => current === 'activity' ? null : current)
    }
  }, [fail])

  const loadRepositories = useCallback(async (refresh = false) => {
    setBusy('repositories')
    try {
      setRepositories(await getGithubRepos(refresh))
      setErrors((prev) => ({ ...prev, repositories: null }))
    } catch (e) {
      fail('repositories', e)
    } finally {
      setBusy((current) => current === 'repositories' ? null : current)
    }
  }, [fail])

  useEffect(() => {
    if (open === 'limits') void loadLimits()
  }, [open, loadLimits])

  useEffect(() => {
    if (open === 'activity' && !activity && !errors.activity && busy !== 'activity') loadActivity()
    if (open === 'repositories' && !repositories && !errors.repositories && busy !== 'repositories') loadRepositories()
  }, [open, activity, repositories, errors, busy, loadActivity, loadRepositories])

  useEffect(() => {
    if (open !== 'limits' || !liveAi) return
    setLimits((current: any) => ({ ai: liveAi, usage: current?.usage || null }))
    setErrors((prev) => ({ ...prev, limits: null }))
  }, [open, liveAi])

  // Repository mode is intentionally keyboard-first. Opening it focuses and
  // selects the current query so the next keystroke replaces it immediately.
  useEffect(() => {
    if (open !== 'repositories') return
    const timer = window.setTimeout(() => {
      const input = repoSearchRef.current
      input?.focus({ preventScroll: true })
      input?.setSelectionRange(0, input.value.length)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null) }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const monthly = useMemo(() => limits?.usage ? (
    (limits.usage.services || [])
      .filter((service: any) => !service.error)
      .reduce((sum: number, service: any) => sum + (service.priceUsd || 0), 0)
  ) : null, [limits])

  const ai = activity?.assistant
  const prod = activity?.productivity
  const aiChannels = ai
    ? CHANNEL_ORDER.map((id) => [id, ai.byChannel?.[id] || 0] as const).filter(([, count]) => count > 0)
    : []
  const prodKinds = prod
    ? ACTIVITY_ORDER.map((id) => [id, prod.byKind?.[id] || 0] as const).filter(([, count]) => count > 0)
    : []
  const hasActivity = Boolean((ai?.total || 0) + (prod?.total || 0))

  const allRepos = repositories?.repos || []
  const repoResults = useMemo(() => {
    const query = repoQuery.trim().toLowerCase()
    if (!query) return { total: allRepos.length, shown: allRepos.slice(0, 5) }
    const matches = allRepos.filter((repo: any) => (
      repo.fullName?.toLowerCase().includes(query) ||
      repo.language?.toLowerCase().includes(query) ||
      repo.description?.toLowerCase().includes(query)
    ))
    return { total: matches.length, shown: matches.slice(0, 10) }
  }, [allRepos, repoQuery])

  const goToUsage = () => {
    setOpen(null)
    onNavigate(USAGE_SECTION)
  }

  useCommand(COMMANDS.quickLimits, () => setOpen('limits'))
  useCommand(COMMANDS.quickActivity, () => setOpen('activity'))
  useCommand(COMMANDS.quickRepositories, () => setOpen('repositories'))

  return (
    <>
      {open && (
        <section
          id={`usage-quick-${open}`}
          className="insight-panel"
          aria-label={open === 'limits' ? 'AI usage limits' : open === 'activity' ? 'AI usage and productivity' : 'Repositories'}
        >
          <header className="insight-panel-head">
            <div className="insight-panel-title">
              <Hi icon={open === 'limits' ? BoltIcon : open === 'activity' ? ChartBarIcon : FolderIcon} size={17} />
              <span>{open === 'limits' ? 'AI usage limits' : open === 'activity' ? 'AI usage and productivity' : 'Repositories'}</span>
            </div>
            <div className="insight-panel-actions">
              <button
                type="button"
                className="term-icon-btn"
                onClick={() => open === 'limits' ? loadLimits(true) : open === 'activity' ? loadActivity() : loadRepositories(true)}
                disabled={busy === open}
                title="Refresh"
                aria-label="Refresh usage data"
              >
                <Hi icon={ArrowPathIcon} size={16} className={busy === open ? 'spin' : ''} />
              </button>
              <button
                type="button"
                className="term-icon-btn"
                onClick={() => setOpen(null)}
                title="Minimize"
                aria-label="Minimize usage panel"
              >
                <Hi icon={MinusIcon} size={17} />
              </button>
            </div>
          </header>

          <div className="insight-panel-body">
            {errors[open] && !(open === 'limits' ? limits : open === 'activity' ? activity : repositories) ? (
              <div className="insight-error">
                <div className="inline-warn"><WarnIcon /> {errors[open]}</div>
                <button className="btn compact" onClick={() => open === 'limits' ? loadLimits(true) : open === 'activity' ? loadActivity() : loadRepositories(true)}>
                  Retry
                </button>
              </div>
            ) : open === 'limits' ? (
              !limits ? <PanelSkeleton />
                : !limits.ai?.ok ? (
                  <div className="insight-error">
                    <div className="inline-warn"><WarnIcon /> {limits.ai?.error || 'AI usage is unavailable.'}</div>
                    <button className="btn compact" onClick={() => loadLimits(true)}>Retry</button>
                  </div>
                ) : !providerGroups(limits.ai).length ? (
                  <div className="ov-empty">No AI accounts discovered. Configure tracked accounts from Usage settings.</div>
                ) : (
                  <>
                    <div className="insight-summary">
                      <div><b>{(limits.ai.accounts || []).filter((a: any) => !a.hidden).length}</b><small>accounts</small></div>
                      {/* A price per service undercounts two seats of one provider. */}
                      {!(limits.ai.pools || []).some((p: any) => p.total > 1) && <div><b>{fmtUsd(monthly)}</b><small>per month</small></div>}
                      <span>Updated {relTime(limits.ai.updatedAt) || 'just now'}</span>
                    </div>
                    {limits.ai.proxy?.configured && limits.ai.proxy.reachable === false && (
                      <div className="inline-warn"><WarnIcon /> CLIProxy is not answering. These are its last readings.</div>
                    )}
                    <div className="ov-quota-list">
                      {providerGroups(limits.ai).map((group) => (
                        <div className="prov-block" key={group.backend}>
                          <div className="prov-head">
                            <span className="usage-name">
                              <ProviderLogo driver={group.backend} name={group.name} size={16} />
                              {group.name}
                            </span>
                            {poolSubtitle(group) && <span className="pill usage-plan">{poolSubtitle(group)}</span>}
                          </div>
                          {group.accounts.map((account) => {
                            const tightest = mainMeters(account).sort((a, b) => (a.remainingPct as number) - (b.remainingPct as number))[0]
                            const state = stateLabel(account)
                            return (
                              <div key={account.id} className={`prov-acct s-${account.state || 'ok'}`}>
                                {group.accounts.length > 1 && (
                                  <div className="prov-acct-head">
                                    <span title={account.email || undefined}>{shortName(account, group.accounts)}</span>
                                    <span className="muted">{state || account.plan || ''}</span>
                                  </div>
                                )}
                                {account.state === 'disabled' ? null
                                  : tightest ? <QuotaMeter meter={tightest} compact />
                                    : <div className="muted prov-note">{account.state === 'error' ? (account.error || 'Could not be read') : 'No windows reported.'}</div>}
                              </div>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  </>
                )
            ) : open === 'activity' ? (
              !activity ? <PanelSkeleton rows={4} />
                : !hasActivity ? (
                  <div className="ov-empty">No activity logged yet. Chat with Totem or create or complete a todo, habit, or event to start the history.</div>
                ) : (
                  <>
                    <div className="ov-activity-stats insight-activity-stats">
                      <div className="ov-bignum up"><b>{fmtInt(ai?.today || 0)}</b><small>AI chats today</small></div>
                      <div className="ov-bignum up"><b>{fmtInt(ai?.total || 0)}</b><small>AI all-time</small></div>
                      <div className="ov-bignum down"><b>{fmtInt(prod?.today || 0)}</b><small>actions today</small></div>
                      <div className="ov-bignum down"><b>{fmtInt(prod?.completed || 0)}</b><small>completed</small></div>
                      <div className="ov-bignum down"><b>{fmtInt(prod?.created || 0)}</b><small>created</small></div>
                    </div>
                    <ComboActivityChart
                      height={180}
                      top={{ daily: ai?.daily, order: CHANNEL_ORDER, meta: CHANNEL_META, label: 'AI chat', unit: 'request' }}
                      bottom={{ daily: prod?.daily, order: ACTIVITY_ORDER, meta: ACTIVITY_META, label: 'Productivity', unit: 'action' }}
                    />
                    <div className="ov-activity-legend">
                      {aiChannels.length > 0 && (
                        <div className="chan-row">
                          <span className="usage-row-label">▲ AI chat</span>
                          {aiChannels.map(([id, count]) => (
                            <UsageChip key={id} sm color={CHANNEL_META[id]?.color} icon={CHANNEL_META[id]?.icon} label={CHANNEL_META[id]?.label || id} count={count} />
                          ))}
                        </div>
                      )}
                      {prodKinds.length > 0 && (
                        <div className="chan-row">
                          <span className="usage-row-label">▼ Productivity</span>
                          {prodKinds.map(([id, count]) => (
                            <UsageChip key={id} sm color={ACTIVITY_META[id]?.color} icon={ACTIVITY_META[id]?.icon} label={ACTIVITY_META[id]?.label || id} count={count} />
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )
            ) : (
              !repositories ? <PanelSkeleton rows={5} />
                : !allRepos.length ? (
                  <div className="ov-empty">No repositories found. Check the GitHub connection from the Code view.</div>
                ) : (
                  <>
                    <label className="repo-quick-search">
                      <Hi icon={MagnifyingGlassIcon} size={16} />
                      <input
                        ref={repoSearchRef}
                        type="search"
                        value={repoQuery}
                        onChange={(e) => setRepoQuery(e.target.value)}
                        placeholder="Search repositories"
                        aria-label="Search repositories"
                      />
                    </label>
                    <div className="repo-quick-caption">
                      {repoQuery.trim()
                        ? `${repoResults.total.toLocaleString()} matching ${allRepos.length.toLocaleString()} repositories`
                        : `5 most recently pushed of ${allRepos.length.toLocaleString()}`}
                    </div>
                    {!repoResults.shown.length ? (
                      <div className="ov-empty">No repositories match “{repoQuery}”. Try a name, owner, language, or description.</div>
                    ) : (
                      <div className="ov-repo-list repo-quick-list">
                        {repoResults.shown.map((repo: any) => (
                          <a className="ov-repo" key={repo.fullName} href={repo.url} target="_blank" rel="noreferrer">
                            <span className="ov-repo-main">
                              <span className="ov-repo-name"><span className="ov-repo-owner">{repo.owner}/</span>{repo.name}</span>
                              {repo.description && <span className="repo-quick-description">{repo.description}</span>}
                            </span>
                            <span className="repo-quick-meta">
                              {repo.language && <span className="ov-repo-lang">{repo.language}</span>}
                              <span>{relTime(new Date(repo.pushedAt).getTime())}</span>
                            </span>
                          </a>
                        ))}
                      </div>
                    )}
                  </>
                )
            )}
          </div>

          <footer className="insight-panel-foot">
            <button
              type="button"
              className="ov-card-link"
              onClick={open === 'repositories' ? () => { setOpen(null); onNavigate('dev') } : goToUsage}
            >
              {open === 'repositories' ? 'Open Dev' : 'Open full usage'} <Hi icon={ChevronRightIcon} size={13} />
            </button>
          </footer>
        </section>
      )}
    </>
  )
}
