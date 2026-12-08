// logs/approvals.ts — reusable conversation leases an MCP model cannot approve.
//
// The requester receives a random approvalSessionId but never the one-time code.
// The owner activates the lease out of band. Once active, the same conversation may
// authorize multiple inbox actions; every authorized use slides the inactivity
// deadline forward. The lease remains auditable and can be revoked immediately.
//
// The one-time code is only a proof while `oneTimeCodes()` says so. It travels in a
// notification, and the notification ledger is a file under data/ that agents can
// read, so once an approval code is set (auth/approval-code.ts) the code is not
// shown, not sent, and not accepted: the owner approves in Totem, with the code.

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID, randomInt, timingSafeEqual } from 'node:crypto'

export const APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired', 'revoked']

const SCHEMA_VERSION = 2
const DEFAULT_TTL_MS = 60 * 60 * 1000
const MAX_PENDING = 10
const MAX_KEEP = 200

const makeCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
const actorKey = (value) => String(value || 'unknown').trim().toLowerCase()

function codeMatches(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8')
  const y = Buffer.from(String(b ?? ''), 'utf8')
  if (x.length !== y.length || x.length === 0) return false
  return timingSafeEqual(x, y)
}

function iso(value) {
  return Number.isFinite(value) ? new Date(value).toISOString() : null
}

export interface ApprovalStoreOptions {
  file?: string
  ttlMs?: number
  log?: (message: string) => void
  now?: () => number
  onRequest?: ((lease: any) => unknown) | null
  oneTimeCodes?: () => Promise<boolean>
}

export type ApprovalStore = ReturnType<typeof createApprovalStore>

export function createApprovalStore({ file, ttlMs = DEFAULT_TTL_MS, log = () => {}, now = Date.now, onRequest = null, oneTimeCodes = async () => true }: ApprovalStoreOptions = {}) {
  if (!file) throw new Error('createApprovalStore needs a file')
  let queue: Promise<unknown> = Promise.resolve()

  function withLock<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = queue.then(fn)
    queue = next.then(() => {}, () => {})
    return next
  }

  async function readAll() {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      return Array.isArray(parsed?.grants) ? parsed.grants : []
    } catch { return [] }
  }

  // While one-time codes are off, none is kept on disk either: the file is
  // readable by agents, and a code in it is only waiting for codes to come back.
  async function writeAll(grants) {
    if (!(await oneTimeCodes())) for (const lease of grants) if (lease.code) lease.code = null
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify({ grants: grants.slice(-MAX_KEEP), updatedAt: new Date(now()).toISOString() }, null, 2))
    await rename(tmp, file)
  }

  const isLease = (row) => row?.schemaVersion === SCHEMA_VERSION && row?.kind === 'session'

  function expire(grants) {
    const at = now()
    let changed = false
    for (const lease of grants) {
      if (isLease(lease) && (lease.status === 'pending' || lease.status === 'approved') && lease.expiresAt <= at) {
        lease.status = 'expired'
        changed = true
      } else if (!isLease(lease) && lease.status === 'pending' && lease.expiresAt <= at) {
        lease.status = 'expired'
        changed = true
      }
    }
    return changed
  }

  const publicView = (lease) => ({
    approvalSessionId: lease.id,
    kind: lease.kind,
    status: lease.status,
    explanation: lease.explanation,
    why: lease.why,
    requestedBy: lease.requestedBy,
    requestedAt: iso(lease.requestedAt),
    expiresAt: iso(lease.expiresAt),
    useCount: Number(lease.useCount || 0),
    ...(lease.target ? { target: lease.target } : {}),
    ...(lease.decidedAt ? { decidedAt: iso(lease.decidedAt) } : {}),
    ...(lease.lastUsedAt ? { lastUsedAt: iso(lease.lastUsedAt) } : {}),
    ...(lease.denyReason ? { denyReason: lease.denyReason } : {}),
    ...(lease.revokeReason ? { revokeReason: lease.revokeReason } : {}),
    ...(!isLease(lease) ? { legacy: true } : {}),
  })

  const ownerView = (lease, codes = true) => ({
    ...publicView(lease),
    code: codes && isLease(lease) && lease.status === 'pending' ? lease.code : null,
  })

  const CODES_OFF = 'one-time codes are off on this Totem: the owner approves sessions in Totem → Logs, not by reading out a code'

  async function request({ explanation, why, requestedBy = 'unknown' }: { explanation?: string; why?: string; requestedBy?: string }) {
    const what = String(explanation || '').trim()
    const reason = String(why || '').trim()
    const requester = actorKey(requestedBy)
    if (what.length < 8) throw new Error('explanation is required: say plainly what this session may do')
    if (reason.length < 8) throw new Error('why is required: say why this session needs approval')

    return withLock(async () => {
      const grants = await readAll()
      expire(grants)
      const existing = grants.find((lease) => (
        isLease(lease)
        && lease.status === 'pending'
        && actorKey(lease.requestedBy) === requester
        && lease.explanation === what.slice(0, 2000)
        && lease.why === reason.slice(0, 2000)
      ))
      if (existing) {
        await writeAll(grants)
        return { ...publicView(existing), reused: true }
      }

      const pending = grants.filter((lease) => isLease(lease) && lease.status === 'pending').length
      if (pending >= MAX_PENDING) throw new Error(`too many approvals already waiting (${pending}) — clear them in the dashboard first`)

      const requestedAt = now()
      const lease = {
        schemaVersion: SCHEMA_VERSION,
        id: randomUUID(),
        kind: 'session',
        code: (await oneTimeCodes()) ? makeCode() : null,
        status: 'pending',
        explanation: what.slice(0, 2000),
        why: reason.slice(0, 2000),
        requestedBy: requester.slice(0, 64),
        requestedAt,
        expiresAt: requestedAt + ttlMs,
        decidedAt: null,
        lastUsedAt: null,
        useCount: 0,
        denyReason: null,
        revokeReason: null,
      }
      grants.push(lease)
      await writeAll(grants)
      log(`approval session ${lease.id.slice(0, 8)} requested by ${lease.requestedBy}`)
      try { await onRequest?.(ownerView(lease, await oneTimeCodes())) } catch (error) { log(`approval notify failed: ${error?.message || error}`) }
      return publicView(lease)
    })
  }

  async function approve({ approvalSessionId = null, grantId = null, code = null } = {}) {
    const id = approvalSessionId || grantId
    if (code && !(await oneTimeCodes())) {
      if (!id) throw new Error(CODES_OFF)
      code = null
    }
    return withLock(async () => {
      const grants = await readAll()
      expire(grants)
      const lease = grants.find((row) => (
        isLease(row)
        && row.status === 'pending'
        && ((id && row.id === id) || (code && codeMatches(row.code, code)))
      ))
      if (!lease) { await writeAll(grants); throw new Error('no pending approval matches that session id or code') }
      lease.status = 'approved'
      lease.decidedAt = now()
      lease.expiresAt = now() + ttlMs
      await writeAll(grants)
      log(`approval session ${lease.id.slice(0, 8)} approved`)
      return publicView(lease)
    })
  }

  async function deny({ approvalSessionId = null, grantId = null, code = null, reason = '' } = {}) {
    const id = approvalSessionId || grantId
    if (code && !(await oneTimeCodes())) {
      if (!id) throw new Error(CODES_OFF)
      code = null
    }
    return withLock(async () => {
      const grants = await readAll()
      expire(grants)
      const lease = grants.find((row) => (
        isLease(row)
        && row.status === 'pending'
        && ((id && row.id === id) || (code && codeMatches(row.code, code)))
      ))
      if (!lease) { await writeAll(grants); throw new Error('no pending approval matches that session id or code') }
      lease.status = 'denied'
      lease.decidedAt = now()
      lease.denyReason = String(reason || '').slice(0, 500) || null
      await writeAll(grants)
      log(`approval session ${lease.id.slice(0, 8)} denied`)
      return publicView(lease)
    })
  }

  async function revoke({ approvalSessionId, reason = '' }: { approvalSessionId?: string; reason?: string } = {}) {
    return withLock(async () => {
      const grants = await readAll()
      expire(grants)
      const lease = grants.find((row) => isLease(row) && row.id === approvalSessionId && row.status === 'approved')
      if (!lease) { await writeAll(grants); throw new Error('no active approval session matches that id') }
      lease.status = 'revoked'
      lease.decidedAt = now()
      lease.revokeReason = String(reason || '').slice(0, 500) || null
      await writeAll(grants)
      log(`approval session ${lease.id.slice(0, 8)} revoked`)
      return publicView(lease)
    })
  }

  async function authorize({ approvalSessionId, code = null, requestedBy = 'unknown' }: { approvalSessionId?: string; code?: string | null; requestedBy?: string } = {}) {
    const requester = actorKey(requestedBy)
    const codes = await oneTimeCodes()
    return withLock(async () => {
      const grants = await readAll()
      expire(grants)
      const lease = grants.find((row) => row.id === approvalSessionId)
      if (!lease) { await writeAll(grants); throw new Error('no approval session exists for that id — call totem_request_approval first') }
      if (!isLease(lease)) { await writeAll(grants); throw new Error('that legacy approval cannot authorize a session — request a new approval session') }
      if (actorKey(lease.requestedBy) !== requester) {
        await writeAll(grants)
        throw new Error(`that approval session belongs to ${lease.requestedBy}, not ${requester}`)
      }

      if (lease.status === 'pending' && code && !codes) { await writeAll(grants); throw new Error(CODES_OFF) }
      if (lease.status === 'pending' && code && codeMatches(lease.code, code)) {
        lease.status = 'approved'
        lease.decidedAt = now()
      }
      if (lease.status === 'pending') { await writeAll(grants); throw new Error(`still waiting on the owner's approval for session ${lease.id}`) }
      if (lease.status === 'denied') { await writeAll(grants); throw new Error(`The owner denied this session${lease.denyReason ? `: ${lease.denyReason}` : ''} — do not retry it`) }
      if (lease.status === 'revoked') { await writeAll(grants); throw new Error(`The owner revoked this session${lease.revokeReason ? `: ${lease.revokeReason}` : ''} — request a new one if more work is needed`) }
      if (lease.status === 'expired') { await writeAll(grants); throw new Error('that approval session expired after one hour of inactivity — request a new one') }
      if (lease.status !== 'approved') { await writeAll(grants); throw new Error(`approval session is not active (${lease.status})`) }

      lease.useCount = Number(lease.useCount || 0) + 1
      lease.lastUsedAt = now()
      lease.expiresAt = now() + ttlMs
      await writeAll(grants)
      log(`approval session ${lease.id.slice(0, 8)} authorized use ${lease.useCount}`)
      return publicView(lease)
    })
  }

  async function list({ status = null, limit = 50 } = {}) {
    const codes = await oneTimeCodes()
    return withLock(async () => {
      const grants = await readAll()
      if (expire(grants) || (!codes && grants.some((lease) => lease.code))) await writeAll(grants)
      const rows = grants
        .filter((lease) => !status || lease.status === status)
        .sort((a, b) => b.requestedAt - a.requestedAt)
        .slice(0, limit)
        .map((lease) => ownerView(lease, codes))
      return {
        grants: rows,
        pending: grants.filter((lease) => isLease(lease) && lease.status === 'pending').length,
        active: grants.filter((lease) => isLease(lease) && lease.status === 'approved').length,
      }
    })
  }

  async function status({ approvalSessionId = null, grantId = null } = {}) {
    const id = approvalSessionId || grantId
    return withLock(async () => {
      const grants = await readAll()
      if (expire(grants)) await writeAll(grants)
      const lease = grants.find((row) => row.id === id)
      return lease ? publicView(lease) : null
    })
  }

  return { file, request, approve, deny, revoke, authorize, list, status }
}
