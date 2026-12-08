// An agent CLI running on another computer, shaped like the ChildProcess that
// bridge.ts's streamers already drive (spawnJsonStream, spawnCursorStream): a
// readable stdout and stderr, a writable stdin, `exitCode`, `kill()`, and
// 'error', 'exit' and 'close' events. The streamers parse its output exactly as
// they parse a local one; only the bytes travel (docs/agent-hosts.md).
//
// `send(frame)` puts a frame on the runner's socket and returns false when the
// socket is gone. The hub feeds the child with `_out`, `_exit` and `_lost`.

import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'

export class RemoteChild extends EventEmitter {
  declare proc: string
  declare pid: number | undefined
  declare exitCode: number | null
  declare signalCode: string | null
  declare killed: boolean
  declare remote: boolean
  declare _send: (frame: any) => boolean
  declare _done: boolean
  declare stdout: PassThrough
  declare stderr: PassThrough
  declare stdin: Writable

  constructor({ proc, send }: { proc: string; send: (frame: any) => boolean }) {
    super()
    this.proc = proc
    this.pid = undefined
    this.exitCode = null
    this.signalCode = null
    this.killed = false
    this.remote = true
    this._send = send
    this._done = false
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    const self = this
    this.stdin = new Writable({
      write(chunk, _enc, cb) {
        if (self._done) return cb()
        self._send({ t: 'stdin', proc, data: Buffer.from(chunk).toString('base64') })
        cb()
      },
      final(cb) {
        if (!self._done) self._send({ t: 'stdin_end', proc })
        cb()
      },
    })
    // A write after the agent ended is dropped, as a closed pipe's would be, never thrown.
    this.stdin.on('error', () => {})
  }

  kill(signal = 'SIGKILL') {
    if (this._done) return false
    this.killed = true
    this._send({ t: 'kill', proc: this.proc, signal })
    return true
  }

  _out(fd, data) {
    if (this._done) return
    ;(fd === 2 ? this.stderr : this.stdout).write(data)
  }

  /** The spawn itself failed on the other computer (refused, or not found). */
  _failed(message) {
    if (this._done) return
    this.emit('error', new Error(message))
    this._exit(-1, null)
  }

  /** The runner went away mid-run: say so on stderr, as a crashed CLI would. */
  _lost(reason) {
    if (this._done) return
    this.stderr.write(`\n${reason}\n`)
    this._exit(-1, null)
  }

  _exit(code, signal) {
    if (this._done) return
    this._done = true
    this.exitCode = code
    this.signalCode = signal || null
    this.emit('exit', code, this.signalCode)
    // 'close' only once both streams have been read to the end, as Node's own
    // child does, so the last line of output is parsed before the run settles.
    // A stream killTree already destroyed (its 5 s release) never ends: count it as done,
    // or a run whose computer went away after a Stop would never settle.
    let open = 2
    for (const s of [this.stdout, this.stderr]) {
      let counted = false
      const ended = () => { if (counted) return; counted = true; if (--open === 0) this.emit('close', code, this.signalCode) }
      if (s.destroyed || s.readableEnded) { ended(); continue }
      s.once('end', ended)
      s.once('close', ended)
      // Nobody reading it (a caller that ignores stderr): let it drain away.
      if (s.listenerCount('data') === 0 && !s.readableFlowing) s.resume()
      s.end()
    }
  }
}
