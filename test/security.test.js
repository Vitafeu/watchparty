/**
 * @file Tests of the security safeguards: room codes, magnet cleaning, local network,
 * torrent targets.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newCode, normalizeCode, isHostKey, formatCode, CODE_LEN } from '../src/main/party/code.js'
import { sanitizeMagnet } from '../src/main/sources/magnet.js'
import { isPrivateIp, isLocalName } from '../src/main/services/netguard.js'
import { targetProblem, topLevelName, pickMainFile, pickFiles, episodeOf, episodeStates, completionKey } from '../src/main/torrent/util.js'

/** @returns {Buffer} Random 32-byte public key. */
const key = () => crypto.randomBytes(32)

test('room code: the host is recognized by its key, not another member', () => {
  const host = key()
  const code = newCode(host)
  assert.equal(code.length, CODE_LEN)
  assert.ok(isHostKey(code, host))
  for (let i = 0; i < 50; i++) assert.ok(!isHostKey(code, key()))
})

test('room code: tolerant input, strict format', () => {
  const code = newCode(key())
  assert.equal(normalizeCode(formatCode(code).toUpperCase()), code)
  assert.equal(normalizeCode(' ' + formatCode(code) + ' '), code)
  // Invitation links pasted whole
  assert.equal(normalizeCode('https://vitafeu.github.io/watchparty/join/#' + formatCode(code)), code)
  assert.equal(normalizeCode(' https://vitafeu.github.io/watchparty/join/#' + code + ' '), code)
  assert.equal(normalizeCode('watchparty://join/' + formatCode(code)), code)
  assert.equal(normalizeCode('watchparty://join/' + code + '/'), code)
  assert.equal(normalizeCode('https://example.com/join/#nope'), null)
  assert.equal(normalizeCode('abc'), null)
  assert.equal(normalizeCode(code.slice(0, -1) + '0'), null) // 0 is not in the alphabet
  assert.equal(normalizeCode('a'.repeat(16)), null) // old format
})

test('magnet: only xt, dn and valid trackers are kept', () => {
  const m = sanitizeMagnet('magnet:?xt=urn:btih:08ADA5A7A6183AAE1E09D831DF6748D566095A10&dn=Sintel&tr=udp%3A%2F%2Ft.example%3A1337&xs=http%3A%2F%2F192.168.1.1%2Fx.torrent&ws=http%3A%2F%2F10.0.0.2%2F&as=http%3A%2F%2Flocalhost%2F&tr=file%3A%2F%2F%2Fetc%2Fpasswd')
  assert.ok(m.startsWith('magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10'))
  const p = new URLSearchParams(m.slice(8))
  assert.deepEqual(p.getAll('tr'), ['udp://t.example:1337'])
  assert.equal(p.get('dn'), 'Sintel')
  for (const k of ['xs', 'ws', 'as']) assert.equal(p.get(k), null)
  assert.equal(sanitizeMagnet('magnet:?dn=nothing'), null)
  assert.equal(sanitizeMagnet('http://example.com'), null)
})

test('local network recognized', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:192.168.1.1', '0.0.0.0']) {
    assert.ok(isPrivateIp(ip), ip)
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700::1111']) assert.ok(!isPrivateIp(ip), ip)
  for (const h of ['localhost', 'box.lan', 'nas.local', 'router', '[::1]']) assert.ok(isLocalName(h), h)
  assert.ok(!isLocalName('example.com'))
})

/**
 * Minimal stand-in for a WebTorrent torrent with metadata.
 *
 * @param {string[]} paths File paths; `.mkv` files are large, others small.
 * @returns {{ files: object[] }} Fake torrent.
 */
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

test('torrent: collisions, hidden names and missing video refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-test-'))
  fs.mkdirSync(path.join(dir, 'Existing'))
  try {
    assert.equal(targetProblem(fakeTorrent(['Film/film.mkv', 'Film/info.nfo']), dir), null)
    assert.equal(targetProblem(fakeTorrent(['Existing/film.mkv']), dir)?.key, 'err.pathExists')
    assert.equal(targetProblem(fakeTorrent(['Existing/film.mkv']), dir, 'Existing'), null) // resume
    assert.equal(targetProblem(fakeTorrent(['.watchparty/abc/meta.json']), dir)?.key, 'err.badTorrentName')
    assert.equal(targetProblem(fakeTorrent(['.bashrc']), dir)?.key, 'err.badTorrentName')
    assert.equal(targetProblem(fakeTorrent(['Pack/setup.exe']), dir)?.key, 'err.noVideo')
    assert.equal(topLevelName(fakeTorrent(['a:b?.mkv'])), 'ab.mkv')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('torrent: the movie is always a video', () => {
  const t = fakeTorrent(['Pack/big.exe', 'Pack/film.mkv'])
  t.files[0].length = 1e9
  assert.equal(pickMainFile(t).name, 'film.mkv')
  assert.equal(t.files[0].selected, false)
  assert.equal(pickMainFile(fakeTorrent(['Pack/setup.exe'])), null)
})

test('series: only the wanted episode, or every episode of the season, is downloaded', () => {
  const t = fakeTorrent(['Dark.S02/Dark.S02E01.mkv', 'Dark.S02/Dark.S02E02.mkv', 'Dark.S02/Sample/sample.mkv', 'Dark.S02/info.nfo'])
  const one = pickFiles(t, { season: 2, episode: 2 })
  assert.deepEqual(one.episodes.map((e) => [e.season, e.episode]), [[2, 2]])
  assert.deepEqual(t.files.map((f) => f.selected), [false, true, false, false])
  const all = pickFiles(fakeTorrent(['Dark.S02/Dark.S02E01.mkv', 'Dark.S02/Dark.S02E02.mkv', 'Dark.S02/Sample/sample.mkv']), { season: 2, episode: null })
  assert.deepEqual(all.episodes.map((e) => e.episode), [1, 2])
  assert.equal(episodeOf({ path: 'Show/Season 1/Episode 3.mkv', name: 'Episode 3.mkv' }).episode, 3)
})

test('series: the episodes already complete on disk stay in the library after a party on one episode', () => {
  const t = fakeTorrent(['Dark.S02/Dark.S02E01.mkv', 'Dark.S02/Dark.S02E02.mkv', 'Dark.S02/Dark.S02E03.mkv'])
  t.files[0].progress = 1
  t.files[1].progress = 0.4
  t.files[2].progress = 1
  const picked = pickFiles(t, { season: 2, episode: 2 })
  assert.deepEqual(picked.episodes.map((e) => [e.episode, e.complete]), [[1, true], [2, false], [3, true]])
  const key = completionKey(t)
  t.files[1].progress = 1
  assert.notEqual(completionKey(t), key)
  assert.ok(episodeStates(t).every((e) => e.complete))
  // Season pack: in episode order, whatever the order in the torrent
  const pack = fakeTorrent(['S/Show.S01E03.mkv', 'S/Show.S01E01.mkv', 'S/Show.S01E02.mkv'])
  for (const f of pack.files) f.progress = 0
  assert.deepEqual(pickFiles(pack, { season: 1, episode: null }).files.map((f) => f.name), ['Show.S01E01.mkv', 'Show.S01E02.mkv', 'Show.S01E03.mkv'])
})

test('a destroyed torrent can still be asked to log (WebTorrent timer after close)', async () => {
  const { default: Torrent } = await import('webtorrent/lib/torrent.js')
  const t = Object.create(Torrent.prototype)
  t.client = null
  t.destroyed = true
  assert.doesNotThrow(() => t._debug('wire timeout (%s)', '1.2.3.4:5'))
})

test('diagnostic report: IP addresses, keys, tokens and magnets are hidden', async () => {
  const { redact } = await import('../src/main/services/redact.js')
  const out = redact('peer 192.168.1.20 ip: 2a02:1210:5e0c:bb00:1c2d:3e4f:5a6b:7c8d | http://x/api?apikey=abc123&t=1 | github_pat_XYZ | magnet:?xt=urn:btih:abc')
  assert.ok(!/192\.168|2a02|abc123|github_pat_XYZ|urn:btih/.test(out), out)
})
