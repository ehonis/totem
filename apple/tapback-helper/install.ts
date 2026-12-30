#!/usr/bin/env node
// Build and install "Totem Tapback", the helper that sends tapbacks for the
// Messages tab (TotemTapback.applescript says why it is its own app).
//
//   node apple/tapback-helper/install.ts            build into ~/Applications
//   node apple/tapback-helper/install.ts --remove   delete it again
//   --no-launch                                      install without starting it
//
// macOS only. After installing, on the Mac itself (a Screen Sharing session will do):
//   1. System Settings → Privacy & Security → Accessibility → + → ~/Applications/Totem Tapback.app
//   2. macOS asks twice: Totem (node) may control Totem Tapback, and Totem Tapback
//      may control System Events. Allow both.
// Rebuilding changes the app's signature, so macOS asks for the Accessibility
// grant again; there is no reason to rebuild unless this script changes.

import { execFileSync } from 'node:child_process'
import { renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isEntry } from '../../scripts/is-entry.ts'

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
export const HELPER_NAME = 'Totem Tapback'
export const HELPER_BUNDLE_ID = 'com.totem.tapback'
export const helperPath = (home = homedir()) => join(home, 'Applications', `${HELPER_NAME}.app`)

// Ended by path and waited for, never asked by Apple Event: a quit sent from a
// terminal needs an Automation grant (a prompt at the Mac), and replacing the
// bundle under a running helper would leave the old script answering. It keeps
// no state, so nothing is lost.
// pgrep reads an extended regex: the path is escaped, so a home folder with + ( [
// in it still matches (an unescaped one errors, which would read as "not running").
const escapeRegex = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
function quitRunning(app) {
  const pattern = escapeRegex(`${app}/Contents/MacOS/`)
  const running = () => { try { execFileSync('pgrep', ['-f', pattern], { stdio: 'ignore' }); return true } catch { return false } }
  // Signalled on every pass: Totem's status check may launch it again meanwhile.
  for (let i = 0; i < 50 && running(); i++) {
    try { execFileSync('pkill', ['-f', pattern], { stdio: 'ignore' }) } catch {}
    execFileSync('sleep', ['0.1'])
  }
  if (running()) throw new Error(`${HELPER_NAME} is still running. End it with: pkill -f "Totem Tapback.app/Contents/MacOS/" (or in Activity Monitor), then run this again.`)
}

function main() {
  if (process.platform !== 'darwin') {
    console.error('The tapback helper is for macOS (it drives the Messages app).')
    process.exit(1)
  }
  const app = helperPath()
  if (process.argv.includes('--remove')) {
    quitRunning(app)
    // Unregistered first, so no stale Launch Services entry answers to its name later.
    try { execFileSync(LSREGISTER, ['-u', app], { stdio: 'ignore' }) } catch {}
    rmSync(app, { recursive: true, force: true })
    console.log(`Removed ${app}. Remove it from Privacy & Security → Accessibility too.`)
    return
  }
  const source = join(dirname(fileURLToPath(import.meta.url)), 'TotemTapback.applescript')
  execFileSync('mkdir', ['-p', dirname(app)])
  // Built in a staging folder and swapped in only once it is signed, so a failed
  // build leaves the working helper where it was. The staged name must end in
  // .app: osacompile writes a bare compiled script (no bundle, -s ignored) otherwise.
  const stagingDir = join(dirname(app), '.totem-tapback-staging')
  const staged = join(stagingDir, `${HELPER_NAME}.app`)
  rmSync(stagingDir, { recursive: true, force: true })
  execFileSync('mkdir', ['-p', stagingDir])
  // -s: stay open, so Totem talks to one running copy rather than launching it each time.
  execFileSync('osacompile', ['-s', '-o', staged, source], { stdio: 'inherit' })
  const plist = join(staged, 'Contents', 'Info.plist')
  execFileSync('plutil', ['-replace', 'CFBundleIdentifier', '-string', HELPER_BUNDLE_ID, plist])
  execFileSync('plutil', ['-replace', 'CFBundleName', '-string', HELPER_NAME, plist])
  // No Dock icon: it is a background helper.
  execFileSync('plutil', ['-replace', 'LSUIElement', '-bool', 'YES', plist])
  execFileSync('plutil', ['-replace', 'NSAppleEventsUsageDescription', '-string', 'Totem Tapback presses Messages’ Tapback buttons when you react from Totem, and marks a conversation read when you send a read receipt.', plist])
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', staged], { stdio: 'inherit' })
  quitRunning(app)
  rmSync(app, { recursive: true, force: true })
  renameSync(staged, app)
  rmSync(stagingDir, { recursive: true, force: true })
  // The rebuilt app has a new signature, so an old grant no longer counts, yet its
  // switch would still look on. Clearing this app's own entry makes it read off.
  try { execFileSync('tccutil', ['reset', 'Accessibility', HELPER_BUNDLE_ID], { stdio: 'ignore' }) } catch {}
  if (!process.argv.includes('--no-launch')) execFileSync('open', ['-g', app])
  console.log(`Installed ${app}.
Next, on the Mac:
  1. System Settings → Privacy & Security → Accessibility → + → ${app}
  2. React to a message from Totem once; allow the two prompts that follow.
Totem shows the reaction buttons once the helper answers.`)
}

if (isEntry(import.meta.url)) main()
