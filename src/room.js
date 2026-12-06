import Hyperswarm from 'hyperswarm'
import DHT from 'hyperdht'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'

const REFRESH_MS = 10_000 // relance de la recherche tant qu'on est seul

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

  static newCode () {
    const A = 'abcdefghjkmnpqrstuvwxyz23456789'
    return Array.from({ length: 16 }, () => A[crypto.randomInt(A.length)]).join('')
  }

  #log (msg) {
    console.log(`[+${((Date.now() - this.t0) / 1000).toFixed(1)}s] ${msg}`)
  }

  async join (code, name, host = false) {
    this.t0 = Date.now()
    this.name = name
    this.host = host

    const dht = getDHT()
    this.swarm = new Hyperswarm({ dht })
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
    const ip = conn.rawStream?.remoteHost ?? null
    this.#log(`connexion ouverte avec ${id.slice(0, 8)} | ip: ${ip}`)
    const peer = { id, name: id.slice(0, 6), host: false, ip, conn }
    this.peers.set(id, peer)

    const decoder = new StringDecoder('utf8')
    let buf = ''
    conn.on('data', (data) => {
      buf += decoder.write(data)
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        try { this.#onMessage(peer, JSON.parse(line)) } catch {}
      }
    })
    conn.on('error', (e) => this.#log(`erreur connexion: ${e.message}`))
    conn.on('close', () => {
      this.peers.delete(id)
      this.emit('leave', id)
      this.#emitPeers()
    })

    this.#send(peer, { t: 'hello', name: this.name, host: this.host })
    this.#emitPeers()
  }

  #onMessage (peer, msg) {
    if (msg.t === 'hello') {
      peer.name = String(msg.name).slice(0, 32)
      peer.host = !!msg.host
      this.#emitPeers()
    } else if (msg.t === 'chat') {
      this.emit('chat', { from: peer.name, text: String(msg.text) })
    }
    this.emit('msg', peer, msg)
  }

  #send (peer, msg) {
    peer.conn.write(JSON.stringify(msg) + '\n')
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