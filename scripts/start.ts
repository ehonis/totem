#!/usr/bin/env node
// `pnpm start`: build the dashboard if it has not been built, then run the bridge
// in the foreground with .env loaded when there is one.
//
// This is the from-a-clone path. A long-running install uses the systemd unit
// (assistant-bridge.service) or docker compose instead; both run bridge.ts
// directly.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const WEB = join(ROOT, 'web')
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' })
  if (r.error) {
    console.error(`Could not run ${cmd}: ${r.error.message}`)
    if (cmd === pnpm) console.error('Totem installs with pnpm. `corepack enable pnpm` (Node 25 and later: `npm i -g corepack` first) puts it on PATH.')
  }
  if (r.status !== 0) process.exit(r.status ?? 1)
}

if (!process.env.WEB_DIR && !existsSync(join(WEB, 'dist', 'index.html'))) {
  console.log('Building the dashboard (first run)…')
  if (!existsSync(join(WEB, 'node_modules'))) run(pnpm, ['install'], WEB)
  run(pnpm, ['run', 'build'], WEB)
}

const envFile = join(ROOT, '.env')
const args = [...(existsSync(envFile) ? [`--env-file=${envFile}`] : []), join(ROOT, 'bridge.ts')]
const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0))
