/**
 * @file Peer-to-peer room over Hyperswarm.
 *
 * Members find each other on the DHT through a topic derived from the room code, and
 * exchange newline-delimited JSON messages over encrypted connections.
 */

import Hyperswarm from 'hyperswarm'
import DHT from 'hyperdht'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'
import { newCode, isHostKey } from './code.js'
import { RelayNode, relayKeyPair, dhtOptions } from './relay.js'

const REFRESH_MS = 10_000 // search again while alone, or while a member is out of reach

// Safeguards against a malicious or faulty member
const MAX_PEERS = 16 // beyond this, new connections are refused
const MAX_LINE = 8 * 1024 * 1024 // one message = one JSON line (a base64 .torrent is < 7 MB)
const RATE_BURST = 60 // messages tolerated in a row
const RATE_PER_SEC = 25 // then average rate
const MAX_DROPPED = 500 // refused messages before the connection is closed

// Voice: unreliable datagrams on the same encrypted connection (no retransmission, so no
// waiting for a lost packet). 10 ms frames make 100 packets per second.
const VOICE_MAX_BYTES = 1200
const VOICE_BURST = 200
const VOICE_PER_SEC = 150

// Control and text-direction characters (fake names, fake messages)
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
/**
 * Cleans text received from a member.
 *
 * @param {*} v Name or message.
 * @param {number} max Maximum length.
 * @returns {string} Text without control or direction characters, trimmed and truncated.
 */
export const cleanText = (v, max) => String(v ?? '').replace(CONTROL_RE, ' ').trim().slice(0, max)

/**
 * @param {*} n Network description from a member.
 * @returns {{ randomized: boolean, firewalled: boolean }|null} Clean description, or null if unknown.
 */
const cleanNet = (n) => (n && typeof n.randomized === 'boolean' ? { randomized: n.randomized, firewalled: !!n.firewalled } : null)

// DHT shared between rooms: created once and reused
let sharedDHT = null

/** @returns {DHT} The shared DHT node, created (again) if needed. */
function getDHT () {
  if (!sharedDHT || sharedDHT.destroyed) sharedDHT = new DHT(dhtOptions())
  return sharedDHT
}

/**
 * To be called when the app starts: the DHT bootstraps while the user types a code.
 */
export function warmUp () {
  const dht = getDHT()
  const t0 = Date.now()
  dht.fullyBootstrapped().then(() => {
    console.log(`[dht] warmed up in ${Date.now() - t0} ms | firewalled: ${dht.firewalled} | randomized NAT: ${dht.randomized}`)
  })
}

/**
 * @returns {{ ready: boolean, firewalled: boolean|null, randomized: boolean|null }} Network as the
 *   DHT sees it (for the diagnostic report).
 */
export function networkInfo () {
  const dht = sharedDHT
  if (!dht || dht.destroyed) return { ready: false, firewalled: null, randomized: null }
  return { ready: !!dht.bootstrapped, firewalled: dht.firewalled, randomized: dht.randomized }
}

/**
 * Watch Together room.
 *
 * @fires Room#peers With the member list (self first) whenever it changes.
 * @fires Room#status `'connecting'`, `'searching'` or `'ready'`.
 * @fires Room#chat `{ from, text }` for every chat message, including our own.
 * @fires Room#msg `(peer, message)` for every other message.
 * @fires Room#leave With the id of a member who left.
 * @fires Room#voice `(peer, datagram)` for every voice packet received.
 * @fires Room#relay With the id of the member who relays the difficult connections (or null).
 */
export class Room extends EventEmitter {
  /**
   * @param {{ version?: string|null }} [opts] Version of the app, told to the other members.
   */
  constructor ({ version = null } = {}) {
    super()
    this.version = version
    this.peers = new Map() // id -> { id, name, host, ip, conn, version }
    this.members = new Set() // ids the host says are in the room
    this.announced = false
    this.status = null
    this.t0 = Date.now()
    this.refreshTimer = null
    this.discovery = null
    this.net = null // our network: { randomized, firewalled }, once the DHT is ready
    this.relayId = null // member who runs the room's relay
    this.relayNode = null // our relay server, when we are that member
  }

  /**
   * Key pair of the host and room code, which contains the fingerprint of its public key.
   *
   * @returns {{ keyPair: { publicKey: Buffer, secretKey: Buffer }, code: string }} Host identity and code.
   */
  static createHost () {
    const keyPair = DHT.keyPair()
    return { keyPair, code: newCode(keyPair.publicKey) }
  }

  /**
   * Logs a message with the time elapsed since joining.
   *
   * @param {string} msg Message.
   */
  #log (msg) {
    console.log(`[+${((Date.now() - this.t0) / 1000).toFixed(1)}s] ${msg}`)
  }

  /**
   * Joins (or creates) the room.
   *
   * @param {string} code Canonical room code.
   * @param {string} name Our nickname.
   * @param {boolean} [host=false] True for the host.
   * @param {{ publicKey: Buffer, secretKey: Buffer }} [keyPair] Host key pair (from {@link Room.createHost}).
   */
  async join (code, name, host = false, keyPair = undefined) {
    this.t0 = Date.now()
    this.code = code
    this.name = name
    this.host = host

    const dht = getDHT()
    // When hole punching fails (both sides behind strict NATs), the connection goes through
    // the room's relay instead (see relay.js)
    const relayKey = relayKeyPair(code).publicKey
    this.swarm = new Hyperswarm({
      dht,
      ...(keyPair ? { keyPair } : {}),
      relayThrough: (force) => (force && this.relayId ? relayKey : null)
    })
    this.myId = this.swarm.keyPair.publicKey.toString('hex')
    this.#log('join requested')

    dht.fullyBootstrapped().then(() => {
      this.#log(`DHT ready | firewalled: ${dht.firewalled} | randomized NAT: ${dht.randomized} | host: ${dht.host} | port: ${dht.port}`)
      if (!this.swarm || this.swarm.destroyed) return
      this.net = { randomized: !!dht.randomized, firewalled: !!dht.firewalled }
      this.broadcast({ t: 'net', ...this.net })
      this.#electRelay()
    })

    let wasConnecting = 0
    this.swarm.on('update', () => {
      const n = this.swarm.connecting
      if (n !== wasConnecting) {
        this.#log(`connection attempts: ${n} | connections: ${this.swarm.connections.size}`)
        wasConnecting = n
      }
    })

    const topic = crypto.createHash('sha256').update('watchparty:' + code).digest()
    this.swarm.on('connection', (conn, info) => this.#onConnection(conn, info))

    this.discovery = this.swarm.join(topic, { server: true, client: true })
    this.#emitPeers()
    this.discovery.flushed().then(() => {
      this.#log('room announced on the DHT')
      this.announced = true
      this.#updateStatus()
    })

    // While alone, or while the host lists members we are not connected to (two guests that
    // joined at the same moment can each miss the other's announcement), search again
    this.refreshTimer = setInterval(() => {
      const missing = [...this.members].filter((id) => id !== this.myId && !this.peers.has(id)).length
      if (this.peers.size > 0 && missing === 0) return
      this.#log(missing ? `searching again (${missing} member(s) not reached)` : 'searching again')
      try {
        Promise.resolve(this.discovery.refresh({ client: true, server: true })).catch(() => {})
      } catch {}
    }, REFRESH_MS)
  }

  /**
   * New encrypted connection with a member.
   *
   * @param {object} conn Hyperswarm connection (duplex stream).
   * @param {{ publicKey: Buffer }} info Peer info; the public key is authenticated.
   */
  #onConnection (conn, info) {
    const id = info.publicKey.toString('hex')
    if (this.peers.size >= MAX_PEERS || this.peers.has(id)) {
      this.#log(`connection refused (${this.peers.has(id) ? 'already connected' : 'room full'})`)
      conn.on('error', () => {})
      conn.destroy()
      return
    }
    const ip = conn.rawStream?.remoteHost ?? null
    // The host is recognized by its public key (authenticated by Hyperswarm), never by what it claims
    const host = !this.host && isHostKey(this.code, info.publicKey)
    this.#log(`connection opened with ${id.slice(0, 8)} | ip: ${ip}${host ? ' | host' : ''}`)
    const peer = { id, name: id.slice(0, 6), host, ip, conn }
    this.peers.set(id, peer)

    // Rate limit per member (token bucket)
    let tokens = RATE_BURST
    let last = Date.now()
    let dropped = 0
    const allow = () => {
      const now = Date.now()
      tokens = Math.min(RATE_BURST, tokens + ((now - last) / 1000) * RATE_PER_SEC)
      last = now
      if (tokens < 1) return false
      tokens -= 1
      return true
    }

    const decoder = new StringDecoder('utf8')
    let buf = ''
    conn.on('data', (data) => {
      const scanFrom = buf.length
      buf += decoder.write(data)
      let i = buf.indexOf('\n', scanFrom)
      while (i >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (allow()) {
          try { this.#onMessage(peer, JSON.parse(line)) } catch {}
        } else if (++dropped > MAX_DROPPED) {
          this.#log(`${id.slice(0, 8)} sends too many messages: connection closed`)
          return conn.destroy()
        }
        i = buf.indexOf('\n')
      }
      if (buf.length > MAX_LINE) {
        this.#log(`${id.slice(0, 8)}: message too long, connection closed`)
        buf = ''
        conn.destroy()
      }
    })
    conn.on('error', (e) => this.#log(`connection error: ${e.message}`))

    // Voice datagrams, with their own rate limit
    let vTokens = VOICE_BURST
    let vLast = Date.now()
    conn.on('message', (buf) => {
      const now = Date.now()
      vTokens = Math.min(VOICE_BURST, vTokens + ((now - vLast) / 1000) * VOICE_PER_SEC)
      vLast = now
      if (vTokens < 1 || buf.byteLength > VOICE_MAX_BYTES) return
      vTokens -= 1
      this.emit('voice', peer, buf)
    })
    conn.on('close', () => {
      if (this.peers.get(id) !== peer) return
      this.peers.delete(id)
      this.emit('leave', id)
      this.#emitPeers()
      if (id === this.relayId) this.#electRelay()
    })

    this.#send(peer, { t: 'hello', name: this.name, host: this.host, v: this.version, net: this.net })
    if (this.host && this.relayId) this.#send(peer, { t: 'relay', id: this.relayId })
    this.#emitPeers()
  }

  /**
   * Handles a message: `hello` updates the name, `chat` is cleaned and re-emitted,
   * anything else is emitted as `msg`.
   *
   * @param {object} peer Member who sent it.
   * @param {*} msg Parsed JSON message.
   */
  #onMessage (peer, msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return
    if (msg.t === 'hello') {
      peer.name = cleanText(msg.name, 32) || peer.id.slice(0, 6)
      peer.version = typeof msg.v === 'string' && /^\d+\.\d+\.\d+[\w.+-]{0,20}$/.test(msg.v) ? msg.v : null
      // msg.host is ignored: only the public key counts
      peer.net = cleanNet(msg.net)
      this.#emitPeers()
      this.#electRelay()
      return
    } else if (msg.t === 'net') {
      peer.net = cleanNet(msg)
      this.#electRelay()
      return
    } else if (msg.t === 'members') {
      // Only the host's list counts: it says who is in the room, to find the ones we miss
      if (peer.host && Array.isArray(msg.ids)) {
        this.members = new Set(msg.ids.filter((id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id)).slice(0, MAX_PEERS))
      }
      return
    } else if (msg.t === 'relay') {
      // Only the host elects the relay
      if (peer.host && (msg.id === null || (typeof msg.id === 'string' && /^[0-9a-f]{64}$/.test(msg.id)))) this.#setRelay(msg.id)
      return
    } else if (msg.t === 'chat') {
      const text = cleanText(msg.text, 500)
      if (text) this.emit('chat', { from: peer.name, text })
      return
    }
    this.emit('msg', peer, msg)
  }

  /**
   * @param {object} peer Member.
   * @param {object} msg Message, sent as one JSON line.
   */
  #send (peer, msg) {
    if (!peer.conn.destroyed) peer.conn.write(JSON.stringify(msg) + '\n')
  }

  /**
   * Sends a message to every member.
   *
   * @param {object} msg Message.
   */
  broadcast (msg) {
    for (const p of this.peers.values()) this.#send(p, msg)
  }

  /**
   * Sends a message to one member.
   *
   * @param {string} id Member id (hex public key).
   * @param {object} msg Message.
   */
  /**
   * Sends a voice datagram to some members. Unreliable and unordered: a lost packet is
   * never resent, which is what keeps the delay low.
   *
   * @param {Uint8Array} buf Voice packet (at most 1200 bytes).
   * @param {Iterable<string>} ids Members to send it to.
   */
  sendVoice (buf, ids) {
    if (buf.byteLength > VOICE_MAX_BYTES) return
    for (const id of ids) {
      const p = this.peers.get(id)
      if (p && !p.conn.destroyed) {
        try { p.conn.trySend(buf) } catch {}
      }
    }
  }

  sendTo (id, msg) {
    const p = this.peers.get(id)
    if (p) this.#send(p, msg)
  }

  /**
   * Sends a chat message to everyone and shows it locally.
   *
   * @param {string} text Message.
   */
  chat (text) {
    this.broadcast({ t: 'chat', text })
    this.emit('chat', { from: this.name, text })
  }

  /**
   * Host: picks the member who relays the connections that cannot be made directly: the host
   * itself if its NAT allows it, else a member with an easy network (no randomized NAT,
   * preferably not firewalled).
   */
  #electRelay () {
    if (!this.host || !this.swarm) return
    const easy = (n) => n && !n.randomized
    let id = null
    if (easy(this.net)) id = this.myId
    else {
      const peers = [...this.peers.values()].filter((p) => easy(p.net))
      peers.sort((a, b) => Number(a.net.firewalled) - Number(b.net.firewalled))
      id = peers[0]?.id ?? null
    }
    if (id === this.relayId) return
    this.broadcast({ t: 'relay', id })
    this.#setRelay(id)
  }

  /**
   * Starts or stops our relay server according to the elected member.
   *
   * @param {string|null} id Member who relays.
   */
  #setRelay (id) {
    if (id === this.relayId) return
    this.relayId = id
    if (id === this.myId && !this.relayNode) {
      this.relayNode = new RelayNode()
      this.relayNode.start(this.code)
        .then(() => this.#log('relay running for this room'))
        .catch((e) => {
          this.#log(`relay failed: ${e.message}`)
          this.relayNode?.stop()
          this.relayNode = null
        })
    } else if (id !== this.myId && this.relayNode) {
      this.relayNode.stop()
      this.relayNode = null
    }
    this.emit('relay', id)
    this.#emitPeers()
  }

  /** Recomputes the status and emits `status` if it changed. */
  #updateStatus () {
    const status = this.peers.size > 0 ? 'ready' : this.announced ? 'searching' : 'connecting'
    if (status === this.status) return
    this.status = status
    this.emit('status', status)
  }

  /** Emits the member list (self first). */
  #emitPeers () {
    this.#updateStatus()
    const list = [
      { id: this.myId, name: this.name + ' (me)', host: this.host, version: this.version, relay: this.relayId === this.myId },
      ...[...this.peers.values()].map(({ id, name, host, version }) => ({ id, name, host, version, relay: this.relayId === id }))
    ]
    this.emit('peers', list)
    if (this.host) this.broadcast({ t: 'members', ids: [...this.peers.keys()] })
  }

  /** Leaves the room and closes every connection. */
  async leave () {
    clearInterval(this.refreshTimer)
    this.refreshTimer = null
    this.members = new Set()
    await this.relayNode?.stop()
    this.relayNode = null
    await this.swarm?.destroy()
    this.peers.clear()
  }
}
