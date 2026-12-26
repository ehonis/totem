// Preloaded only in the isolated test bridge. It serves loopback requests and
// needs no outbound connections or external programs.
import { mock } from 'node:test'
import { Server, Socket } from 'node:net'
import { ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { dirname } from 'node:path'

// March 9 in UTC, still the fixture's March 8 in the configured owner zone.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-09T05:00:00Z') })

const listen = Server.prototype.listen
mock.method(Server.prototype, 'listen', function (port, ready) {
  return listen.call(this, port, '127.0.0.1', ready)
})
mock.method(Socket.prototype, 'connect', () => { throw new Error('Offline practice test') })

// Inject failures on either side of the actual commit point without adding
// test flags to the production handler.
const rename = fs.rename
mock.method(fs, 'rename', async (from, to) => {
  if (to === process.env.HABITS_FILE && existsSync('fail-rename')) throw new Error('Simulated write failure')
  return rename(from, to)
})
const open = fs.open
mock.method(fs, 'open', async (path, flags, mode) => {
  const directory = path === dirname(process.env.HABITS_FILE)
  if (directory && existsSync('fail-directory-open')) throw new Error('Simulated open failure')
  const handle = await open(path, flags, mode)
  if (directory && existsSync('fail-directory-sync')) {
    handle.sync = async () => { throw new Error('Simulated sync failure') }
  }
  return handle
})
syncBuiltinESMExports()

const end = ServerResponse.prototype.end
mock.method(ServerResponse.prototype, 'end', function (...args) {
  if (this.req.url === '/api/habits/log' && existsSync('lose-day-response')) return this.destroy()
  if (this.req.url === '/api/habits/spanish/practice' && existsSync('lose-response')) {
    return this.destroy()
  }
  return end.apply(this, args)
})
