/**
 * @file Tests of the release ranking (screen, relevance, language, health).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRelease } from '../src/main/media/release.js'
import { rankReleases, screenClass, targetResolution, matchesMovie, matchesShow } from '../src/main/media/rank.js'

const GB = 1024 ** 3
/**
 * @param {string} name Release name.
 * @param {number} seeders Seeders.
 * @param {number} sizeGB Size in GiB.
 * @returns {object} Release with its parsed name.
 */
const rel = (name, seeders, sizeGB) => ({ name, seeders, leechers: 5, size: sizeGB * GB, parsed: parseRelease(name) })
const movie = { title: 'Dune : Deuxième partie', originalTitle: 'Dune: Part Two', year: 2024 }

test('screen class: a screen between two resolutions gets the one above', () => {
  assert.equal(screenClass({ width: 1920, height: 1080 }), 1080)
  assert.equal(screenClass({ width: 1920, height: 1200 }), 1080)
  assert.equal(screenClass({ width: 2560, height: 1440 }), 2160)
  assert.equal(screenClass({ width: 3440, height: 1440 }), 2160)
  assert.equal(screenClass({ width: 3840, height: 2160 }), 2160)
  assert.equal(screenClass({ width: 1366, height: 768 }), 1080)
  assert.equal(screenClass({ width: 1280, height: 720 }), 720)
})

test('target resolution: the setting wins over the screen, both ways', () => {
  assert.equal(targetResolution({ width: 3840, height: 2160 }, '1080'), 1080)
  assert.equal(targetResolution({ width: 1920, height: 1080 }, '2160'), 2160)
  assert.equal(targetResolution({ width: 1920, height: 1080 }, 'auto'), 1080)
  assert.equal(targetResolution({ width: 2560, height: 1440 }, 'auto'), 2160)
})

test('4K chosen on a 1080p screen: the 4K release comes first', () => {
  const list = [
    rel('Dune.Part.Two.2024.2160p.WEB-DL.HEVC', 120, 15),
    rel('Dune.Part.Two.2024.1080p.WEB-DL.x264', 150, 5)
  ]
  const r = rankReleases(list, { movie, screen: { width: 1920, height: 1080 }, prefs: { maxResolution: '2160' } })
  assert.equal(r.target, 2160)
  assert.match(r.best.name, /2160p/)
})

test('relevance: original title and year', () => {
  assert.ok(matchesMovie(rel('Dune.Part.Two.2024.1080p.WEB-DL', 1, 1), movie))
  assert.ok(!matchesMovie(rel('Dune.1984.1080p.BluRay', 1, 1), movie))
  assert.ok(!matchesMovie(rel('Dune.Part.Two.2014.1080p', 1, 1), movie))
})

test('1080p screen + French: picks the well-seeded French 1080p', () => {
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

test('4K screen + English: prefers 4K', () => {
  const list = [
    rel('Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.HDR10.H.265', 300, 18),
    rel('Dune.Part.Two.2024.1080p.WEB-DL.x264', 900, 5)
  ]
  const { best } = rankReleases(list, { movie, screen: { width: 3840, height: 2160 }, prefs: { audioLang: 'en' } })
  assert.match(best.name, /2160p/)
})

test('dead torrent never picked', () => {
  const { best } = rankReleases([rel('Dune.Part.Two.2024.MULTi.1080p.BluRay.x265', 0, 6)], { movie, prefs: { audioLang: 'fr' } })
  assert.equal(best, null)
})

test('series: an episode only matches that episode, a season only its packs', () => {
  const show = { title: 'Dark', originalTitle: 'Dark' }
  const ep = { season: 2, episode: 3 }
  assert.ok(matchesShow(rel('Dark.S02E03.1080p.WEB', 10, 1), show, ep))
  assert.ok(matchesShow(rel('Dark.S02E02E03.1080p.WEB', 10, 1), show, ep))
  assert.ok(!matchesShow(rel('Dark.S02E04.1080p.WEB', 10, 1), show, ep))
  assert.ok(!matchesShow(rel('Dark.S02.1080p.WEB', 10, 8), show, ep))
  assert.ok(!matchesShow(rel('Darkness.S02E03.1080p', 10, 1), show, ep))
  const season = { season: 2, episode: null }
  assert.ok(matchesShow(rel('Dark.S02.1080p.WEB', 10, 8), show, season))
  assert.ok(matchesShow(rel('Dark.S01-S03.1080p', 10, 20), show, season))
  assert.ok(!matchesShow(rel('Dark.S02E03.1080p.WEB', 10, 1), show, season))
  // the size limit is per episode, not per season pack
  const ranked = rankReleases([rel('Dark.S02.1080p.WEB', 50, 12)], { show, want: season, screen: { width: 1920, height: 1080 }, prefs: { maxSizeGB: 4 } })
  assert.ok(ranked.best)
})

test('titles: the release title must be the title, not merely contain it', () => {
  // TMDB: "Dr House" in French, "House" in original, "House M.D." as an alternative title
  const house = { title: 'Dr House', originalTitle: 'House', aliases: ['House M.D.', 'Doctor House'] }
  const ep = { season: 1, episode: 1 }
  assert.ok(matchesShow(rel('House.S01E01.1080p.WEB-DL', 10, 1), house, ep))
  assert.ok(matchesShow(rel('Dr.House.S01E01.FRENCH.720p.HDTV', 10, 1), house, ep))
  assert.ok(matchesShow(rel('House.M.D.S01E01.720p.BluRay', 10, 1), house, ep))
  assert.ok(matchesShow(rel('House MD S01E01 1080p', 10, 1), house, ep))
  assert.ok(matchesShow(rel('Dr House - House MD S01E01 MULTi 1080p', 10, 1), house, ep))
  assert.ok(matchesShow(rel('House.2004.S01E01.1080p', 10, 1), house, ep))
  assert.ok(!matchesShow(rel('House.of.the.Dragon.S01E01.1080p.WEB', 10, 1), house, ep))
  assert.ok(!matchesShow(rel('House.of.Cards.S01E01.1080p', 10, 1), house, ep))
  assert.ok(!matchesShow(rel('The.Haunting.of.Hill.House.S01E01.1080p', 10, 1), house, ep))
  assert.ok(!matchesShow(rel('Tiny.House.Nation.S01E01.720p', 10, 1), house, ep))

  // Articles, country tags, initials, site prefixes
  const office = { title: 'The Office', originalTitle: 'The Office' }
  assert.ok(matchesShow(rel('The.Office.US.S02E01.1080p', 10, 1), office, { season: 2, episode: 1 }))
  assert.ok(matchesShow(rel('Office.S02E01.720p', 10, 1), office, { season: 2, episode: 1 }))
  const shield = { title: "Marvel's Agents of S.H.I.E.L.D.", originalTitle: "Marvel's Agents of S.H.I.E.L.D.", aliases: ['Agents of S.H.I.E.L.D.'] }
  assert.ok(matchesShow(rel('Agents.of.S.H.I.E.L.D.S01E01.1080p', 10, 1), shield, ep))
  assert.ok(matchesShow(rel('www.Torrent9.com - House S01E01 FRENCH', 10, 1), house, ep))

  // Movies: same rule, the year still counts
  const matrix = { title: 'Matrix', originalTitle: 'The Matrix', year: 1999 }
  assert.ok(matchesMovie(rel('The.Matrix.1999.1080p.BluRay', 1, 1), matrix))
  assert.ok(matchesMovie(rel('Matrix.1999.MULTi.1080p', 1, 1), matrix))
  assert.ok(!matchesMovie(rel('The.Matrix.Reloaded.2003.1080p', 1, 1), matrix))
  assert.ok(!matchesMovie(rel('The.Matrix.Resurrections.2021.1080p', 1, 1), matrix))
  const br = { title: 'Blade Runner 2049', originalTitle: 'Blade Runner 2049', year: 2017 }
  assert.ok(matchesMovie(rel('Blade.Runner.2049.2017.2160p.UHD', 1, 1), br))
  assert.ok(!matchesMovie(rel('Blade.Runner.1982.Final.Cut.1080p', 1, 1), br))
})
