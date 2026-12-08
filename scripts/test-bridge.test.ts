// Run with: node --test scripts/test-bridge.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { bridgePort, portBand, untilListening } from './test-bridge.ts'

// A child standing in for the bridge: listens on the port, then logs as the bridge does.
const start = (port: number, extra = '') => {
  const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${port}, () => console.log('HTTP bridge listening on :${port} (provider=x)'));${extra}`], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  return { child, output: () => output }
}

test('the port is below the kernel\'s ephemeral range, where listen(0) never lands', async () => {
  let low = 32768
  try { low = Number(readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/)[0]) } catch { /* not Linux */ }
  for (let i = 0; i < 20; i++) {
    const port = await bridgePort()
    assert.ok(port >= 1024 && port < Math.min(low, 32768), String(port))
  }
})

test('a range that leaves too few ports below it falls back to a fixed band', () => {
  assert.deepEqual(portBand(32768), [20768, 32768])
  assert.deepEqual(portBand(49152), [20768, 32768], 'never above 32768')
  assert.deepEqual(portBand(10000), [1024, 10000])
  assert.deepEqual(portBand(2500), [20000, 30000])
  assert.deepEqual(portBand(1024), [20000, 30000])
})

test('a child that has exited is judged once its output is read to the end', async () => {
  // Exited, with its stderr (EADDRINUSE) still to come before 'close'.
  const child = Object.assign(new EventEmitter(), { exitCode: 1, signalCode: null, stdout: null, stderr: { destroyed: false, readableEnded: false } })
  let output = ''
  setTimeout(() => { output = 'Error: listen EADDRINUSE'; child.emit('close', 1) }, 100)
  assert.equal(await untilListening(child as unknown as ChildProcess, 1, () => output), 'taken')
})

test('its own child saying it listens is up; another process on the port is "taken"', async (t) => {
  const port = await bridgePort()
  const own = start(port)
  t.after(() => own.child.kill())
  assert.equal(await untilListening(own.child, port, own.output), 'up')
  // Something else already holds it: this child loses the bind and exits.
  const second = start(port)
  assert.equal(await untilListening(second.child, port, second.output), 'taken')
})

test('a child that exits for any other reason, or never says it listens, is an error', async (t) => {
  const port = await bridgePort()
  const crashed = start(port, 'process.exit(3)')
  await assert.rejects(untilListening(crashed.child, port, crashed.output), /bridge exited early/)
  const silent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' })
  t.after(() => silent.kill())
  await assert.rejects(untilListening(silent, port, () => '', 300), /never listened/)
  // A different port's line is not this bridge.
  const other = spawn(process.execPath, ['-e', `console.log('HTTP bridge listening on :${port + 1} (x)'); setTimeout(() => {}, 5000)`], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => other.kill())
  let out = ''
  other.stdout.on('data', (d) => { out += d })
  await assert.rejects(untilListening(other, port, () => out, 500), /never listened/)
})
