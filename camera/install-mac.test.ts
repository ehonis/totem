// The macOS installer, run for real against a temporary HOME.
//
// The engine it installs is a copy, away from the checkout, so a file the
// installer forgets shows up only on the installed scripts. launchctl is always
// a stand-in: the real one acts on the logged-in user's agents whatever HOME says.

import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { photo } from './fixtures.ts'

const REPO = fileURLToPath(new URL('..', import.meta.url))

let root: string
let checkout: string
let home: string
let lib: string
let launchctlCalls: string

const script = (path: string, body: string) => writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'install-mac-'))
  checkout = join(root, 'checkout')
  home = join(root, 'home')
  lib = join(home, '.local', 'lib', 'totem-camera')
  launchctlCalls = join(root, 'launchctl.log')
  await cp(join(REPO, 'camera'), join(checkout, 'camera'), { recursive: true })
  await cp(join(REPO, 'scripts', 'is-entry.ts'), join(checkout, 'scripts', 'is-entry.ts'))
  // The node running this test, not whichever one with-node.sh would find first.
  await script(join(checkout, 'camera', 'with-node.sh'), `exec '${process.execPath}' "$@"`)
  await mkdir(home)
  await mkdir(join(root, 'bin'))
  await script(join(root, 'bin', 'uname'), 'echo Darwin')
  await script(join(root, 'bin', 'plutil'), 'exit 0')
  await script(join(root, 'bin', 'launchctl'), `echo "$@" >> '${launchctlCalls}'`)
})

afterEach(() => rm(root, { recursive: true, force: true }))

const install = () => spawnSync(join(checkout, 'camera', 'mac', 'install-mac.sh'), ['--local-only'], {
  encoding: 'utf8',
  env: { HOME: home, PATH: `${join(root, 'bin')}:${process.env.PATH}` },
})

/** Run an installed script as its launchd agent does: a bare environment, through with-node.sh. */
const runInstalled = (name: string, args: string[] = [], input = '') =>
  spawnSync(join(lib, 'with-node.sh'), [join(lib, name), ...args], {
    encoding: 'utf8',
    input,
    env: {
      HOME: home,
      CAMERA_STAGING_DIR: join(home, 'staging'),
      CAMERA_ARCHIVE_DIR: join(home, 'archive'),
      CAMERA_STATE_DIR: join(home, 'state'),
      CAMERA_MIN_FREE_BYTES: '0',
    },
  })

test('the installed engine copies and archives a card with the checkout gone', async () => {
  const done = install()
  assert.equal(done.status, 0, done.stderr)
  assert.match(await readFile(launchctlCalls, 'utf8'), /bootstrap .*com\.totem\.camera-pull\.plist/)
  // The engine stays in the one directory --uninstall removes.
  assert.deepEqual(await readdir(join(home, '.local', 'lib')), ['totem-camera'])
  await rm(checkout, { recursive: true })

  const volumes = runInstalled('volumes.ts')
  assert.equal(volumes.status, 0, volumes.stderr)

  const card = join(root, 'card')
  const picture = photo('2026:09:15 14:30:00')
  await mkdir(join(card, 'DCIM', '100OLYMP'), { recursive: true })
  await writeFile(join(card, 'DCIM', '100OLYMP', 'P1010001.JPG'), picture)
  const sync = runInstalled('sync.ts', ['--path', card])
  assert.equal(sync.status, 0, sync.stderr)
  const [staged] = (await readdir(join(home, 'staging'), { recursive: true })).filter((path) => path.endsWith('.JPG'))
  assert.ok(staged, 'the photo is staged')

  const ack = runInstalled('ack.ts', [], `${staged}\n`)
  assert.equal(ack.status, 0, ack.stderr)
  assert.deepEqual(await readFile(join(home, 'archive', staged)), picture)
})

const agentsLoaded = async () => /bootstrap|kickstart/.test(await readFile(launchctlCalls, 'utf8').catch(() => ''))

for (const name of ['volumes.ts', 'ack.ts', 'sync.ts']) {
  test(`${name} importing a file that is not installed fails the install before any agent is loaded`, async () => {
    await appendFile(join(checkout, 'camera', name), "\nimport '../scripts/not-installed.ts'\n")
    const done = install()
    assert.equal(done.status, 1)
    assert.match(done.stderr, /ERR_MODULE_NOT_FOUND/)
    assert.equal(await agentsLoaded(), false)
  })
}

const engine = async () => Object.fromEntries(
  await Promise.all((await readdir(lib)).map(async (name) => [name, await readFile(join(lib, name), 'utf8')])),
)

const FAILURES: Record<string, () => Promise<void>> = {
  'a script that cannot be copied': () => rm(join(checkout, 'camera', 'sync.ts')),
  'a script that does not start': () => appendFile(join(checkout, 'camera', 'sync.ts'), "\nimport './missing.ts'\n"),
}
for (const [what, breakIt] of Object.entries(FAILURES)) {
  test(`${what} fails a reinstall and leaves the installed engine alone`, async () => {
    assert.equal(install().status, 0)
    const before = await engine()
    await rm(launchctlCalls)
    await appendFile(join(checkout, 'camera', 'paths.ts'), '\n// a newer version\n')
    await breakIt()
    assert.equal(install().status, 1)
    assert.deepEqual(await engine(), before)
    assert.deepEqual(await readdir(join(home, '.local', 'lib')), ['totem-camera'])
    assert.equal(await agentsLoaded(), false)
  })
}
