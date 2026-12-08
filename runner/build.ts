// The runner as a computer gets it: runner/totem-runner.ts with its types
// stripped, a plain script that the computer's own Node 22+ runs as
// totem-runner.mjs (no type stripping needed there, whatever its Node).
//
// Used twice: the desktop app's build (desktop/src-tauri/build.rs) writes it into
// Cargo's OUT_DIR for include_str!, and the bridge serves it at
// /api/hosts/runner.mjs (hosts/http.ts).
//
//   node runner/build.ts <out file>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join } from 'node:path'
import { isEntry } from '../scripts/is-entry.ts'

export const RUNNER_SOURCE_FILE = join(import.meta.dirname, 'totem-runner.ts')

/**
 * TypeScript source → the same program as plain JavaScript. `strip` mode only
 * blanks out type syntax (line and column numbers stay put); anything that is
 * not erasable throws, as it would when Node runs the .ts file itself.
 * stripTypeScriptTypes is still marked experimental (Node 22 and 24), so its
 * one-time warning is kept out of the bridge's log.
 */
export function stripTypes(source) {
  const emit = process.emitWarning
  process.emitWarning = function (warning, ...rest) {
    if (String(warning?.message ?? warning).includes('stripTypeScriptTypes')) return
    return emit.call(process, warning, ...rest)
  }
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' })
  } finally {
    process.emitWarning = emit
  }
}

/** The runner script a computer runs, as text. */
export function runnerScript(file = RUNNER_SOURCE_FILE) {
  return stripTypes(readFileSync(file, 'utf8'))
}

if (isEntry(import.meta.url)) {
  const out = process.argv[2]
  if (!out) {
    console.error('usage: node runner/build.ts <out file>')
    process.exit(2)
  }
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, runnerScript())
}
