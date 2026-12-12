/**
 * @file Relay for the connections of a room that cannot be made directly.
 *
 * Two members behind strict NATs (some mobile, school or company networks) cannot reach
 * each other by UDP hole punching. A third member with an easier network can then act as a
 * blind relay: it forwards the packets of both, which stay encrypted end to end (it sees
 * neither the messages nor the voice, only that two members talk).
 *
 * The relay listens on a key pair derived from the room code, so every member knows where
 * to find it without asking anyone; the host elects which member runs it.
 */

import DHT from 'hyperdht'
import crypto from 'node:crypto'
import { Server as BlindRelayServer } from 'blind-relay'

const MAX_SESSIONS = 32 // members of a room (16) on both sides, with some margin

/**
 * DHT nodes to start from. `WATCHPARTY_DHT_BOOTSTRAP` ("host:port,host:port") replaces the public
 * HyperDHT network: only for tests on a private network (see scripts/relay-lab.sh).
 *
 * @returns {{ bootstrap: string[] }|{}} Options for `new DHT()`.
 */
export function dhtOptions () {
  const list = (process.env.WATCHPARTY_DHT_BOOTSTRAP ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return list.length ? { bootstrap: list } : {}
}

/**
 * Key pair of the room's relay, derived from the room code.
 *
 * @param {string} code Canonical room code.
 * @returns {{ publicKey: Buffer, secretKey: Buffer }} Key pair.
 */
export function relayKeyPair (code) {
  return DHT.keyPair(crypto.createHash('sha256').update('watchparty-relay:' + code).digest())
}

/**
 * A blind relay server, on its own DHT node (so that the member running it can still be
 * one of the two ends of a relayed connection).
 */
export class RelayNode {
  /**
   * @param {{ bootstrap?: Array }} [opts] DHT bootstrap nodes (tests only).
   */
  constructor ({ bootstrap } = {}) {
    this.bootstrap = bootstrap
    this.dht = null
    this.server = null
    this.relay = null
  }

  /**
   * Starts relaying for a room.
   *
   * @param {string} code Canonical room code.
   * @returns {Promise<void>}
   */
  async start (code) {
    this.dht = new DHT(this.bootstrap ? { bootstrap: this.bootstrap } : dhtOptions())
    const dht = this.dht
    this.relay = new BlindRelayServer({
      createStream: (opts) => dht.createRawStream({ ...opts, framed: true })
    })
    this.server = dht.createServer((socket) => {
      socket.on('error', () => {})
      if (this.relay.stats.sessions.active >= MAX_SESSIONS) return socket.destroy()
      const session = this.relay.accept(socket, { id: socket.remotePublicKey })
      session.on('error', () => {})
    })
    await this.server.listen(relayKeyPair(code))
  }

  /** Stops relaying and closes everything. */
  async stop () {
    try { await this.relay?.close() } catch {}
    try { await this.server?.close() } catch {}
    try { await this.dht?.destroy() } catch {}
    this.relay = this.server = this.dht = null
  }
}
