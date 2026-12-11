/**
 * @file Watch Together: P2P room, playback sync and shared torrent.
 *
 * - The host also shares the movie's metadata (title, poster...), which is saved in the
 *   library of every member.
 * - A party can start from a movie already downloaded (its saved .torrent is shared).
 */

import { EventEmitter } from 'node:events'
import { Room } from './room.js'
import { normalizeCode, formatCode } from './code.js'
import { SyncManager } from './sync.js'
import { PartyTorrent, TORRENT_PORT } from './party-torrent.js'
import { cleanMeta, cleanWant } from '../services/library.js'
import { infoHashFromMagnet, sanitizeMagnet } from '../sources/magnet.js'
import { parseRelease } from '../media/release.js'
import { t } from '../i18n.js'

// Download phases a member can report
const PHASES = new Set(['idle', 'metadata', 'downloading', 'done'])
const HASH_RE = /^([0-9a-f]{40}|[0-9a-f]{64})$/i
const MAX_CHAT = 200 // chat lines kept

/** @returns {{ guestControl: boolean, autoLaunch: boolean, autoClose: boolean }} Room options of a new room. */
const defaultOptions = () => ({ guestControl: true, autoLaunch: true, autoClose: true })

/**
 * @param {number} s Position in seconds.
 * @returns {string} `m:ss` or `h:mm:ss`.
 */
function fmtTime (s) {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0')
}

/**
 * Checks a `torrent` message: a magnet link or a base64 .torrent, and an optional info hash.
 *
 * @param {object} m Message.
 * @returns {boolean} True if it is well-formed.
 */
function validSource (m) {
  const hasMagnet = typeof m.magnet === 'string' && m.magnet.startsWith('magnet:?') && m.magnet.length < 8192
  const hasFile = typeof m.file === 'string' && m.file.length < 7_000_000 // base64 of a .torrent < 5 MB
  const ihOk = m.ih === undefined || m.ih === null || (typeof m.ih === 'string' && HASH_RE.test(m.ih))
  return (hasMagnet || hasFile) && ihOk
}

/**
 * @param {*} p Port announced by a member.
 * @returns {boolean} True for a valid TCP port.
 */
const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65536
/**
 * @param {object} m `prog` message.
 * @returns {boolean} True if the info hash, phase and progress are valid.
 */
const validProg = (m) =>
  (m.ih === null || (typeof m.ih === 'string' && HASH_RE.test(m.ih))) && PHASES.has(m.phase) && Number.isFinite(m.progress) &&
  (m.full === undefined || typeof m.full === 'boolean') && (m.ep === undefined || m.ep === null || validEp(m.ep))
/**
 * @param {*} n Episode number.
 * @returns {boolean} True for a plausible episode number.
 */
const validEp = (n) => Number.isInteger(n) && n > 0 && n < 5000
/** @returns {object} Download state of a member who has nothing. */
const idleState = () => ({ ih: null, phase: 'idle', progress: 0, full: false, ep: null })
/**
 * @param {string} ip IPv4 or IPv6 address.
 * @param {number} port Port.
 * @returns {string} "ip:port", with IPv6 in brackets.
 */
const formatAddr = (ip, port) => (ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`)

/**
 * Watch Together logic, shared by the host and the guests.
 *
 * @fires PartyController#state With {@link PartyController#snapshot} whenever it changes.
 * @fires PartyController#voice-in `(memberId, packet)` for every voice packet to play.
 * @fires PartyController#voice-leave With the id of a member who left the room.
 */
export class PartyController extends EventEmitter {
  /**
   * @param {{ settings: object, library: object, downloads: object, sources: object, player: object }} deps Services.
   */
  constructor ({ settings, library, downloads, sources, player }) {
    super()
    this.settings = settings
    this.library = library
    this.downloads = downloads
    this.sources = sources
    this.player = player
    this.torrents = new PartyTorrent(settings.get().downloadDir, {
      ownedRoot: (ih, dir) => {
        const item = library.get(ih)
        return item?.dir === dir ? item.rootName ?? null : null
      }
    })
    this.room = null
    this.sync = null
    this.#reset()

    this.torrents.on('update', (u) => this.#onTorrentUpdate(u))
    this.torrents.on('ready-info', (info) => this.#onReadyInfo(info).catch((e) => console.log('[party] library', e.message)))
    this.torrents.on('net', () => this.#push())
    // Season: each episode is recorded in the library as soon as it is complete
    this.torrents.on('episodes', ({ infoHash, episodes }) => {
      if (this.library.get(infoHash)) this.library.upsert(infoHash, { episodes }).catch(() => {})
      this.#push()
    })
    this.torrents.on('error', (e) => this.#error(e))
    // Torrent refused (existing files, hidden name, no video): nothing is downloaded
    this.torrents.on('rejected', () => {
      this.torrents.stop().catch(() => {})
      this.readyPath = null
      this.lastTorrent = null
      this.myState = idleState()
      this.#broadcastProgress(true)
      this.#evaluate()
    })
    this.player.on('close', () => {
      const was = this.myWatching
      this.pendingLoad = false
      this.#setWatching(false)
      // Auto-close: when the host closes its player, everyone's closes
      if (was && !this.switching && this.room?.host && this.options.autoClose) this.room.broadcast({ t: 'close' })
    })
  }

  /** Resets the state of the room (after leaving, or before joining). */
  #reset () {
    this.currentSource = null // current { t: 'torrent', ... } message
    this.readyPath = null
    this.options = defaultOptions()
    this.lastPeers = []
    this.peerStates = new Map()
    this.peerWatching = new Map()
    this.peerVoice = new Map() // id -> { on, muted }
    this.myVoice = { on: false, muted: false }
    this.myState = idleState()
    this.myWatching = false
    this.resumeAfter = false // reopen the player once the new episode is everywhere
    this.pendingLoad = false // load the next episode in the open player once it is here
    this.switching = false // the player is closed by a change of media, not by the user
    this.summary = { allDone: false, allFull: false, done: 0, total: 1, hasTorrent: false }
    this.lastProgSent = { at: 0, phase: null, ih: null }
    this.lastTorrent = null
    this.desiredNet = null
    this.netRunning = false
    this.chat = []
    this.status = 'connecting'
    this.code = null
    this.error = null
  }

  /** @returns {boolean} True while in a room. */
  get active () {
    return !!this.room
  }

  /** @returns {string|null} Info hash of the party's movie (to block solo playback of another movie). */
  get infoHash () {
    return this.myState.ih
  }

  // ---------- State sent to the interface ----------

  /**
   * State of the party for the interface.
   *
   * @returns {object} Room, members, progress summary, options, chat and error.
   */
  snapshot () {
    const room = this.room
    return {
      active: !!room,
      code: formatCode(this.code),
      isHost: !!room?.host,
      status: this.status,
      members: this.#members(),
      summary: { ...this.summary, net: this.torrents.netState, canWatch: this.summary.allDone && !!this.readyPath },
      options: { ...this.options },
      torrent: this.lastTorrent,
      meta: this.currentSource?.meta ?? null,
      want: this.currentSource?.want ?? null,
      // Season party: episode being watched and episodes of the season
      episode: this.torrents.info?.episode ?? this.currentSource?.ep ?? null,
      season: this.currentSource?.want && !this.currentSource.want.episode ? this.torrents.episodeList() : null,
      watching: this.myWatching,
      canControl: !!room?.host || !!this.options.guestControl,
      chat: this.chat,
      error: this.error
    }
  }

  /** Sends the state to the interface, at most every 120 ms. */
  #push () {
    if (this.pushTimer) return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      this.emit('state', this.snapshot())
    }, 120)
  }

  /**
   * Shows an error in the party page.
   *
   * @param {Error|string} msg Error.
   */
  #error (msg) {
    this.error = typeof msg === 'string' ? msg : msg?.message ?? String(msg)
    this.#push()
  }

  /**
   * Adds a line to the chat (the last 200 are kept).
   *
   * @param {string} from Author (`•` for system lines).
   * @param {string} text Message.
   */
  #say (from, text) {
    this.chat.push({ from, text, at: Date.now() })
    if (this.chat.length > MAX_CHAT) this.chat.shift()
    this.#push()
  }

  /** @returns {object[]} Members with their download phase, progress and watching state. */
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
        full: !!s?.full,
        watching: me ? this.myWatching : !!this.peerWatching.get(p.id),
        voice: me ? { ...this.myVoice } : this.peerVoice.get(p.id) ?? { on: false, muted: false }
      }
    })
  }

  // ---------- Guest lock ----------

  /** Locks the player controls of a guest when the host keeps control. */
  #applyLock () {
    const locked = !!this.room && !this.room.host && !this.options.guestControl
    this.player.setInputLocked(locked)
    this.sync?.setLocked(locked)
  }

  /**
   * @param {{ guestControl?: boolean, autoLaunch?: boolean, autoClose?: boolean }} o Room options (from the host).
   */
  #setOptionsLocal (o) {
    this.options = { guestControl: o.guestControl !== false, autoLaunch: o.autoLaunch !== false, autoClose: o.autoClose !== false }
    this.#applyLock()
    this.#push()
  }

  /**
   * Records whether we are watching, and tells the others.
   *
   * @param {boolean} val True when mpv is open on the movie.
   */
  #setWatching (val) {
    const next = !!val
    if (next === this.myWatching) return
    this.myWatching = next
    this.room?.broadcast({ t: 'watching', watching: next })
    this.#push()
  }

  // ---------- Shared progress ----------

  /** @returns {object} `prog` message with our download state. */
  #progMsg () {
    const s = this.myState
    return { t: 'prog', ih: s.ih, phase: s.phase, progress: s.progress, full: s.full, ep: s.ep }
  }

  /**
   * Sends our progress to the room, at most once per second unless the phase changed.
   *
   * @param {boolean} [force=false] Send even if nothing changed.
   */
  #broadcastProgress (force = false) {
    if (!this.room) return
    const now = Date.now()
    const s = this.myState
    const last = this.lastProgSent
    const changed = last.phase !== s.phase || last.ih !== s.ih || last.full !== s.full || last.ep !== s.ep
    if (!force && !changed && now - last.at < 1000) return
    this.lastProgSent = { at: now, phase: s.phase, ih: s.ih, full: s.full, ep: s.ep }
    this.room.broadcast(this.#progMsg())
  }

  /**
   * Can everyone watch the current episode? Has everyone got every file? Once everyone
   * has everything, the torrent network is cut; if someone arrives later, it is reopened
   * in private mode (room members only).
   */
  #evaluate () {
    if (!this.room) return
    const me = this.myState
    const others = this.lastPeers.filter((p) => p.id !== this.room.myId).map((p) => this.peerStates.get(p.id))
    const same = (s) => s && s.ih && s.ih === me.ih
    const isDone = (s) => same(s) && s.phase === 'done' && (s.ep ?? null) === (me.ep ?? null)
    const doneCount = (me.phase === 'done' ? 1 : 0) + others.filter(isDone).length
    const total = others.length + 1
    const allDone = !!this.currentSource && me.phase === 'done' && doneCount === total
    // For a movie or an episode, "full" is the same as "done"; for a season, every episode
    const allFull = allDone && me.full && others.every((s) => same(s) && s.full)
    this.summary = { allDone, allFull, done: doneCount, total, hasTorrent: !!this.currentSource }
    // Season: we were watching when the episode changed, and it was not here yet; now it is
    if (this.resumeAfter && allDone && this.readyPath && !this.myWatching) {
      this.resumeAfter = false
      this.watch().catch((e) => this.#error(e))
    }

    if (allFull) this.desiredNet = 'offline'
    else if (this.torrents.netState === 'offline' && me.full) this.desiredNet = 'room'
    else this.desiredNet = null
    this.#runNet()
    this.#push()
  }

  /** Moves the torrent network towards the desired state, one step at a time. */
  async #runNet () {
    if (this.netRunning) return
    this.netRunning = true
    try {
      while (this.desiredNet && this.desiredNet !== this.torrents.netState) {
        const target = this.desiredNet
        if (target === 'offline') await this.torrents.closeNetwork()
        else await this.torrents.reopenForSeeding()
        if (this.torrents.netState !== target) break // no endless loop
      }
    } catch (e) {
      this.#error(e)
    } finally {
      this.netRunning = false
    }
  }

  /**
   * @param {object} u Progress from the party torrent.
   */
  #onTorrentUpdate (u) {
    this.readyPath = u.phase === 'done' ? u.path : null
    // New episode of the series being watched: load it in the open player
    if (this.pendingLoad && this.readyPath) {
      this.pendingLoad = false
      if (this.player.isOpen) {
        this.sync?.reset()
        this.player.open(this.readyPath, { title: this.#title() }).catch((e) => this.#error(e))
      } else {
        this.#setWatching(false)
      }
    }
    this.myState = {
      ih: u.infoHash ?? this.myState.ih,
      phase: u.phase,
      progress: u.phase === 'done' ? 1 : u.progress ?? 0,
      full: u.phase === 'done' && u.full !== false,
      ep: u.episode ?? null
    }
    this.lastTorrent = u
    if (this.myState.full && u.infoHash) {
      const item = this.library.get(u.infoHash)
      if (item && item.status !== 'done') {
        this.library.upsert(u.infoHash, { status: 'done', completedAt: Date.now(), error: null }).catch(() => {})
      }
    }
    this.#broadcastProgress(false)
    this.#evaluate()
  }

  /**
   * The torrent is ready: it is added to the library with the host's information.
   *
   * @param {object} info File details from the party torrent.
   */
  async #onReadyInfo ({ infoHash, dir, rootName, files, filePath, fileSize, episodes, torrentFile }) {
    const prev = this.library.get(infoHash)
    const src = this.currentSource
    await this.library.upsert(infoHash, {
      status: prev?.status === 'done' ? 'done' : 'downloading',
      dir,
      rootName,
      files,
      episodes,
      // A season stays a season in the library, even after a party on one of its episodes
      want: prev?.want && !prev.want.episode ? prev.want : src?.want ?? prev?.want ?? null,
      filePath,
      fileSize,
      meta: src?.meta ? src.meta : prev?.meta ?? { title: rootName },
      release: prev?.release ?? (src?.release ? { name: String(src.release.name ?? '').slice(0, 300), sourceName: 'Watch Together' } : { name: rootName, sourceName: 'Watch Together' }),
      magnet: prev?.magnet ?? src?.magnet ?? null
    })
    if (torrentFile) await this.library.saveTorrentFile(infoHash, torrentFile)
  }

  // ---------- Room ----------

  /**
   * Leaves any current room, then joins a new one.
   *
   * @param {string} code Canonical room code.
   * @param {string} name Nickname.
   * @param {boolean} host True for the host.
   * @param {object} [keyPair] Host key pair.
   */
  async #start (code, name, host, keyPair) {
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
      this.peerVoice.delete(id)
      this.emit('voice-leave', id)
    })
    // Voice packets go straight to the interface, only between members who are both in voice
    room.on('voice', (peer, buf) => {
      if (this.myVoice.on && this.peerVoice.get(peer.id)?.on) this.emit('voice-in', peer.id, buf)
    })
    this.sync.on('remote', ({ name: who, kind, pos }) => this.#say('•', t('party.remote.' + kind, { name: who, time: fmtTime(pos) })))
    room.on('msg', (peer, m) => this.#onMessage(peer, m))

    await room.join(code, name, host, keyPair)
    this.#push()
  }

  /**
   * Handles a message from a member. Only the host's `options`, `launch` and `torrent`
   * messages are accepted.
   *
   * @param {object} peer Member (with `host` set from its authenticated key).
   * @param {object} m Message.
   */
  #onMessage (peer, m) {
    const room = this.room
    if (!room) return

    if (m.t === 'ps') {
      // If the host forbids guest control, only its commands count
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
        room.sendTo(peer.id, { t: 'voice', ...this.myVoice })
        if (room.host) {
          room.sendTo(peer.id, { t: 'options', options: this.options })
          if (this.currentSource) room.sendTo(peer.id, this.currentSource)
        }
        break
      case 'voice':
        if (typeof m.on === 'boolean' && typeof m.muted === 'boolean') {
          this.peerVoice.set(peer.id, { on: m.on, muted: m.muted })
          this.#push()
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
      case 'close':
        // The host closed its player (auto-close option)
        if (peer.host && this.options.autoClose && this.myWatching) this.player.quit()
        break
      case 'tport':
        if (validPort(m.port) && peer.ip) this.torrents.addPeer(peer.id, formatAddr(peer.ip, m.port))
        break
      case 'prog':
        if (validProg(m)) {
          this.peerStates.set(peer.id, {
            ih: m.ih,
            phase: m.phase,
            progress: Math.min(Math.max(m.progress, 0), 1),
            full: m.full ?? m.phase === 'done',
            ep: m.ep ?? null
          })
          this.#evaluate()
        }
        break
      case 'episode':
        // Season party: the host changes the episode
        if (peer.host && (m.ep === null || validEp(m.ep))) this.#applyEpisode(m.ep)
        break
      case 'torrent':
        // A torrent is accepted only from the host
        if (peer.host && validSource(m)) this.#applySource(m).catch((e) => this.#error(e))
        break
    }
  }

  // ---------- Shared torrent ----------

  /**
   * Starts the movie announced by a `torrent` message (ours or the host's).
   *
   * @param {object} msg `torrent` message.
   * @throws {Error} If the magnet link is invalid or the torrent cannot start.
   */
  async #applySource (msg) {
    const meta = msg.meta ? cleanMeta(msg.meta) : null
    const magnet = msg.magnet ? sanitizeMagnet(msg.magnet) : undefined
    if (msg.magnet && !magnet) throw new Error(t('err.invalidSource'))
    const clean = {
      t: 'torrent',
      ih: magnet ? infoHashFromMagnet(magnet) : msg.ih ?? null,
      magnet,
      file: msg.file,
      meta,
      release: msg.release && typeof msg.release.name === 'string' ? { name: msg.release.name.slice(0, 300) } : null,
      want: meta?.mediaType === 'tv' ? cleanWant(msg.want) : null
    }
    // Season party: episode watched first (null = the first one of the season)
    clean.ep = clean.want && !clean.want.episode && validEp(msg.ep) ? msg.ep : null
    // Another episode of the same series while watching: the open player switches to it as
    // soon as its file is here. Another movie: the player closes, and the new one downloads.
    const prev = this.currentSource
    const sameShow = !!prev && prev.meta?.mediaType === 'tv' && meta?.mediaType === 'tv' &&
      (clean.ih === prev.ih || (meta.tmdbId != null && meta.tmdbId === prev.meta.tmdbId))
    this.currentSource = clean
    this.readyPath = null
    this.lastTorrent = null
    this.error = null
    this.resumeAfter = false
    this.pendingLoad = false
    if (sameShow && this.myWatching && this.player.isOpen) {
      this.pendingLoad = true
      this.sync?.reset()
      this.player.setPause(true).catch(() => {})
    } else {
      this.#quitForSwitch()
    }
    this.myState = { ...idleState(), ih: clean.ih, phase: 'metadata' }
    this.#broadcastProgress(true)
    this.#evaluate()

    // Already in the library? The existing files are checked instead of downloading again
    const known = clean.ih ? this.library.get(clean.ih) : null
    if (clean.ih) await this.downloads.detach(clean.ih)
    const dir = known?.dir ?? this.settings.get().downloadDir

    try {
      const source = clean.magnet ?? Buffer.from(clean.file, 'base64')
      await this.torrents.start(source, { dir, want: clean.want, episode: clean.ep })
    } catch (e) {
      this.currentSource = null
      this.pendingLoad = false
      this.myState = idleState()
      this.#broadcastProgress(true)
      this.#evaluate()
      throw e
    }
  }

  /**
   * Host only: starts the movie locally, then announces it to the room.
   *
   * @param {object} msg `torrent` message.
   */
  async #share (msg) {
    if (!this.room?.host || !validSource(msg)) throw new Error(t('err.hostOnly'))
    await this.#applySource(msg) // if the torrent is invalid, nothing is broadcast
    this.room.broadcast(this.currentSource)
  }

  // ---------- Public actions ----------

  /**
   * @param {string} [name] Nickname typed by the user.
   * @returns {string} The nickname, the saved one, or "Guest".
   */
  nickname (name) {
    const n = String(name ?? '').trim().slice(0, 24) || this.settings.get().party.nickname || t('party.guest')
    return n
  }

  /**
   * Creates a room.
   *
   * @param {{ name?: string, from?: object|null }} [opts] Nickname and starting movie:
   *   - `{ type: 'result', resultId, movie }`: a search result (not downloaded yet);
   *   - `{ type: 'library', infoHash }`: a movie of the library;
   *   - `null`: empty room, movie chosen later.
   * @returns {Promise<string>} Formatted room code.
   */
  async create ({ name, from } = {}) {
    const { code, keyPair } = Room.createHost()
    await this.#start(code, this.nickname(name), true, keyPair)
    if (from) {
      try {
        await this.shareFrom(from)
      } catch (e) {
        await this.leave() // no half-created room
        throw e
      }
    }
    return formatCode(code)
  }

  /**
   * Joins a room.
   *
   * @param {{ code: string, name?: string }} opts Code typed by the user and nickname.
   * @returns {Promise<string>} Formatted room code.
   * @throws {Error} If the code is invalid.
   */
  async join ({ code, name }) {
    const c = normalizeCode(code)
    if (!c) throw new Error(t('err.invalidCode'))
    await this.#start(c, this.nickname(name), false)
    return formatCode(c)
  }

  /**
   * Host only: shares a movie with the room.
   *
   * @param {object} from `{ type: 'result'|'library'|'magnet'|'file', ... }`.
   * @returns {Promise<void>}
   * @throws {Error} If we are not the host or the source is invalid.
   */
  async shareFrom (from) {
    if (!this.room?.host) throw new Error(t('err.hostOnly'))
    if (from?.type === 'result') {
      const r = this.sources.get(from.resultId)
      if (!r) throw new Error(t('err.resultExpired'))
      const src = await this.sources.resolve(from.resultId)
      return this.#share({
        t: 'torrent',
        ih: src.magnet ? infoHashFromMagnet(src.magnet) : r.infoHash ?? null,
        magnet: src.magnet,
        file: src.torrent ? src.torrent.toString('base64') : undefined,
        meta: from.movie ?? { title: parseRelease(r.name).title || r.name, year: parseRelease(r.name).year },
        release: { name: r.name },
        want: from.want ?? null,
        ep: from.ep ?? null
      })
    }
    if (from?.type === 'library') {
      const item = this.library.get(from.infoHash)
      if (!item) throw new Error(t('err.notInLibrary'))
      const torrent = await this.library.torrentFile(item.infoHash)
      if (!torrent && !item.magnet) throw new Error(t('err.noSavedSource'))
      // Series: one episode, or the whole season (the missing episodes are downloaded too)
      let want = null
      if (item.meta?.mediaType === 'tv') {
        const eps = item.episodes ?? []
        const seasons = [...new Set(eps.map((e) => e.season).concat(item.want?.season ?? []).filter((n) => n !== null))]
        if (from.want) want = from.want
        else if (eps.length === 1) want = { season: eps[0].season, episode: eps[0].episode }
        else if (seasons.length === 1) want = { season: seasons[0], episode: null }
        else throw new Error(t('err.chooseEpisode'))
      }
      return this.#share({
        t: 'torrent',
        ih: item.infoHash,
        // The saved .torrent saves the guests from fetching the metadata on the DHT
        file: torrent ? torrent.toString('base64') : undefined,
        magnet: torrent ? undefined : item.magnet,
        meta: item.meta,
        release: item.release ? { name: item.release.name } : null,
        want,
        ep: from.ep ?? null
      })
    }
    if (from?.type === 'magnet') {
      return this.#share({ t: 'torrent', magnet: String(from.magnet ?? '').trim(), meta: { title: t('party.magnetTitle') } })
    }
    if (from?.type === 'file' && Buffer.isBuffer(from.buffer)) {
      return this.#share({ t: 'torrent', file: from.buffer.toString('base64'), meta: { title: t('party.torrentFileTitle') } })
    }
    throw new Error(t('err.invalidSource'))
  }

  /**
   * Host only: changes the room options and tells the guests.
   *
   * @param {{ guestControl?: boolean, autoLaunch?: boolean, autoClose?: boolean }} o Options.
   * @returns {object} Current options.
   */
  setOptions (o) {
    if (!this.room?.host || !o || typeof o !== 'object') return this.options
    this.#setOptionsLocal(o)
    this.room.broadcast({ t: 'options', options: this.options })
    return this.options
  }

  /**
   * Sends a chat message.
   *
   * @param {string} text Message (500 characters max).
   */
  chatSend (text) {
    const msg = String(text ?? '').trim().slice(0, 500)
    if (!msg || !this.room) return
    this.room.chat(msg)
  }

  /**
   * Opens the movie in mpv once everyone has it; the host also launches it for the guests
   * when auto-launch is on.
   *
   * @throws {Error} If not everyone has finished downloading.
   */
  async watch () {
    if (!this.readyPath) return
    if (!this.summary.allDone) throw new Error(t('err.notAllDone'))
    await this.player.open(this.readyPath, { title: this.#title() })
    this.#setWatching(true)
    if (this.room?.host && this.options.autoLaunch) this.room.broadcast({ t: 'launch' })
  }

  /** @returns {string} Title of the player window: the movie, or the series and its episode code. */
  #title () {
    const w = this.currentSource?.want
    const ep = w?.episode ?? this.torrents.info?.episode
    const pad = (n) => String(n).padStart(2, '0')
    const title = this.currentSource?.meta?.title ?? ''
    return w && ep ? `${title} S${pad(w.season)}E${pad(ep)}` : title
  }

  /** Closes the player because the media changed (this does not trigger auto-close). */
  #quitForSwitch () {
    this.#setWatching(false)
    if (!this.player.isOpen) return
    this.switching = true
    this.player.once('close', () => { this.switching = false })
    this.player.quit()
  }

  /**
   * Host only, Watch Together on a season: moves the room to another episode of the season.
   *
   * @param {number|null} ep Episode number.
   * @throws {Error} If we are not the host or the party is not a season.
   */
  setEpisode (ep) {
    const src = this.currentSource
    if (!this.room?.host) throw new Error(t('err.hostOnly'))
    if (!src?.want || src.want.episode || !(ep === null || validEp(ep))) return
    this.#applyEpisode(ep)
    this.room.broadcast({ t: 'episode', ep })
  }

  /**
   * Switches to another episode of the season: the player closes, and the new episode
   * gets the download priority.
   *
   * @param {number|null} ep Episode number.
   */
  #applyEpisode (ep) {
    const src = this.currentSource
    if (!src?.want || src.want.episode) return
    if ((this.torrents.info?.episode ?? src.ep) === ep && src.ep === ep) return
    src.ep = ep // late arrivals receive the right episode with the torrent message
    const was = this.myWatching
    this.torrents.setEpisode(ep) // updates readyPath at once if the episode is already here
    if (was && this.readyPath) {
      // Already on disk: the open player switches to it, paused at the start
      this.sync?.reset()
      this.player.open(this.readyPath, { title: this.#title() }).catch((e) => this.#error(e))
    } else if (was) {
      // Not here yet: the player closes and comes back once everyone has it
      this.#quitForSwitch()
      this.resumeAfter = true
    }
    this.#broadcastProgress(true)
    this.#evaluate()
    const code = 'S' + String(src.want.season).padStart(2, '0') + 'E' + String(ep ?? 1).padStart(2, '0')
    this.#say('•', t('party.episodeChanged', { ep: code }))
  }

  /**
   * Joins or leaves the voice chat, or mutes the microphone, and tells the room.
   *
   * @param {{ on: boolean, muted: boolean }} v New voice state.
   * @returns {{ on: boolean, muted: boolean }} Current state.
   */
  setVoice (v) {
    if (!this.room) return { on: false, muted: false }
    this.myVoice = { on: !!v.on, muted: !!v.muted }
    this.room.broadcast({ t: 'voice', ...this.myVoice })
    this.#push()
    return { ...this.myVoice }
  }

  /**
   * Sends a voice packet from the microphone to the members who are in voice.
   *
   * @param {Uint8Array} buf Encoded audio packet.
   */
  voiceSend (buf) {
    if (!this.room || !this.myVoice.on || this.myVoice.muted) return
    const ids = []
    for (const [id, v] of this.peerVoice) if (v.on) ids.push(id)
    if (ids.length) this.room.sendVoice(buf, ids)
  }

  /** @returns {boolean} True if we may control playback. */
  canControl () {
    return !!this.room?.host || !!this.options.guestControl
  }

  /** Leaves the room, stops the shared torrent and closes the player. */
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
