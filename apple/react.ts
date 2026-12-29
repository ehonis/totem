// Tapbacks from Totem, through the Totem Tapback helper (tapback-helper/).
//
// With SIP on, the only way to react is to press Messages' own Tapback buttons,
// and ⌘T only reaches a chat's newest message. So:
//   - only the six classic kinds, only on the chat's newest message;
//   - checked again right before the helper runs (a message arriving in between
//     would take the reaction instead) and refused if the newest has moved;
//   - one reaction at a time (the helper drives one window);
//   - confirmed from chat.db afterwards: the right row, on the right message.
//     A row on another message is reported as such, never as success.
// Messages toggles: the same tapback again takes it off (a 3xxx row).

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const HELPER_NAME = 'Totem Tapback'
const BUTTONS = { love: 'heart', like: 'thumbsUp', dislike: 'thumbsDown', laugh: 'ha', emphasize: 'exclamation', question: 'questionMark' }
const CODES = { love: 2000, like: 2001, dislike: 2002, laugh: 2003, emphasize: 2004, question: 2005 }
export const REACTION_KINDS = Object.keys(BUTTONS)

export class ReactError extends Error {
  declare code: string
  declare status: number
  constructor(message, { code = 'react_failed', status = 502 } = {}) {
    super(message)
    this.code = code
    this.status = status
  }
}

const SCRIPT = `on run argv
  tell application "${HELPER_NAME}" to return react(item 1 of argv, item 2 of argv, item 3 of argv)
end run`
const READY = `tell application "${HELPER_NAME}"
  return (helperVersion() as text) & " " & (ready() as text)
end tell`
const ASK = `ignoring application responses
  tell application "${HELPER_NAME}" to askForAccess()
end ignoring`
const INSTALLER = fileURLToPath(new URL('./tapback-helper/install.ts', import.meta.url))
const ACCESSIBILITY_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
// TotemTapback.applescript's helperVersion(): an older helper is asked to be reinstalled.
export const HELPER_VERSION = '3'

// What stands between the owner and reacting, for the page's setup steps:
// install the helper, replace an old one, allow it on the Mac, or answer a
// dialog waiting there.
type Step = 'install' | 'update' | 'allow' | 'waiting'
const NOT_INSTALLED = { available: false, step: 'install' as Step, reason: 'Install the Totem Tapback helper on the Mac to react from here.' }
const OUTDATED = { available: false, step: 'update' as Step, reason: 'The Totem Tapback helper is out of date. Set up reactions again to replace it.' }

const AUTOMATION_REFUSED = 'The Mac refused one of the two permissions. Under Privacy & Security → Automation there, let Totem (it may be listed as node) control Totem Tapback, and Totem Tapback control System Events.'

export function createReactor({
  messages, platform = process.platform, home = homedir(), exec = execFile,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), confirmMs = 8000,
}: { messages?: any; platform?: string; home?: string; exec?: (...args: any[]) => any; sleep?: (ms: number) => Promise<unknown>; confirmMs?: number } = {}) {
  const app = join(home, 'Applications', `${HELPER_NAME}.app`)
  let cached = null
  // The helper's request for its place on the Accessibility list was held up by a dialog.
  let askAgain = false
  let chain: Promise<unknown> = Promise.resolve()

  function osascript(args, input, timeout) {
    return new Promise<string>((resolve, reject) => {
      const child = exec('osascript', ['-', ...args], { timeout }, (err, stdout, stderr) => {
        if (err) reject(Object.assign(new Error(err.killed ? 'timed out' : String(stderr || err.message).trim()), { stderr: err.killed ? 'timed out' : String(stderr || '') }))
        else resolve(String(stdout || '').trim())
      })
      child.stdin?.end(input)
    })
  }

  // Whether reactions can be offered: the helper is installed and answers that
  // it may script the Messages window. Asked at most once a minute.
  async function status({ fresh = false } = {}) {
    if (platform !== 'darwin') return { available: false, reason: 'Reactions need Totem on a Mac.' }
    if (!existsSync(app)) return NOT_INSTALLED
    if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.value
    let value: { available: boolean; step?: Step; reason?: string }
    try {
      const [version, ready] = (await osascript([], READY, 15_000)).split(/\s+/)
      value = version !== HELPER_VERSION
        ? OUTDATED
        : ready === 'true'
          ? { available: true }
          : { available: false, step: 'allow', reason: 'Allow Totem Tapback in System Settings → Privacy & Security → Accessibility on the Mac.' }
    } catch (e) {
      const err = explain(e)
      // Only "doesn't understand helperVersion" means an old helper. Anything else
      // (a timeout, a dialog waiting at the Mac) is said as it is: reinstalling
      // would also cost the Accessibility grant.
      const raw = String(e?.stderr || e?.message || '').trim().slice(0, 160)
      // `allow` is only ever the Accessibility switch: anything else is said in full,
      // since its fix is somewhere else (a dialog, or the Automation list).
      value = err.code === 'helper_outdated' ? OUTDATED : {
        available: false,
        step: 'waiting',
        reason: raw === 'timed out'
          ? 'The Totem Tapback helper did not answer within 15 s. Check the Mac for a dialog waiting on you.'
          : err.code === 'react_failed' ? `The Totem Tapback helper did not answer (${raw || 'no reason given'}). Check the Mac for a dialog waiting on you.`
            // Asking whether it is ready goes through System Events; Messages is only asked about on a reaction.
            : err.code === 'automation_denied' ? AUTOMATION_REFUSED : err.message,
      }
    }
    if (askAgain && value.step === 'allow') { askAgain = false; void osascript([], ASK, 15_000).catch(() => {}) }
    cached = { at: Date.now(), value }
    return value
  }

  function explain(e) {
    const s = String(e?.stderr || e?.message || '')
    if (s === 'timed out') return new ReactError('Totem Tapback did not answer within 30 s. The reaction may still go through; check the chat before trying again, and check the Mac for a dialog waiting on you.', { code: 'timeout', status: 504 })
    if (/-1743|Not authori[sz]ed/i.test(s)) return new ReactError('macOS has not allowed Totem to use Totem Tapback, or Totem Tapback to use Messages. Allow it under Privacy & Security → Automation on the Mac.', { code: 'automation_denied', status: 403 })
    if (/assistive|accessibility|-1719|-25211/i.test(s)) return new ReactError('Totem Tapback is not allowed to control the Mac. Add it under Privacy & Security → Accessibility.', { code: 'accessibility_denied', status: 403 })
    if (/-600|isn.t running/i.test(s)) return new ReactError('Messages is not running on the Mac.', { code: 'messages_unavailable', status: 503 })
    if (/-1708|doesn.t understand the .?helperVersion/i.test(s)) return new ReactError('The Totem Tapback helper is out of date. Set up reactions again to replace it.', { code: 'helper_outdated', status: 503 })
    if (/not available/i.test(s)) return new ReactError('Messages does not offer that tapback on this message.', { code: 'unavailable', status: 409 })
    return new ReactError(`Messages did not take the reaction: ${s.slice(0, 200) || 'no reason given'}`)
  }

  async function reactNow({ chat, messageId, kind }) {
    const target = messages.newestMessage(chat)
    if (!target) throw new ReactError('That conversation has no messages to react to.', { code: 'unknown_chat', status: 404 })
    if (Number(messageId) !== target.id) {
      throw new ReactError('Only the newest message can take a reaction from Totem. A newer one has arrived; react to that, or use your iPhone.', { code: 'not_newest', status: 409 })
    }
    const mine = messages.myTapback(chat, target.guid)
    const removing = mine === CODES[kind]
    const want = removing ? CODES[kind] + 1000 : CODES[kind]
    const after = messages.maxRowid()
    const info = messages.getChat(chat)
    const url = `sms://open?groupid=${encodeURIComponent(info.identifier)}`
    try {
      await osascript([info.guid, url, BUTTONS[kind]], SCRIPT, 30_000)
    } catch (e) {
      cached = null
      throw explain(e)
    }
    for (let waited = 0; waited < confirmMs; waited += 400) {
      await sleep(400)
      // Every chat, not just this one: Messages may have opened another.
      const rows = messages.myTapbacksAfter(null, after)
      if (rows.some((r) => r.amt === want && r.target === target.guid && r.chatId === target.chatId)) return { ok: true, removed: removing, messageId: target.id }
      // Only the kind just pressed counts: a tapback made on the phone in another chat meanwhile is not ours.
      const elsewhere = rows.find((r) => r.chatId !== target.chatId && r.amt === want)
      if (elsewhere) throw new ReactError(`Messages put the reaction in another conversation (${messages.getChat(elsewhere.chatId)?.title || 'unknown'}). Check it on your phone.`, { code: 'wrong_chat', status: 409 })
      // Same chat, same kind, another message: ⌘T reached the wrong bubble.
      const stray = rows.find((r) => r.chatId === target.chatId && r.amt === want && r.target !== target.guid)
      if (stray) throw new ReactError('Messages put the reaction on a different message. Check the conversation on your phone.', { code: 'wrong_message', status: 409 })
    }
    throw new ReactError('Messages has not recorded the reaction yet. It may still arrive; check before trying again.', { code: 'unconfirmed', status: 504 })
  }

  // For the page's status read: the last answer at once (never waiting on the
  // helper), with a fresh probe started in the background when it is old.
  // It waits at most `waitMs` for a probe already under way (a healthy helper
  // answers in well under a second), so the tab is never held up by a stuck one.
  let probing = null
  async function statusNow({ waitMs = 1500, fresh = false } = {}) {
    if (platform !== 'darwin') return { available: false, reason: 'Reactions need Totem on a Mac.' }
    if (!existsSync(app)) return NOT_INSTALLED
    // `fresh`: asked to look again (the owner just allowed the helper), so it waits longer, on the one probe.
    if (fresh || !cached || Date.now() - cached.at > 60_000) {
      if (!probing) probing = status({ fresh: true }).catch(() => {}).finally(() => { probing = null })
      if (fresh || !cached) await Promise.race([probing, sleep(fresh ? 4000 : waitMs)])
    }
    return cached?.value || { available: false, checking: true, reason: 'Checking the Totem Tapback helper…' }
  }

  // The owner's "Set up reactions": build the helper when it is missing or old,
  // open the Accessibility list on the Mac, and have the helper ask for its place
  // on it. A helper that is current is never rebuilt, since that costs the grant.
  // The switch itself is macOS's, and only he can turn it on, at the Mac.
  let settingUp: Promise<any> | null = null
  function setup(): Promise<any> {
    if (platform !== 'darwin') return Promise.reject(new ReactError('Reactions need Totem on a Mac.', { code: 'unavailable', status: 503 }))
    settingUp ||= (async () => {
      const now: any = await status({ fresh: true })
      if (now.available) return now
      if (now.step === 'install' || now.step === 'update') {
        await new Promise<void>((resolve, reject) => exec(process.execPath, [INSTALLER], { timeout: 120_000 }, (err, _out, stderr) => {
          if (err) reject(new ReactError(`The Totem Tapback helper could not be installed: ${String(stderr || err.message).trim().slice(0, 200)}`, { code: 'install_failed' }))
          else resolve()
        }))
        cached = null
      }
      await new Promise<void>((resolve) => exec('open', [ACCESSIBILITY_PANE], { timeout: 10_000 }, () => resolve()))
      await osascript([], ASK, 15_000).catch(() => { askAgain = true }) // a dialog waiting at the Mac: the status says so
      return status({ fresh: true })
    })().finally(() => { settingUp = null })
    return settingUp
  }

  return {
    status,
    statusNow,
    setup,
    react({ chat, messageId, kind }) {
      if (!BUTTONS[kind]) return Promise.reject(new ReactError(`"${kind}" is not one of the tapbacks Totem can send (${REACTION_KINDS.join(', ')}).`, { code: 'bad_kind', status: 400 }))
      const run = chain.then(async () => {
        const s = await status()
        if (!s.available) throw new ReactError(s.reason, { code: 'unavailable', status: 503 })
        return reactNow({ chat, messageId, kind })
      })
      chain = run.catch(() => {})
      return run
    },
  }
}
