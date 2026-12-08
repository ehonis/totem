// A platform file (X.ios.tsx, X.web.tsx) must never load itself. Metro resolves
// `./X` to the platform file first, so `X.ios.tsx` importing `./X` imports itself,
// and anything it re-exports from there recurses. Home's slider did (#338), which
// no typecheck, node test or web export showed. This resolves imports the way Metro
// does for each platform and fails on:
//   - a platform file whose own import resolves to itself (`./X` from X.ios.tsx,
//     or `.` / `./` from an index.ios.tsx);
//   - one hop round: a platform file imports a module that imports the platform
//     file's base name back (X.ios.tsx → ./shared → ./X, which is X.ios.tsx again).
//
// Limits, so nobody reads more into a pass than it gives: imports are found with a
// regular expression, not a parser (an import in a comment counts; one built from a
// template string does not); only relative paths are followed, not aliases or
// packages; `import type` and `export type` are skipped, since Babel erases them;
// and cycles longer than one hop through another module are not looked for.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mjs']
const PLATFORM_FILE = /\.(ios|android|web|native)\.(tsx?|jsx?)$/

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else yield p
  }
}

/** Where Metro sends `spec` from `from` when bundling for `platform`. */
export function resolveFor(from, spec, platform) {
  const base = resolve(dirname(from), spec)
  const tries = [base]
  for (const stem of [base, join(base, 'index')]) {
    for (const ext of EXTS) tries.push(`${stem}.${platform}${ext}`, `${stem}.native${ext}`, `${stem}${ext}`)
  }
  return tries.find((p) => existsSync(p) && statSync(p).isFile()) ?? null
}

const SPEC = String.raw`(\.{1,2}(?:\/[^'"]*)?)`
const STATIC = new RegExp(String.raw`^\s*(?:import|export)\b[^;'"]*?(?:from\s*)?['"]` + SPEC + `['"]`, 'gm')
const DYNAMIC = new RegExp(String.raw`\b(?:import|require)\s*\(\s*['"]` + SPEC + `['"]`, 'g')

/** The relative specifiers a source loads at run time. */
export function runtimeImports(source) {
  const out = []
  for (const [stmt, spec] of source.matchAll(STATIC)) {
    if (!/^\s*(?:import|export)\s+type\b/.test(stmt)) out.push(spec)
  }
  for (const [, spec] of source.matchAll(DYNAMIC)) out.push(spec)
  return out
}

/** What is wrong with the platform files under `root`, one line each. */
export function platformProblems(root) {
  const problems = []
  let checked = 0
  const rel = (p) => p.slice(root.length + 1)
  for (const file of files(root)) {
    const m = PLATFORM_FILE.exec(file)
    if (!m) continue
    checked++
    const platform = m[1] === 'native' ? 'ios' : m[1]
    for (const spec of runtimeImports(readFileSync(file, 'utf8'))) {
      const target = resolveFor(file, spec, platform)
      if (target === file) { problems.push(`${rel(file)} imports '${spec}', which is itself`); continue }
      // Only source files go on (not a JSON file or an image).
      if (!target || !/\.(tsx?|jsx?|mjs)$/.test(target)) continue
      // One hop: does the module it loads load this file back (for this platform)?
      for (const back of runtimeImports(readFileSync(target, 'utf8'))) {
        if (resolveFor(target, back, platform) === file) problems.push(`${rel(file)} → ${rel(target)} → '${back}', which is ${rel(file)} again`)
      }
    }
  }
  return { problems, checked }
}

test('no platform file loads itself, directly or one hop round', () => {
  const { problems, checked } = platformProblems(SRC)
  assert.ok(checked > 3, 'found the platform files')
  assert.deepEqual(problems, [])
})

test('the check sees each shape it promises', () => {
  const root = mkdtempSync(join(tmpdir(), 'platform-imports-'))
  try {
    const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
    // A direct self-import, and a type-only one (fine).
    put('a/Level.ios.tsx', "import { Head } from './Level'\nimport type { P } from './Level'\n")
    put('a/Level.tsx', 'export const Head = 1\n')
    // An index file loading its own folder.
    put('b/index.ios.tsx', "export * from '.'\n")
    put('c/index.web.tsx', "const x = require('./')\n")
    // One hop round, through a shared module.
    put('d/Slider.ios.tsx', "import { snap } from './sliderShared'\n")
    put('d/sliderShared.ts', "import { Base } from './Slider'\nexport const snap = 1\n")
    put('d/Slider.tsx', 'export const Base = 1\n')
    // The fixed shape: both import a third file that imports neither.
    put('e/Ok.ios.tsx', "import { h } from './OkHead'\nimport type { T } from './Ok'\n")
    put('e/OkHead.tsx', 'export const h = 1\n')
    put('e/Ok.tsx', "import { h } from './OkHead'\n")
    const { problems } = platformProblems(root)
    assert.deepEqual(problems.sort(), [
      "a/Level.ios.tsx imports './Level', which is itself",
      "b/index.ios.tsx imports '.', which is itself",
      "c/index.web.tsx imports './', which is itself",
      "d/Slider.ios.tsx → d/sliderShared.ts → './Slider', which is d/Slider.ios.tsx again",
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
