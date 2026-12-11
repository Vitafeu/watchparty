/**
 * @file mpv player driven over its JSON IPC socket.
 */

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { t } from '../i18n.js'

/**
 * Finds the mpv binary: 1) environment variable, 2) mpv bundled with the app, 3) system mpv.
 *
 * @returns {string} Path or command name.
 */
function resolveMpv () {
  if (process.env.WATCHPARTY_MPV) return process.env.WATCHPARTY_MPV
  const exe = process.platform === 'win32' ? 'mpv.exe' : 'mpv'
  if (process.resourcesPath) {
    const bundled = path.join(process.resourcesPath, 'mpv', exe)
    if (fs.existsSync(bundled)) return bundled
  }
  return 'mpv'
}

const MPV_BIN = resolveMpv()

/**
 * Environment of the mpv process. On Linux, the variables left by an AppImage
 * (APPDIR, LD_LIBRARY_PATH...) are removed, and a bundled `lib/` folder is declared for
 * this process only.
 *
 * @returns {NodeJS.ProcessEnv} Environment.
 */
function buildEnv () {
  if (process.platform !== 'linux') return process.env

  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(APPIMAGE|APPDIR|ARGV0|OWD)/.test(key)) delete env[key]
  }
  delete env.LD_LIBRARY_PATH
  delete env.LD_PRELOAD

  if (MPV_BIN.includes('/')) {
    const libDir = path.join(path.dirname(path.resolve(MPV_BIN)), 'lib')
    if (fs.existsSync(libDir)) env.LD_LIBRARY_PATH = libDir
  }
  return env
}

// Extra options for testing, e.g. WATCHPARTY_MPV_ARGS="--hwdec=no --vo=x11"
const EXTRA_ARGS = (process.env.WATCHPARTY_MPV_ARGS || '').split(/\s+/).filter(Boolean)
const TAIL_LINES = 25

// Shortcuts of the app inside the mpv window; mpv sends them back as "client-message" events
export const APP_KEYS = {
  h: 'hold', // ask the room to wait
  n: 'next-cancel', // cancel the next episode countdown
  'Ctrl+1': 'react-0',
  'Ctrl+2': 'react-1',
  'Ctrl+3': 'react-2',
  'Ctrl+4': 'react-3',
  'Ctrl+5': 'react-4',
  'Ctrl+6': 'react-5'
}
const APP_SECTION = 'watchparty-keys'
const APP_BINDINGS = Object.entries(APP_KEYS).map(([key, name]) => `${key} script-message watchparty ${name}`).join('\n')

// Playback lock: an exclusive input section that replaces every default shortcut.
// Only what is personal is kept (fullscreen, audio, subtitles, volume) and closing the window.
const LOCK_SECTION = 'watchparty-lock'
const LOCK_BINDINGS = [
  'CLOSE_WIN quit',
  'q quit',
  'f cycle fullscreen',
  'ESC set fullscreen no',
  'MBTN_LEFT_DBL cycle fullscreen',
  'j cycle sub',
  'J cycle sub down',
  'v cycle sub-visibility',
  '# cycle audio',
  'm cycle mute',
  '9 add volume -2',
  '0 add volume 2',
  'WHEEL_UP add volume 2',
  'WHEEL_DOWN add volume -2'
].join('\n') + '\n' + APP_BINDINGS

console.log('[mpv] binary:', MPV_BIN)

let privateDir = null

/**
 * New path for mpv's command socket. The socket also accepts the "run" command
 * (launch a program), so it must be unreachable by other users and impossible to
 * create in advance.
 * Linux: private folder (XDG_RUNTIME_DIR, otherwise a 0700 temporary folder) and random name.
 * Windows: named pipe with a random name.
 *
 * @returns {string} Socket path or pipe name.
 */
function newSockPath () {
  const id = crypto.randomBytes(12).toString('hex')
  if (process.platform === 'win32') return `\\\\.\\pipe\\watchparty-mpv-${id}`
  if (!privateDir) {
    const runtime = process.env.XDG_RUNTIME_DIR
    let ok = false
    try {
      const st = runtime && fs.statSync(runtime)
      ok = !!st && st.isDirectory() && (st.mode & 0o077) === 0 && st.uid === process.getuid()
    } catch {}
    privateDir = ok ? runtime : fs.mkdtempSync(path.join(os.tmpdir(), 'watchparty-'))
  }
  return path.join(privateDir, `watchparty-mpv-${id}.sock`)
}

const OBSERVED = ['pause', 'time-pos', 'duration', 'paused-for-cache', 'eof-reached']

/**
 * A single mpv window, reused from one movie to the next.
 *
 * @fires MpvPlayer#state `{ pause, pos, duration, buffering, ended }`, about 4 times per second.
 * @fires MpvPlayer#pause With the new pause state.
 * @fires MpvPlayer#seek When mpv starts a seek.
 * @fires MpvPlayer#playback-restart With the position, once a seek is done.
 * @fires MpvPlayer#buffering With the buffering state.
 * @fires MpvPlayer#ready When the IPC connection is open.
 * @fires MpvPlayer#ended With true at the end of the file, false when playback moves away from it.
 * @fires MpvPlayer#key With the name of an app shortcut pressed in the mpv window (see {@link APP_KEYS}).
 * @fires MpvPlayer#close When mpv exits.
 * @fires MpvPlayer#error With a readable message.
 */
export class MpvPlayer extends EventEmitter {
  /**
   * @param {{ fullscreen?: () => boolean }} [opts] `fullscreen`: whether a new mpv window opens in full screen.
   */
  constructor ({ fullscreen = () => false } = {}) {
    super()
    this.fullscreen = fullscreen
    this.proc = null
    this.sock = null
    this.reqId = 0
    this.pending = new Map()
    this.lastEmit = 0
    this.locked = false // wanted state
    this.lockApplied = false // state actually applied in mpv
    this.state = { pause: true, pos: 0, duration: 0, buffering: false, ended: false }
    this.sockPath = null
  }

  /**
   * Opens a file, paused. Reuses the mpv window if it already exists.
   *
   * @param {string} file Absolute path of the video.
   * @param {{ title?: string, start?: number }} [opts] Name shown in the window instead of the
   *   file name, and position to start from (seconds).
   */
  async open (file, { title, start = 0 } = {}) {
    const mediaTitle = typeof title === 'string' ? title.slice(0, 200) : ''
    const at = Number.isFinite(start) && start > 0 ? Math.floor(start) : 0
    if (this.proc && !this.sock) return // mpv is starting
    if (this.proc && this.sock) {
      // The position is applied once the new file is loaded
      const loaded = at ? this.#once('playback-restart', 8000) : null
      await this.command('loadfile', file, 'replace')
      await this.command('set_property', 'force-media-title', mediaTitle).catch(() => {})
      await this.setPause(true)
      if (loaded && (await loaded)) await this.seek(at).catch(() => {})
      return
    }
    this.#spawn(file, mediaTitle, at)
  }

  /**
   * @param {string} event Event name.
   * @param {number} ms Maximum wait.
   * @returns {Promise<boolean>} True if the event came in time.
   */
  #once (event, ms) {
    return new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); this.off(event, on); resolve(ok) }
      const on = () => done(true)
      const timer = setTimeout(() => done(false), ms)
      this.on(event, on)
    })
  }

  /** @returns {boolean} True while mpv is running. */
  get isOpen () {
    return !!this.proc
  }

  /**
   * @param {boolean} pause True to pause, false to play.
   * @returns {Promise<*>} mpv's answer.
   */
  setPause (pause) {
    return this.command('set_property', 'pause', !!pause)
  }

  /**
   * @param {number} seconds Absolute position.
   * @returns {Promise<*>} mpv's answer.
   */
  seek (seconds) {
    return this.command('seek', seconds, 'absolute+exact')
  }

  /**
   * @param {number} delta Seconds forward (positive) or back (negative).
   * @returns {Promise<*>} mpv's answer.
   */
  seekRelative (delta) {
    return this.command('seek', delta, 'relative+exact')
  }

  /**
   * Locks (or unlocks) the playback controls in the mpv window. Applied at once if mpv is
   * open, otherwise on its next connection.
   *
   * @param {boolean} locked True to lock.
   * @returns {Promise<void>}
   */
  setInputLocked (locked) {
    this.locked = !!locked
    return this.#applyLock()
  }

  /**
   * Closes mpv. It is asked to quit over its IPC socket first: the process started may only
   * be a launcher (the `mpv.exe` shim of Scoop or Chocolatey on Windows, for instance) that
   * would survive a plain kill while the real player stays open. If mpv does not exit within
   * 1.5 s, its whole process tree is killed.
   */
  quit () {
    const proc = this.proc
    if (!proc) return
    this.closing = proc // closed on purpose: its exit code is not an error
    if (this.sock) this.command('quit').catch(() => {})
    const timer = setTimeout(() => {
      if (this.proc === proc) this.#forceKill(proc)
    }, this.sock ? 1500 : 0)
    proc.once('exit', () => clearTimeout(timer))
  }

  /**
   * Kills mpv and any process it started.
   *
   * @param {import('node:child_process').ChildProcess} proc mpv process.
   */
  #forceKill (proc) {
    console.log('[mpv] not closed in time: killing it')
    if (process.platform === 'win32' && proc.pid) {
      // /T: the child processes too (the real mpv behind a launcher)
      const k = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      k.on('error', () => proc.kill())
    } else {
      proc.kill()
    }
  }

  /**
   * Sends a command to mpv.
   *
   * @param {...*} args Command name and arguments, e.g. `('seek', 10, 'relative')`.
   * @returns {Promise<*>} `data` of mpv's answer.
   * @throws {Error} If mpv is not ready or answers with an error.
   */
  command (...args) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error(t('player.notReady')))
      const id = ++this.reqId
      this.pending.set(id, { resolve, reject })
      this.#write({ command: args, request_id: id })
    })
  }

  /**
   * Sends a command with named arguments (e.g. `osd-overlay`).
   *
   * @param {object} cmd `{ name, ...arguments }`.
   * @returns {Promise<*>} `data` of mpv's answer.
   */
  commandNamed (cmd) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error(t('player.notReady')))
      const id = ++this.reqId
      this.pending.set(id, { resolve, reject })
      this.#write({ command: cmd, request_id: id })
    })
  }

  /**
   * @param {object} obj JSON message, written as one line on the socket.
   */
  #write (obj) {
    this.sock.write(JSON.stringify(obj) + '\n')
  }

  /** Applies the wanted lock state in mpv, retrying if it changed in the meantime. */
  async #applyLock () {
    if (!this.sock || this.locked === this.lockApplied) return
    const locked = this.locked
    try {
      if (locked) {
        await this.command('define-section', LOCK_SECTION, LOCK_BINDINGS, 'force')
        await this.command('enable-section', LOCK_SECTION, 'exclusive')
      } else {
        await this.command('disable-section', LOCK_SECTION)
      }
      this.lockApplied = locked
      console.log('[mpv] playback controls', locked ? 'locked' : 'unlocked')
    } catch (e) {
      console.log('[mpv] cannot lock:', e.message)
    }

    // On-screen controller, best effort only (depends on the mpv version)
    try {
      await this.command('set_property', 'osc', !locked)
    } catch {}

    // The wanted state changed in the meantime: start again
    if (this.sock && this.locked !== this.lockApplied && this.locked !== locked) {
      return this.#applyLock()
    }
  }

  /**
   * Starts mpv on a file.
   *
   * @param {string} file Absolute path of the video.
   * @param {string} [mediaTitle] Title shown in the window.
   * @param {number} [start] Position to start from (seconds).
   */
  #spawn (file, mediaTitle = '', start = 0) {
    this.sockPath = newSockPath()

    if (!fs.existsSync(file)) {
      this.emit('error', t('player.fileMissing', { file }))
      return
    }

    const args = [
      '--input-ipc-server=' + this.sockPath,
      '--pause=yes',
      '--keep-open=yes',
      '--hwdec=auto-safe',
      // No network access or unusual playlist from a downloaded file
      '--ytdl=no',
      '--load-unsafe-playlists=no',
      '--title=${media-title} — WatchParty',
      ...(mediaTitle ? ['--force-media-title=' + mediaTitle] : []),
      ...(start ? ['--start=' + start] : []),
      ...(this.fullscreen() ? ['--fullscreen=yes'] : []),
      '--msg-level=all=warn',
      ...EXTRA_ARGS,
      '--',
      file
    ]
    console.log('[mpv] launching:', MPV_BIN, args.join(' '))

    const proc = spawn(MPV_BIN, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildEnv()
    })
    this.proc = proc

    // Keep the last output lines to explain a possible crash
    const tail = []
    const collect = (data) => {
      for (const line of data.toString().split(/\r?\n/)) {
        if (!line.trim()) continue
        console.log('[mpv]', line)
        tail.push(line)
        if (tail.length > TAIL_LINES) tail.shift()
      }
    }
    proc.stdout.on('data', collect)
    proc.stderr.on('data', collect)

    proc.on('error', (e) => {
      if (this.proc !== proc) return
      let msg = e.message
      if (e.code === 'ENOENT') {
        msg = t('player.notFound', { bin: MPV_BIN })
      } else if (e.code === 'EACCES') {
        msg = t('player.notExecutable', { bin: MPV_BIN })
      }
      this.emit('error', msg)
      this.#cleanup()
    })

    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return
      // Closed on purpose (quit, signal) or normally (code 0): nothing to report
      if (this.closing !== proc) {
        if (!signal && code !== 0) {
          this.emit('error', t('player.exited', { code }) + '\n' + (tail.join('\n') || t('player.noMessage')))
        } else if (!this.sock && !signal) {
          this.emit('error', t('player.exitedEarly') + '\n' + (tail.join('\n') || t('player.noMessage')))
        }
      }
      this.#cleanup()
    })

    this.#connect(proc)
  }

  /**
   * Connects to mpv's socket; mpv takes a moment to create it, so this retries for up to 5 s.
   *
   * @param {import('node:child_process').ChildProcess} proc mpv process.
   * @param {number} [attempt=0] Attempt number.
   */
  #connect (proc, attempt = 0) {
    if (this.proc !== proc) return
    const sock = net.connect(this.sockPath)
    let connected = false

    sock.once('connect', () => {
      connected = true
      if (this.proc !== proc) return sock.destroy()
      this.#onConnected(sock)
    })
    sock.on('error', () => {
      if (connected || this.proc !== proc) return
      if (attempt < 50) setTimeout(() => this.#connect(proc, attempt + 1), 100)
      else this.emit('error', t('player.ipcFailed'))
    })
  }

  /**
   * Starts reading mpv's messages and observing the playback properties.
   *
   * @param {import('node:net').Socket} sock Connected socket.
   */
  #onConnected (sock) {
    this.sock = sock
    const decoder = new StringDecoder('utf8')
    let buf = ''

    sock.on('data', (data) => {
      buf += decoder.write(data)
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        try { this.#onMessage(JSON.parse(line)) } catch {}
      }
    })

    OBSERVED.forEach((name, i) => {
      this.#write({ command: ['observe_property', i + 1, name] })
    })

    // Shortcuts of the app (wait for me, reactions...), then the lock if control is reserved
    this.command('define-section', APP_SECTION, APP_BINDINGS, 'force')
      .then(() => this.command('enable-section', APP_SECTION))
      .catch(() => {})
    this.#applyLock()

    this.emit('ready')
  }

  /**
   * @param {object} msg Message from mpv: a command answer or an event.
   */
  #onMessage (msg) {
    // Answer to a command
    if (msg.request_id !== undefined) {
      const p = this.pending.get(msg.request_id)
      if (p) {
        this.pending.delete(msg.request_id)
        if (msg.error === 'success') p.resolve(msg.data)
        else p.reject(new Error(msg.error))
      }
      return
    }

    // Event
    if (msg.event === 'property-change') this.#onProperty(msg.name, msg.data)
    else if (msg.event === 'seek') this.emit('seek')
    else if (msg.event === 'playback-restart') this.emit('playback-restart', this.state.pos)
    else if (msg.event === 'client-message' && msg.args?.[0] === 'watchparty' && Object.values(APP_KEYS).includes(msg.args[1])) {
      this.emit('key', msg.args[1])
    }
  }

  /**
   * Updates the state from an observed property.
   *
   * @param {string} name Property name.
   * @param {*} value New value.
   */
  #onProperty (name, value) {
    const s = this.state
    let force = false

    if (name === 'pause') {
      s.pause = !!value
      force = true
      this.emit('pause', s.pause)
    } else if (name === 'time-pos') {
      s.pos = value ?? 0
    } else if (name === 'duration') {
      s.duration = value ?? 0
      force = true
    } else if (name === 'paused-for-cache') {
      s.buffering = !!value
      force = true
      this.emit('buffering', s.buffering)
    } else if (name === 'eof-reached') {
      const was = s.ended
      s.ended = !!value
      force = true
      if (s.ended !== was) this.emit('ended', s.ended)
    }

    // The position arrives on every frame: limit to about 4 updates per second
    const now = Date.now()
    if (force || now - this.lastEmit >= 250) {
      this.lastEmit = now
      this.emit('state', { ...s })
    }
  }

  /** Forgets the process and socket after mpv exits, and emits `close`. */
  #cleanup () {
    const sock = this.sock
    this.proc = null
    this.sock = null
    this.lockApplied = false
    for (const p of this.pending.values()) p.reject(new Error(t('player.closed')))
    this.pending.clear()
    sock?.destroy()
    if (process.platform !== 'win32' && this.sockPath) {
      try { fs.unlinkSync(this.sockPath) } catch {}
    }
    this.state = { pause: true, pos: 0, duration: 0, buffering: false, ended: false }
    this.emit('close')
  }
}