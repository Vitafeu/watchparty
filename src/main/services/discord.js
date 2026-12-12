/**
 * @file Discord Rich Presence: shows on the user's Discord profile what they are watching
 * (alone or in a Watch Together room), if they turn it on in the settings.
 *
 * Talks to the Discord app running on this computer through its local IPC socket (a named
 * pipe on Windows, a Unix socket on Linux); nothing goes over the network from here.
 * Protocol: frames of `[opcode int32 LE][length int32 LE][JSON]`; opcode 0 = handshake,
 * 1 = command, 2 = close, 3 = ping, 4 = pong.
 */

import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { t } from '../i18n.js'

/**
 * Application id of WatchParty in the Discord Developer Portal (public, not a secret): paste it
 * between the quotes. Without it, Rich Presence is unavailable. See "Discord Rich Presence" in
 * the README.
 */
export const DISCORD_CLIENT_ID = process.env.WATCHPARTY_DISCORD_CLIENT_ID || '1581261079797956711'

const PROJECT_URL = 'https://github.com/Vitafeu/watchparty'
const ICON_URL = 'https://raw.githubusercontent.com/Vitafeu/watchparty/main/build/icon.png'
const RETRY_MS = 30_000 // Discord not running: try again later
const MIN_GAP_MS = 4500 // Discord accepts about 5 updates per 20 s
const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 }

/**
 * @returns {string[]} Possible paths of Discord's IPC socket, most likely first.
 */
function socketPaths () {
  const out = []
  for (let i = 0; i < 10; i++) {
    if (process.platform === 'win32') {
      out.push(`\\\\?\\pipe\\discord-ipc-${i}`)
      continue
    }
    const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || os.tmpdir()
    // Native app, then the Flatpak and Snap packages of Discord
    out.push(path.join(base, `discord-ipc-${i}`))
    out.push(path.join(base, 'app', 'com.discordapp.Discord', `discord-ipc-${i}`))
    out.push(path.join(base, 'snap.discord', `discord-ipc-${i}`))
  }
  return out
}

/**
 * @param {number} op Opcode.
 * @param {object} data Payload.
 * @returns {Buffer} Encoded frame.
 */
function encode (op, data) {
  const json = Buffer.from(JSON.stringify(data), 'utf8')
  const head = Buffer.alloc(8)
  head.writeInt32LE(op, 0)
  head.writeInt32LE(json.length, 4)
  return Buffer.concat([head, json])
}

/**
 * @param {string} text Text for a Discord field (2 to 128 characters).
 * @returns {string} Trimmed text.
 */
const field = (text) => {
  const s = String(text ?? '').trim().slice(0, 128)
  return s.length >= 2 ? s : s.padEnd(2, ' ')
}

/**
 * Connection to the local Discord app.
 *
 * @fires DiscordClient#ready When the handshake is done.
 * @fires DiscordClient#close When the connection is lost.
 */
class DiscordClient extends EventEmitter {
  /**
   * @param {string} clientId Application id.
   */
  constructor (clientId) {
    super()
    this.clientId = clientId
    this.sock = null
    this.buf = Buffer.alloc(0)
    this.ready = false
  }

  /**
   * Connects to the first socket that answers.
   *
   * @returns {Promise<void>}
   * @throws {Error} If Discord is not running.
   */
  async connect () {
    for (const p of socketPaths()) {
      const sock = await new Promise((resolve) => {
        const s = net.createConnection(p)
        s.once('connect', () => resolve(s))
        s.once('error', () => resolve(null))
      })
      if (!sock) continue
      this.sock = sock
      sock.on('data', (d) => this.#onData(d))
      sock.on('error', () => {})
      sock.on('close', () => {
        this.ready = false
        this.sock = null
        this.emit('close')
      })
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('handshake timeout')), 5000)
        this.once('ready', () => { clearTimeout(timer); resolve() })
        this.once('close', () => { clearTimeout(timer); reject(new Error('closed')) })
        sock.write(encode(OP.HANDSHAKE, { v: 1, client_id: this.clientId }))
      })
      return
    }
    throw new Error('Discord is not running')
  }

  /**
   * @param {Buffer} d Bytes from Discord.
   */
  #onData (d) {
    this.buf = Buffer.concat([this.buf, d])
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0)
      const len = this.buf.readInt32LE(4)
      if (len < 0 || len > 1 << 20) return this.close() // nonsense: drop the connection
      if (this.buf.length < 8 + len) return
      let msg = null
      try { msg = JSON.parse(this.buf.subarray(8, 8 + len).toString('utf8')) } catch {}
      this.buf = this.buf.subarray(8 + len)
      if (op === OP.PING) this.sock?.write(encode(OP.PONG, msg ?? {}))
      else if (op === OP.CLOSE) this.close()
      else if (op === OP.FRAME && msg?.evt === 'READY') {
        this.ready = true
        this.emit('ready')
      } else if (op === OP.FRAME && msg?.evt === 'ERROR') {
        console.log('[discord]', msg.data?.message ?? 'error')
      }
    }
  }

  /**
   * Sets (or clears, with null) the activity shown on the profile.
   *
   * @param {object|null} activity Discord activity.
   */
  setActivity (activity) {
    if (!this.ready || !this.sock) return
    this.sock.write(encode(OP.FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid, activity: activity ?? undefined },
      nonce: Math.random().toString(36).slice(2)
    }))
  }

  /** Closes the connection. */
  close () {
    try { this.sock?.end(encode(OP.CLOSE, {})) } catch {}
    this.sock?.destroy()
    this.sock = null
    this.ready = false
  }
}

/** What the profile shows, kept in sync with the player and the room. */
export class DiscordPresence {
  /**
   * @param {{ settings: object, player: object, party: object, solo: object, library: object }} deps Services.
   */
  constructor ({ settings, player, party, solo, library }) {
    this.settings = settings
    this.player = player
    this.party = party
    this.solo = solo
    this.library = library
    this.client = null
    this.connecting = false
    this.retryTimer = null
    this.sendTimer = null
    this.lastSent = 0
    this.lastKey = null
    this.lastActivity = null
    this.state = 'off' // off | unavailable | connecting | connected | not running

    const refresh = () => this.#schedule()
    player.on('state', refresh)
    player.on('close', refresh)
    party.on('state', refresh)
    settings.on('change', () => this.#apply())
  }

  /** @returns {boolean} True if this build has an application id. */
  static get available () {
    return !!DISCORD_CLIENT_ID
  }

  /** @returns {boolean} True when the user turned it on. */
  get enabled () {
    return DiscordPresence.available && this.settings.get().prefs.discord === true
  }

  /** Starts (or stops) according to the settings. */
  start () {
    this.#apply()
  }

  /**
   * @param {string} state New connection state (logged when it changes).
   */
  #setState (state) {
    if (state === this.state) return
    this.state = state
    const text = {
      off: 'off',
      unavailable: 'unavailable (no application id in this build)',
      connecting: 'connecting to the Discord app…',
      connected: 'connected: the activity shows on the profile',
      'not running': `Discord app not found (not running?), trying again every ${RETRY_MS / 1000} s`
    }[state]
    console.log('[discord]', text)
  }

  /** Connects or disconnects after a change of settings, and refreshes the activity. */
  #apply () {
    if (!DiscordPresence.available) return this.#setState('unavailable')
    if (!this.enabled) {
      this.#setState('off')
      clearTimeout(this.retryTimer)
      if (this.client) {
        this.client.setActivity(null)
        this.client.close()
        this.client = null
      }
      return
    }
    this.lastKey = null // the title setting may have changed
    if (!this.client?.ready) this.#connect()
    else this.#schedule()
  }

  /** Connects to Discord, retrying later if it is not running. */
  async #connect () {
    if (this.connecting || !this.enabled) return
    this.connecting = true
    clearTimeout(this.retryTimer)
    if (this.state !== 'not running') this.#setState('connecting')
    const client = new DiscordClient(DISCORD_CLIENT_ID)
    try {
      await client.connect()
      this.client = client
      this.#setState('connected')
      client.on('close', () => {
        if (this.client === client) this.client = null
        if (!this.enabled) return
        console.log('[discord] connection to the Discord app closed')
        this.#setState('not running')
        this.retryTimer = setTimeout(() => this.#connect(), RETRY_MS)
      })
      this.lastKey = null
      this.#schedule()
    } catch {
      client.close()
      if (this.enabled) {
        this.#setState('not running')
        this.retryTimer = setTimeout(() => this.#connect(), RETRY_MS)
      }
    } finally {
      this.connecting = false
    }
  }

  /** Sends the activity soon, respecting Discord's rate limit; only when it changed. */
  #schedule () {
    if (!this.client?.ready || this.sendTimer) return
    const wait = Math.max(0, this.lastSent + MIN_GAP_MS - Date.now())
    this.sendTimer = setTimeout(() => {
      this.sendTimer = null
      const activity = this.#activity()
      // Timestamps move with the playback: a few seconds of difference are not worth an update
      const key = JSON.stringify({ ...activity, timestamps: undefined }) + (activity?.timestamps ? Math.round(activity.timestamps.start / 10000) : '')
      if (key === this.lastKey) return
      this.lastKey = key
      this.lastSent = Date.now()
      this.client?.setActivity(activity)
    }, wait)
  }

  /** @returns {object|null} Activity for what the user is doing now, or null (nothing to show). */
  #activity () {
    const showTitle = this.settings.get().prefs.discordTitle !== false
    const p = this.player.state
    const open = this.player.isOpen
    const party = this.party.active ? this.party.snapshot() : null
    let meta = null
    let ep = null
    if (party?.meta) {
      meta = party.meta
      if (party.want) ep = { season: party.want.season, episode: party.want.episode ?? party.episode }
    } else if (open && this.solo.current) {
      meta = this.library.get(this.solo.current.ih)?.meta ?? null
      ep = this.solo.current.ep
    }
    if (!party && !open) return null

    const tv = meta?.mediaType === 'tv'
    const code = ep?.episode ? 'S' + String(ep.season).padStart(2, '0') + 'E' + String(ep.episode).padStart(2, '0') : ''
    const watching = open && (party ? party.watching : true)
    const details = meta
      ? (showTitle ? meta.title + (code ? ' · ' + code : '') : (tv ? t('discord.aShow') : t('discord.aMovie')))
      : t('discord.inRoom')
    let state
    if (party) {
      const n = party.members.length
      state = watching ? t('discord.together', { count: n }) : meta ? t('discord.waiting', { count: n }) : t('discord.choosing', { count: n })
    } else {
      state = t('discord.alone')
    }
    if (watching && p.pause) state = t('discord.paused') + ' · ' + state

    const activity = {
      type: 3, // "Watching"
      details: field(details),
      state: field(state),
      assets: {
        large_image: showTitle && meta?.posterPath ? `https://image.tmdb.org/t/p/w342${meta.posterPath}` : ICON_URL,
        large_text: field(showTitle && meta ? meta.title : 'WatchParty'),
        small_image: ICON_URL,
        small_text: 'WatchParty'
      },
      buttons: [{ label: field(t('discord.getApp')), url: PROJECT_URL }]
    }
    if (watching && !p.pause && p.duration > 0) {
      const start = Date.now() - Math.max(0, p.pos) * 1000
      activity.timestamps = { start: Math.round(start), end: Math.round(start + p.duration * 1000) }
    }
    return activity
  }
}
