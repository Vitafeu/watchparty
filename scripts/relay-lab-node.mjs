/**
 * @file One member (or the DHT bootstrap) of the relay lab, see relay-lab.sh.
 *
 * Usage: node scripts/relay-lab-node.mjs boot <ip>
 *        node scripts/relay-lab-node.mjs host <name> <codeFile>
 *        node scripts/relay-lab-node.mjs guest <name> <codeFile>
 */

import fs from 'node:fs'
import DHT from 'hyperdht'
import { Room } from '../src/main/party/room.js'

const [role, arg, codeFile] = process.argv.slice(2)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

if (role === 'boot') {
  // A small private DHT: a bootstrap node and a few persistent nodes, so that NAT types can be measured
  const ip = arg
  const boot = DHT.bootstrapper(49737, ip)
  await boot.ready()
  const nodes = []
  for (let i = 0; i < 8; i++) {
    const n = new DHT({ bootstrap: [`${ip}:49737`], host: ip, port: 49738 + i, ephemeral: false, firewalled: false })
    await n.ready()
    nodes.push(n)
  }
  console.log(`[boot] private DHT ready on ${ip}:49737 (+${nodes.length} nodes)`)
  setInterval(() => {}, 1 << 30)
} else {
  const name = arg
  const room = new Room({ version: 'lab' })
  // Control run: this member never uses the relay (the connection between the guests should fail)
  if (process.env.LAB_NO_RELAY === '1') Object.defineProperty(room, 'relayId', { get: () => null, set () {} })
  let code
  if (role === 'host') {
    const h = Room.createHost()
    code = h.code
    await room.join(code, name, true, h.keyPair)
    fs.writeFileSync(codeFile, code)
  } else {
    while (!fs.existsSync(codeFile)) await wait(200)
    code = fs.readFileSync(codeFile, 'utf8').trim()
    await room.join(code, name, false)
  }
  const heard = new Set()
  room.on('chat', (m) => { if (m.from !== name) heard.add(m.from) })
  room.on('relay', (id) => console.log(`[${name}] relay elected: ${id === room.myId ? 'me' : id ? id.slice(0, 8) : 'none'}`))
  const t0 = Date.now()
  const timer = setInterval(() => room.chat(`hello from ${name}`), 2000)
  for (;;) {
    await wait(1000)
    const peers = [...room.peers.values()].map((p) => `${p.name}@${p.ip}`)
    if (heard.size >= 2 || Date.now() - t0 > 90_000) {
      const stats = room.relayNode?.relay?.stats
      console.log(`[${name}] ${heard.size >= 2 ? 'OK' : 'TIMEOUT'} after ${((Date.now() - t0) / 1000).toFixed(1)} s | peers: ${peers.join(', ')} | heard: ${[...heard].join(', ')} | NAT: ${JSON.stringify(room.net)}` +
        (stats ? ` | relay sessions: ${JSON.stringify(stats.sessions)} pairings: ${JSON.stringify(stats.pairings)}` : ''))
      clearInterval(timer)
      // Stay a little so that the others can finish
      await wait(8000)
      await room.leave().catch(() => {})
      process.exit(heard.size >= 2 ? 0 : 1)
    }
  }
}
