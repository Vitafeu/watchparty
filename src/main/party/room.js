import Hyperswarm from 'hyperswarm'
import DHT from 'hyperdht'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'
import { newCode, isHostKey } from './code.js'

const REFRESH_MS = 10_000 // relance de la recherche tant qu'on est seul

// Garde-fous contre un membre malveillant ou défaillant
const MAX_PEERS = 16 // au-delà, les nouvelles connexions sont refusées
const MAX_LINE = 8 * 1024 * 1024 // un message = une ligne JSON (le .torrent en base64 fait < 7 Mo)
const RATE_BURST = 60 // messages d'affilée tolérés
const RATE_PER_SEC = 25 // puis débit moyen
const MAX_DROPPED = 500 // messages refusés avant de couper la connexion

// caractères de contrôle et d'inversion de sens d'écriture (faux noms, faux messages)
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g
export const cleanText = (v, max) => String(v ?? '').replace(CONTROL_RE, ' ').trim().slice(0, max)

// DHT partagée entre les rooms : on la crée une fois et on la réutilise
let sharedDHT = null

function getDHT () {
  if (!sharedDHT || sharedDHT.destroyed) sharedDHT = new DHT()
  return sharedDHT
}

// À appeler au démarrage de l'app : le bootstrap se fait pendant que l'utilisateur tape son code
export function warmUp () {
  const dht = getDHT()
  const t0 = Date.now()
  dht.fullyBootstrapped().then(() => {
    console.log(`[dht] préchauffée en ${Date.now() - t0} ms | firewalled: ${dht.firewalled}`)
  })
}

export class Room extends EventEmitter {
  constructor () {
    super()
    this.peers = new Map() // id -> { id, name, host, ip, conn }
    this.announced = false
    this.status = null
    this.t0 = Date.now()
    this.refreshTimer = null
    this.discovery = null
  }

  /** Paire de clés du host et code de la room, qui contient l'empreinte de sa clé publique */
  static createHost () {
    const keyPair = DHT.keyPair()
    return { keyPair, code: newCode(keyPair.publicKey) }
  }

  #log (msg) {
    console.log(`[+${((Date.now() - this.t0) / 1000).toFixed(1)}s] ${msg}`)
  }

  async join (code, name, host = false, keyPair = undefined) {
    this.t0 = Date.now()
    this.code = code
    this.name = name
    this.host = host

    const dht = getDHT()
    this.swarm = new Hyperswarm({ dht, ...(keyPair ? { keyPair } : {}) })
    this.myId = this.swarm.keyPair.publicKey.toString('hex')
    this.#log('join demandé')

    dht.fullyBootstrapped().then(() => {
      this.#log(`DHT prête | firewalled: ${dht.firewalled} | host: ${dht.host} | port: ${dht.port}`)
    })

    let wasConnecting = 0
    this.swarm.on('update', () => {
      const n = this.swarm.connecting
      if (n !== wasConnecting) {
        this.#log(`tentatives de connexion en cours: ${n} | connexions: ${this.swarm.connections.size}`)
        wasConnecting = n
      }
    })

    const topic = crypto.createHash('sha256').update('watchparty:' + code).digest()
    this.swarm.on('connection', (conn, info) => this.#onConnection(conn, info))

    this.discovery = this.swarm.join(topic, { server: true, client: true })
    this.#emitPeers()
    this.discovery.flushed().then(() => {
      this.#log('room annoncée sur la DHT')
      this.announced = true
      this.#updateStatus()
    })

    // tant qu'on est seul, on force une nouvelle annonce + recherche
    this.refreshTimer = setInterval(() => {
      if (this.peers.size > 0) return
      this.#log('relance de la recherche')
      try {
        Promise.resolve(this.discovery.refresh({ client: true, server: true })).catch(() => {})
      } catch {}
    }, REFRESH_MS)
  }

  #onConnection (conn, info) {
    const id = info.publicKey.toString('hex')
    if (this.peers.size >= MAX_PEERS || this.peers.has(id)) {
      this.#log(`connexion refusée (${this.peers.has(id) ? 'déjà connecté' : 'room pleine'})`)
      conn.on('error', () => {})
      conn.destroy()
      return
    }
    const ip = conn.rawStream?.remoteHost ?? null
    // Le host est reconnu à sa clé publique (authentifiée par Hyperswarm), jamais à ce qu'il annonce
    const host = !this.host && isHostKey(this.code, info.publicKey)
    this.#log(`connexion ouverte avec ${id.slice(0, 8)} | ip: ${ip}${host ? ' | host' : ''}`)
    const peer = { id, name: id.slice(0, 6), host, ip, conn }
    this.peers.set(id, peer)

    // limite de débit par membre (seau à jetons)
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
          this.#log(`${id.slice(0, 8)} envoie trop de messages : connexion coupée`)
          return conn.destroy()
        }
        i = buf.indexOf('\n')
      }
      if (buf.length > MAX_LINE) {
        this.#log(`${id.slice(0, 8)} : message trop long, connexion coupée`)
        buf = ''
        conn.destroy()
      }
    })
    conn.on('error', (e) => this.#log(`erreur connexion: ${e.message}`))
    conn.on('close', () => {
      if (this.peers.get(id) !== peer) return
      this.peers.delete(id)
      this.emit('leave', id)
      this.#emitPeers()
    })

    this.#send(peer, { t: 'hello', name: this.name, host: this.host })
    this.#emitPeers()
  }

  #onMessage (peer, msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return
    if (msg.t === 'hello') {
      peer.name = cleanText(msg.name, 32) || peer.id.slice(0, 6)
      // msg.host est ignoré : seule la clé publique compte
      this.#emitPeers()
    } else if (msg.t === 'chat') {
      const text = cleanText(msg.text, 500)
      if (text) this.emit('chat', { from: peer.name, text })
      return
    }
    this.emit('msg', peer, msg)
  }

  #send (peer, msg) {
    if (!peer.conn.destroyed) peer.conn.write(JSON.stringify(msg) + '\n')
  }

  broadcast (msg) {
    for (const p of this.peers.values()) this.#send(p, msg)
  }

  sendTo (id, msg) {
    const p = this.peers.get(id)
    if (p) this.#send(p, msg)
  }

  chat (text) {
    this.broadcast({ t: 'chat', text })
    this.emit('chat', { from: this.name, text })
  }

  #updateStatus () {
    const status = this.peers.size > 0 ? 'ready' : this.announced ? 'searching' : 'connecting'
    if (status === this.status) return
    this.status = status
    this.emit('status', status)
  }

  #emitPeers () {
    this.#updateStatus()
    const list = [
      { id: this.myId, name: this.name + ' (moi)', host: this.host },
      ...[...this.peers.values()].map(({ id, name, host }) => ({ id, name, host }))
    ]
    this.emit('peers', list)
  }

  async leave () {
    clearInterval(this.refreshTimer)
    this.refreshTimer = null
    await this.swarm?.destroy()
    this.peers.clear()
  }
}
