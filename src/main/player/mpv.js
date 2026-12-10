import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { t } from '../i18n.js'

// 1) variable d'environnement, 2) mpv embarqué dans l'app, 3) mpv du système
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

// Environnement du processus mpv (Linux) :
// - on retire les variables laissées par une AppImage (APPDIR, LD_LIBRARY_PATH...)
// - si mpv est embarqué avec un dossier lib/, on le déclare pour ce processus seulement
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

// options supplémentaires pour tester, ex. WATCHPARTY_MPV_ARGS="--hwdec=no --vo=x11"
const EXTRA_ARGS = (process.env.WATCHPARTY_MPV_ARGS || '').split(/\s+/).filter(Boolean)
const TAIL_LINES = 25

// Verrouillage des commandes de lecture : section d'entrées exclusive qui remplace
// tous les raccourcis par défaut. On ne garde que ce qui est propre à chacun
// (plein écran, audio, sous-titres, volume) et la fermeture de la fenêtre.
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
].join('\n')

console.log('[mpv] binaire:', MPV_BIN)

// Le socket de commande de mpv accepte aussi la commande « run » (lancer un programme) :
// il doit être inaccessible aux autres utilisateurs et impossible à créer d'avance.
// Linux : dossier privé (XDG_RUNTIME_DIR, sinon un dossier temporaire en 0700) et nom aléatoire.
// Windows : tube nommé au nom aléatoire.
let privateDir = null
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

export class MpvPlayer extends EventEmitter {
  constructor () {
    super()
    this.proc = null
    this.sock = null
    this.reqId = 0
    this.pending = new Map()
    this.lastEmit = 0
    this.locked = false // état voulu
    this.lockApplied = false // état réellement appliqué dans mpv
    this.state = { pause: true, pos: 0, duration: 0, buffering: false, ended: false }
    this.sockPath = null
  }

  // Ouvre un fichier (en pause). Réutilise la fenêtre mpv si elle existe déjà.
  // title : nom affiché dans la fenêtre au lieu du nom de fichier
  async open (file, { title } = {}) {
    const mediaTitle = typeof title === 'string' ? title.slice(0, 200) : ''
    if (this.proc && !this.sock) return // mpv est en train de démarrer
    if (this.proc && this.sock) {
      await this.command('loadfile', file, 'replace')
      await this.command('set_property', 'force-media-title', mediaTitle).catch(() => {})
      await this.setPause(true)
      return
    }
    this.#spawn(file, mediaTitle)
  }

  get isOpen () {
    return !!this.proc
  }

  setPause (pause) {
    return this.command('set_property', 'pause', !!pause)
  }

  seek (seconds) {
    return this.command('seek', seconds, 'absolute+exact')
  }

  seekRelative (delta) {
    return this.command('seek', delta, 'relative+exact')
  }

  // Verrouille (ou non) les commandes de lecture dans la fenêtre mpv.
  // S'applique tout de suite si mpv est ouvert, sinon à sa prochaine connexion.
  setInputLocked (locked) {
    this.locked = !!locked
    return this.#applyLock()
  }

  quit () {
    this.proc?.kill()
  }

  command (...args) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error(t('player.notReady')))
      const id = ++this.reqId
      this.pending.set(id, { resolve, reject })
      this.#write({ command: args, request_id: id })
    })
  }

  #write (obj) {
    this.sock.write(JSON.stringify(obj) + '\n')
  }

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
      console.log('[mpv] commandes de lecture', locked ? 'verrouillées' : 'déverrouillées')
    } catch (e) {
      console.log('[mpv] verrouillage impossible:', e.message)
    }

    // barre de contrôle à l'écran, en essayant seulement (selon la version de mpv)
    try {
      await this.command('set_property', 'osc', !locked)
    } catch {}

    // l'état voulu a changé pendant ce temps : on recommence
    if (this.sock && this.locked !== this.lockApplied && this.locked !== locked) {
      return this.#applyLock()
    }
  }

  #spawn (file, mediaTitle = '') {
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
      // aucun accès réseau ni playlist exotique depuis un fichier téléchargé
      '--ytdl=no',
      '--load-unsafe-playlists=no',
      '--title=${media-title} — WatchParty',
      ...(mediaTitle ? ['--force-media-title=' + mediaTitle] : []),
      '--msg-level=all=warn',
      ...EXTRA_ARGS,
      '--',
      file
    ]
    console.log('[mpv] lancement:', MPV_BIN, args.join(' '))

    const proc = spawn(MPV_BIN, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildEnv()
    })
    this.proc = proc

    // on garde les dernières lignes de sortie pour expliquer un éventuel plantage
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
      // fermeture volontaire (signal) ou normale (code 0) : rien à signaler
      if (!signal && code !== 0) {
        this.emit('error', t('player.exited', { code }) + '\n' + (tail.join('\n') || t('player.noMessage')))
      } else if (!this.sock && !signal) {
        this.emit('error', t('player.exitedEarly') + '\n' + (tail.join('\n') || t('player.noMessage')))
      }
      this.#cleanup()
    })

    this.#connect(proc)
  }

  // mpv met un moment à créer son socket : on réessaie jusqu'à 5 s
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

    // si le contrôle est réservé au host, on verrouille dès l'ouverture
    this.#applyLock()

    this.emit('ready')
  }

  #onMessage (msg) {
    // réponse à une commande
    if (msg.request_id !== undefined) {
      const p = this.pending.get(msg.request_id)
      if (p) {
        this.pending.delete(msg.request_id)
        if (msg.error === 'success') p.resolve(msg.data)
        else p.reject(new Error(msg.error))
      }
      return
    }

    // événement
    if (msg.event === 'property-change') this.#onProperty(msg.name, msg.data)
    else if (msg.event === 'seek') this.emit('seek')
    else if (msg.event === 'playback-restart') this.emit('playback-restart', this.state.pos)
  }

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
      s.ended = !!value
      force = true
    }

    // la position arrive à chaque image : on limite à ~4 mises à jour par seconde
    const now = Date.now()
    if (force || now - this.lastEmit >= 250) {
      this.lastEmit = now
      this.emit('state', { ...s })
    }
  }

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