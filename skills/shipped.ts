// skills/shipped.ts — every version of a built-in skill that Totem has shipped, as
// fingerprints, so an install can tell its own copy from an edited one.
//
// Seeds are copied once and never merged (skills/store.ts), so an install that is a year
// old holds the seed of a year ago. Compared with today's seed that copy looks edited,
// and it is not. `shipped-versions.json` keeps a hash of each version ever shipped, and
// of each description on its own; only hashes, never the old words.
//
// Changed a seed? `node skills/shipped.ts --record` adds its hashes. `seeds.test.ts`
// fails until that is done. Entries are only ever added.

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isEntry } from '../scripts/is-entry.ts'
import { normalizeCommand, parseSkillFile, slugify } from './format.ts'

export type ShippedVersions = Record<string, { versions: string[], descriptions: string[] }>

const HERE = dirname(fileURLToPath(import.meta.url))
const VERSIONS_FILE = join(HERE, 'shipped-versions.json')

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20)
const words = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim()

/**
 * What a skill file says, whichever way it was written down. Saving a skill rewrites its
 * frontmatter (an empty `requires` goes, a command gets its slash), so the hash is over
 * the fields, not the text. `enabled` is left out: switching a skill off is not an edit.
 */
export function skillFingerprint(text: string): string {
  const { meta, body } = parseSkillFile(text)
  const requires = (Array.isArray(meta.requires) ? meta.requires : []).map((r) => slugify(r))
  return hash([
    words(meta.name),
    words(meta.description),
    slugify(meta.icon || meta.iconName, 'sparkles'),
    normalizeCommand(meta.command),
    meta.mode === 'fill' ? 'fill' : 'send',
    requires,
    body.replace(/\r\n/g, '\n').trim(),
  ])
}

export const descriptionFingerprint = (description: unknown) => hash(words(description))

export function readShippedVersions(): ShippedVersions {
  try { return JSON.parse(readFileSync(VERSIONS_FILE, 'utf8')) } catch { return {} }
}

/** Adds one version of a seed to `versions`, in place. */
export function recordVersion(versions: ShippedVersions, id: string, text: string) {
  const entry = (versions[id] ||= { versions: [], descriptions: [] })
  const whole = skillFingerprint(text)
  const description = descriptionFingerprint(parseSkillFile(text).meta.description)
  if (!entry.versions.includes(whole)) entry.versions.push(whole)
  if (!entry.descriptions.includes(description)) entry.descriptions.push(description)
}

export function writeShippedVersions(versions: ShippedVersions) {
  const sorted = Object.fromEntries(Object.entries(versions).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(VERSIONS_FILE, `${JSON.stringify(sorted, null, 2)}\n`)
}

if (isEntry(import.meta.url) && process.argv.includes('--record')) {
  const versions = readShippedVersions()
  for (const id of readdirSync(join(HERE, 'seeds'))) {
    recordVersion(versions, id, readFileSync(join(HERE, 'seeds', id, 'SKILL.md'), 'utf8'))
  }
  writeShippedVersions(versions)
}
