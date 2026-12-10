import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newCode, normalizeCode, isHostKey, formatCode, CODE_LEN } from '../src/main/party/code.js'
import { sanitizeMagnet } from '../src/main/sources/magnet.js'
import { isPrivateIp, isLocalName } from '../src/main/services/netguard.js'
import { targetProblem, topLevelName, pickMainFile } from '../src/main/torrent/util.js'

const key = () => crypto.randomBytes(32)

test('code de room : le host est reconnu à sa clé, pas un autre membre', () => {
  const host = key()
  const code = newCode(host)
  assert.equal(code.length, CODE_LEN)
  assert.ok(isHostKey(code, host))
  for (let i = 0; i < 50; i++) assert.ok(!isHostKey(code, key()))
})

test('code de room : saisie tolérante, format strict', () => {
  const code = newCode(key())
  assert.equal(normalizeCode(formatCode(code).toUpperCase()), code)
  assert.equal(normalizeCode(' ' + formatCode(code) + ' '), code)
  assert.equal(normalizeCode('abc'), null)
  assert.equal(normalizeCode(code.slice(0, -1) + '0'), null) // 0 n'est pas dans l'alphabet
  assert.equal(normalizeCode('a'.repeat(16)), null) // ancien format
})

test('magnet : on ne garde que xt, dn et des trackers valides', () => {
  const m = sanitizeMagnet('magnet:?xt=urn:btih:08ADA5A7A6183AAE1E09D831DF6748D566095A10&dn=Sintel&tr=udp%3A%2F%2Ft.example%3A1337&xs=http%3A%2F%2F192.168.1.1%2Fx.torrent&ws=http%3A%2F%2F10.0.0.2%2F&as=http%3A%2F%2Flocalhost%2F&tr=file%3A%2F%2F%2Fetc%2Fpasswd')
  assert.ok(m.startsWith('magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10'))
  const p = new URLSearchParams(m.slice(8))
  assert.deepEqual(p.getAll('tr'), ['udp://t.example:1337'])
  assert.equal(p.get('dn'), 'Sintel')
  for (const k of ['xs', 'ws', 'as']) assert.equal(p.get(k), null)
  assert.equal(sanitizeMagnet('magnet:?dn=rien'), null)
  assert.equal(sanitizeMagnet('http://exemple.com'), null)
})

test('réseau local reconnu', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:192.168.1.1', '0.0.0.0']) {
    assert.ok(isPrivateIp(ip), ip)
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700::1111']) assert.ok(!isPrivateIp(ip), ip)
  for (const h of ['localhost', 'box.lan', 'nas.local', 'routeur', '[::1]']) assert.ok(isLocalName(h), h)
  assert.ok(!isLocalName('example.com'))
})

function fakeTorrent (paths) {
  return {
    files: paths.map((p) => ({
      path: p,
      name: path.basename(p),
      length: p.endsWith('.mkv') ? 1000 : 10,
      selected: true,
      select () { this.selected = true },
      deselect () { this.selected = false }
    }))
  }
}

test('torrent : collisions, noms cachés et absence de vidéo refusés', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-test-'))
  fs.mkdirSync(path.join(dir, 'Existant'))
  try {
    assert.equal(targetProblem(fakeTorrent(['Film/film.mkv', 'Film/info.nfo']), dir), null)
    assert.equal(targetProblem(fakeTorrent(['Existant/film.mkv']), dir)?.key, 'err.pathExists')
    assert.equal(targetProblem(fakeTorrent(['Existant/film.mkv']), dir, 'Existant'), null) // reprise
    assert.equal(targetProblem(fakeTorrent(['.watchparty/abc/meta.json']), dir)?.key, 'err.badTorrentName')
    assert.equal(targetProblem(fakeTorrent(['.bashrc']), dir)?.key, 'err.badTorrentName')
    assert.equal(targetProblem(fakeTorrent(['Pack/setup.exe']), dir)?.key, 'err.noVideo')
    assert.equal(topLevelName(fakeTorrent(['a:b?.mkv'])), 'ab.mkv')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('torrent : le film est toujours une vidéo', () => {
  const t = fakeTorrent(['Pack/gros.exe', 'Pack/film.mkv'])
  t.files[0].length = 1e9
  assert.equal(pickMainFile(t).name, 'film.mkv')
  assert.equal(t.files[0].selected, false)
  assert.equal(pickMainFile(fakeTorrent(['Pack/setup.exe'])), null)
})
