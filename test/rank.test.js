import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRelease } from '../src/main/media/release.js'
import { rankReleases, screenClass, targetResolution, matchesMovie } from '../src/main/media/rank.js'

const GB = 1024 ** 3
const rel = (name, seeders, sizeGB) => ({ name, seeders, leechers: 5, size: sizeGB * GB, parsed: parseRelease(name) })
const movie = { title: 'Dune : Deuxième partie', originalTitle: 'Dune: Part Two', year: 2024 }

test('classe d\'écran', () => {
  assert.equal(screenClass({ width: 1920, height: 1080 }), 1080)
  assert.equal(screenClass({ width: 2560, height: 1440 }), 1080)
  assert.equal(screenClass({ width: 3840, height: 2160 }), 2160)
  assert.equal(screenClass({ width: 1366, height: 768 }), 720)
  assert.equal(targetResolution({ width: 3840, height: 2160 }, '1080'), 1080)
})

test('pertinence : titre original et année', () => {
  assert.ok(matchesMovie(rel('Dune.Part.Two.2024.1080p.WEB-DL', 1, 1), movie))
  assert.ok(!matchesMovie(rel('Dune.1984.1080p.BluRay', 1, 1), movie))
  assert.ok(!matchesMovie(rel('Dune.Part.Two.2014.1080p', 1, 1), movie))
})

test('écran 1080p + français : choisit le 1080p FR bien partagé', () => {
  const list = [
    rel('Dune.Part.Two.2024.MULTi.2160p.UHD.BluRay.REMUX.HEVC', 200, 70),
    rel('Dune.Part.Two.2024.MULTi.1080p.BluRay.x265', 150, 6),
    rel('Dune.Part.Two.2024.1080p.WEB-DL.x264', 900, 5),
    rel('Dune.Part.Two.2024.HDCAM', 3000, 1.5),
    rel('Dune.Part.Two.2024.FRENCH.720p.WEBRip', 0, 1.2)
  ]
  const { best, results } = rankReleases(list, { movie, screen: { width: 1920, height: 1080 }, prefs: { audioLang: 'fr' } })
  assert.equal(best.name, 'Dune.Part.Two.2024.MULTi.1080p.BluRay.x265')
  assert.equal(results.at(-1).parsed.source, 'cam')
})

test('écran 4K + anglais : préfère la 4K', () => {
  const list = [
    rel('Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.HDR10.H.265', 300, 18),
    rel('Dune.Part.Two.2024.1080p.WEB-DL.x264', 900, 5)
  ]
  const { best } = rankReleases(list, { movie, screen: { width: 3840, height: 2160 }, prefs: { audioLang: 'en' } })
  assert.match(best.name, /2160p/)
})

test('torrent mort jamais choisi', () => {
  const { best } = rankReleases([rel('Dune.Part.Two.2024.MULTi.1080p.BluRay.x265', 0, 6)], { movie, prefs: { audioLang: 'fr' } })
  assert.equal(best, null)
})
