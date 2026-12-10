// Watchparty : room P2P + synchro de lecture + torrent partagé.
// Logique reprise de l'ancien main.js, regroupée ici. Nouveautés :
// - le host partage aussi les métadonnées du film (titre, affiche...) : elles sont
//   enregistrées dans la librairie de chaque membre
// - une party peut partir d'un film déjà téléchargé (on partage son .torrent sauvegardé)

import { EventEmitter } from 'node:events'
import { Room } from './room.js'
import { SyncManager } from './sync.js'
import { PartyTorrent, TORRENT_PORT } from './party-torrent.js'
import { cleanMeta } from '../services/library.js'
import { infoHashFromMagnet } from '../sources/magnet.js'
import { parseRelease } from '../media/release.js'

const PHASES = new Set(['idle', 'metadata', 'downloading', 'done'])
const HASH_RE = /^([0-9a-f]{40}|[0-9a-f]{64})$/i
const MAX_CHAT = 200

const REMOTE_LABELS = {
  play: 'a lancé la lecture',
  pause: 'a mis pause',
  seek: 'a changé la position'
}

const defaultOptions = () => ({ guestControl: true, autoLaunch: true })

function fmtTime (s) {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0')
}

function validSource (m) {
  const hasMagnet = typeof m.magnet === 'string' && m.magnet.startsWith('magnet:?') && m.magnet.length < 8192
  const hasFile = typeof m.file === 'string' && m.file.length < 7_000_000 // base64 d'un .torrent < 5 Mo
  const ihOk = m.ih === undefined || m.ih === null || (typeof m.ih === 'string' && HASH_RE.test(m.ih))
  return (hasMagnet || hasFile) && ihOk
}

const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65536
const validProg = (m) =>
  (m.ih === null || (typeof m.ih === 'string' && HASH_RE.test(m.ih))) && PHASES.has(m.phase) && Number.isFinite(m.progress)
const formatAddr = (ip, port) => (ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`)

export class PartyController extends EventEmitter {
  constructor ({ settings, library, downloads, sources, player }) {
    super()
    this.settings = settings
    this.library = library
    this.downloads = downloads
    this.sources = sources
    this.player = player
    this.torrents = new PartyTorrent(settings.get().downloadDir)
    this.room = null
    this.sync = null
    this.#reset()

    this.torrents.on('update', (u) => this.#onTorrentUpdate(u))
    this.torrents.on('ready-info', (info) => this.#onReadyInfo(info).catch((e) => console.log('[party] librairie', e.message)))
    this.torrents.on('net', () => this.#push())
    this.torrents.on('error', (e) => this.#error(e))
    this.player.on('close', () => this.#setWatching(false))
  }

  #reset () {
    this.currentSource = null // message { t: 'torrent', ... } en cours
    this.readyPath = null
    this.options = defaultOptions()
    this.lastPeers = []
    this.peerStates = new Map()
    this.peerWatching = new Map()
    this.myState = { ih: null, phase: 'idle', progress: 0 }
    this.myWatching = false
    this.summary = { allDone: false, done: 0, total: 1, hasTorrent: false }
    this.lastProgSent = { at: 0, phase: null, ih: null }
    this.lastTorrent = null
    this.desiredNet = null
    this.netRunning = false
    this.chat = []
    this.status = 'connecting'
    this.code = null
    this.error = null
  }

  get active () {
    return !!this.room
  }

  /** Le film de la party (pour bloquer une lecture solo d'un autre film pendant une party) */
  get infoHash () {
    return this.myState.ih
  }

  // ---------- état envoyé à l'interface ----------

  snapshot () {
    const room = this.room
    return {
      active: !!room,
      code: this.code,
      isHost: !!room?.host,
      status: this.status,
      members: this.#members(),
      summary: { ...this.summary, net: this.torrents.netState, canWatch: this.summary.allDone && !!this.readyPath },
      options: { ...this.options },
      torrent: this.lastTorrent,
      meta: this.currentSource?.meta ?? null,
      watching: this.myWatching,
      canControl: !!room?.host || !!this.options.guestControl,
      chat: this.chat,
      error: this.error
    }
  }

  #push () {
    if (this.pushTimer) return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      this.emit('state', this.snapshot())
    }, 120)
  }

  #error (msg) {
    this.error = typeof msg === 'string' ? msg : msg?.message ?? String(msg)
    this.#push()
  }

  #say (from, text) {
    this.chat.push({ from, text, at: Date.now() })
    if (this.chat.length > MAX_CHAT) this.chat.shift()
    this.#push()
  }

  #members () {
    if (!this.room) return []
    return this.lastPeers.map((p) => {
      const me = p.id === this.room.myId
      const s = me ? this.myState : this.peerStates.get(p.id)
      return {
        id: p.id,
        name: me ? this.room.name : p.name,
        host: p.host,
        me,
        phase: s?.phase ?? 'idle',
        progress: s?.progress ?? 0,
        watching: me ? this.myWatching : !!this.peerWatching.get(p.id)
      }
    })
  }

  // ---------- verrouillage invités ----------

  #applyLock () {
    const locked = !!this.room && !this.room.host && !this.options.guestControl
    this.player.setInputLocked(locked)
    this.sync?.setLocked(locked)
  }

  #setOptionsLocal (o) {
    this.options = { guestControl: o.guestControl !== false, autoLaunch: o.autoLaunch !== false }
    this.#applyLock()
    this.#push()
  }

  #setWatching (val) {
    const next = !!val
    if (next === this.myWatching) return
    this.myWatching = next
    this.room?.broadcast({ t: 'watching', watching: next })
    this.#push()
  }

  // ---------- progression partagée ----------

  #progMsg () {
    return { t: 'prog', ih: this.myState.ih, phase: this.myState.phase, progress: this.myState.progress }
  }

  #broadcastProgress (force = false) {
    if (!this.room) return
    const t = Date.now()
    const changed = this.lastProgSent.phase !== this.myState.phase || this.lastProgSent.ih !== this.myState.ih
    if (!force && !changed && t - this.lastProgSent.at < 1000) return
    this.lastProgSent = { at: t, phase: this.myState.phase, ih: this.myState.ih }
    this.room.broadcast(this.#progMsg())
  }

  // Tout le monde a-t-il fini ? Si oui on coupe le réseau torrent ; si quelqu'un
  // arrive après coup, on le rouvre en mode privé (membres de la room uniquement).
  #evaluate () {
    if (!this.room) return
    const others = this.lastPeers.filter((p) => p.id !== this.room.myId)
    const isDone = (s) => s && s.ih && s.ih === this.myState.ih && s.phase === 'done'
    const doneCount = (this.myState.phase === 'done' ? 1 : 0) + others.filter((p) => isDone(this.peerStates.get(p.id))).length
    const total = others.length + 1
    const allDone = !!this.currentSource && this.myState.phase === 'done' && doneCount === total
    this.summary = { allDone, done: doneCount, total, hasTorrent: !!this.currentSource }

    if (allDone) this.desiredNet = 'offline'
    else if (this.torrents.netState === 'offline' && this.myState.phase === 'done') this.desiredNet = 'room'
    else this.desiredNet = null
    this.#runNet()
    this.#push()
  }

  async #runNet () {
    if (this.netRunning) return
    this.netRunning = true
    try {
      while (this.desiredNet && this.desiredNet !== this.torrents.netState) {
        const target = this.desiredNet
        if (target === 'offline') await this.torrents.closeNetwork()
        else await this.torrents.reopenForSeeding()
        if (this.torrents.netState !== target) break // anti-boucle
      }
    } catch (e) {
      this.#error(e)
    } finally {
      this.netRunning = false
    }
  }

  #onTorrentUpdate (u) {
    this.readyPath = u.phase === 'done' ? u.path : null
    this.myState = {
      ih: u.infoHash ?? this.myState.ih,
      phase: u.phase,
      progress: u.phase === 'done' ? 1 : u.progress ?? 0
    }
    this.lastTorrent = u
    if (u.phase === 'done' && u.infoHash) {
      const item = this.library.get(u.infoHash)
      if (item && item.status !== 'done') {
        this.library.upsert(u.infoHash, { status: 'done', completedAt: Date.now(), error: null }).catch(() => {})
      }
    }
    this.#broadcastProgress(false)
    this.#evaluate()
  }

  // le torrent est prêt : on l'inscrit dans la librairie avec les infos du host
  async #onReadyInfo ({ infoHash, dir, rootName, filePath, fileSize, torrentFile }) {
    const prev = this.library.get(infoHash)
    const src = this.currentSource
    await this.library.upsert(infoHash, {
      status: prev?.status === 'done' ? 'done' : 'downloading',
      dir,
      rootName,
      filePath,
      fileSize,
      meta: src?.meta ? src.meta : prev?.meta ?? { title: rootName },
      release: prev?.release ?? (src?.release ? { name: String(src.release.name ?? '').slice(0, 300), sourceName: 'Watchparty' } : { name: rootName, sourceName: 'Watchparty' }),
      magnet: prev?.magnet ?? src?.magnet ?? null
    })
    if (torrentFile) await this.library.saveTorrentFile(infoHash, torrentFile)
  }

  // ---------- room ----------

  async #start (code, name, host) {
    await this.leave()
    this.code = code
    this.torrents.dir = this.settings.get().downloadDir

    const room = new Room()
    this.room = room
    this.sync = new SyncManager(room, this.player)
    this.#applyLock()

    room.on('peers', (list) => {
      this.lastPeers = list
      this.#evaluate()
    })
    room.on('chat', (m) => this.#say(m.from, m.text))
    room.on('status', (s) => {
      this.status = s
      this.#push()
    })
    room.on('leave', (id) => {
      this.torrents.removePeer(id)
      this.peerStates.delete(id)
      this.peerWatching.delete(id)
    })
    this.sync.on('remote', ({ name: who, kind, pos }) => this.#say('•', `${who} ${REMOTE_LABELS[kind]} (${fmtTime(pos)})`))
    room.on('msg', (peer, m) => this.#onMessage(peer, m))

    await room.join(code, name, host)
    this.#push()
  }

  #onMessage (peer, m) {
    const room = this.room
    if (!room) return

    if (m.t === 'ps') {
      // si le host interdit le contrôle aux invités, seules ses commandes comptent
      if (!this.options.guestControl && !peer.host) return
      this.sync.onMessage(peer, m)
      return
    }
    this.sync.onMessage(peer, m)

    switch (m.t) {
      case 'hello':
        room.sendTo(peer.id, { t: 'tport', port: TORRENT_PORT })
        room.sendTo(peer.id, this.#progMsg())
        room.sendTo(peer.id, { t: 'watching', watching: this.myWatching })
        if (room.host) {
          room.sendTo(peer.id, { t: 'options', options: this.options })
          if (this.currentSource) room.sendTo(peer.id, this.currentSource)
        }
        break
      case 'options':
        if (peer.host && m.options && typeof m.options === 'object') this.#setOptionsLocal(m.options)
        break
      case 'watching':
        if (typeof m.watching === 'boolean') {
          this.peerWatching.set(peer.id, m.watching)
          this.#push()
        }
        break
      case 'launch':
        if (peer.host && this.readyPath && this.summary.allDone && !this.myWatching) this.watch().catch(() => {})
        break
      case 'tport':
        if (validPort(m.port) && peer.ip) this.torrents.addPeer(peer.id, formatAddr(peer.ip, m.port))
        break
      case 'prog':
        if (validProg(m)) {
          this.peerStates.set(peer.id, { ih: m.ih, phase: m.phase, progress: Math.min(Math.max(m.progress, 0), 1) })
          this.#evaluate()
        }
        break
      case 'torrent':
        // un torrent n'est accepté que s'il vient du host
        if (peer.host && validSource(m)) this.#applySource(m).catch((e) => this.#error(e))
        break
    }
  }

  // ---------- torrent partagé ----------

  async #applySource (msg) {
    const meta = msg.meta ? cleanMeta(msg.meta) : null
    const clean = {
      t: 'torrent',
      ih: msg.ih ?? (msg.magnet ? infoHashFromMagnet(msg.magnet) : null),
      magnet: msg.magnet,
      file: msg.file,
      meta,
      release: msg.release && typeof msg.release.name === 'string' ? { name: msg.release.name.slice(0, 300) } : null
    }
    this.currentSource = clean
    this.readyPath = null
    this.lastTorrent = null
    this.error = null
    this.#setWatching(false)
    this.player.quit()
    this.myState = { ih: clean.ih, phase: 'metadata', progress: 0 }
    this.#broadcastProgress(true)
    this.#evaluate()

    // déjà dans la librairie ? on vérifie les fichiers existants au lieu de retélécharger
    const known = clean.ih ? this.library.get(clean.ih) : null
    if (clean.ih) await this.downloads.detach(clean.ih)
    const dir = known?.dir ?? this.settings.get().downloadDir

    try {
      const source = clean.magnet ?? Buffer.from(clean.file, 'base64')
      await this.torrents.start(source, { dir })
    } catch (e) {
      this.currentSource = null
      this.myState = { ih: null, phase: 'idle', progress: 0 }
      this.#broadcastProgress(true)
      this.#evaluate()
      throw e
    }
  }

  async #share (msg) {
    if (!this.room?.host || !validSource(msg)) throw new Error('Seul le host peut choisir le film')
    await this.#applySource(msg) // si le torrent est invalide, on ne diffuse rien
    this.room.broadcast(this.currentSource)
  }

  // ---------- actions publiques ----------

  nickname (name) {
    const n = String(name ?? '').trim().slice(0, 24) || this.settings.get().party.nickname || 'Invité'
    return n
  }

  /**
   * Crée une room. from :
   * - { type: 'result', resultId, movie } : un résultat de recherche (pas encore téléchargé)
   * - { type: 'library', infoHash }       : un film de la librairie
   * - null                                : room vide, film choisi ensuite
   */
  async create ({ name, from } = {}) {
    const code = Room.newCode()
    await this.#start(code, this.nickname(name), true)
    if (from) {
      try {
        await this.shareFrom(from)
      } catch (e) {
        await this.leave() // pas de room à moitié créée
        throw e
      }
    }
    return code
  }

  async join ({ code, name }) {
    const c = String(code ?? '').trim().toLowerCase()
    if (!/^[a-z0-9]{8,64}$/.test(c)) throw new Error('Code de room invalide')
    await this.#start(c, this.nickname(name), false)
    return c
  }

  async shareFrom (from) {
    if (!this.room?.host) throw new Error('Seul le host peut choisir le film')
    if (from?.type === 'result') {
      const r = this.sources.get(from.resultId)
      if (!r) throw new Error('Résultat expiré : relance la recherche.')
      const src = await this.sources.resolve(from.resultId)
      return this.#share({
        t: 'torrent',
        ih: src.magnet ? infoHashFromMagnet(src.magnet) : r.infoHash ?? null,
        magnet: src.magnet,
        file: src.torrent ? src.torrent.toString('base64') : undefined,
        meta: from.movie ?? { title: parseRelease(r.name).title || r.name, year: parseRelease(r.name).year },
        release: { name: r.name }
      })
    }
    if (from?.type === 'library') {
      const item = this.library.get(from.infoHash)
      if (!item) throw new Error('Film introuvable dans la librairie')
      const torrent = await this.library.torrentFile(item.infoHash)
      if (!torrent && !item.magnet) throw new Error('Ce film n\'a pas de source sauvegardée')
      return this.#share({
        t: 'torrent',
        ih: item.infoHash,
        // le .torrent sauvegardé évite aux invités d'aller chercher les métadonnées sur la DHT
        file: torrent ? torrent.toString('base64') : undefined,
        magnet: torrent ? undefined : item.magnet,
        meta: item.meta,
        release: item.release ? { name: item.release.name } : null
      })
    }
    if (from?.type === 'magnet') {
      return this.#share({ t: 'torrent', magnet: String(from.magnet ?? '').trim(), meta: { title: 'Lien magnet' } })
    }
    if (from?.type === 'file' && Buffer.isBuffer(from.buffer)) {
      return this.#share({ t: 'torrent', file: from.buffer.toString('base64'), meta: { title: 'Fichier .torrent' } })
    }
    throw new Error('Source de film invalide')
  }

  setOptions (o) {
    if (!this.room?.host || !o || typeof o !== 'object') return this.options
    this.#setOptionsLocal(o)
    this.room.broadcast({ t: 'options', options: this.options })
    return this.options
  }

  chatSend (text) {
    const t = String(text ?? '').trim().slice(0, 500)
    if (!t || !this.room) return
    this.room.chat(t)
  }

  async watch () {
    if (!this.readyPath) return
    if (!this.summary.allDone) throw new Error('Tout le monde n\'a pas encore fini de télécharger.')
    await this.player.open(this.readyPath, { title: this.currentSource?.meta?.title })
    this.#setWatching(true)
    if (this.room?.host && this.options.autoLaunch) this.room.broadcast({ t: 'launch' })
  }

  canControl () {
    return !!this.room?.host || !!this.options.guestControl
  }

  async leave () {
    const had = !!this.room
    await this.room?.leave()
    this.room = null
    this.sync?.destroy()
    this.sync = null
    await this.torrents.stop()
    this.torrents.clearPeers()
    if (had) this.player.quit()
    this.player.setInputLocked(false)
    clearTimeout(this.pushTimer)
    this.pushTimer = null
    this.#reset()
    this.emit('state', this.snapshot())
  }
}
