/**
 * @file Tests of release name parsing.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRelease, parseSize, parseCount } from '../src/main/media/release.js'

test('typical release name', () => {
  const r = parseRelease('Dune.Part.Two.2024.MULTi.TRUEFRENCH.1080p.BluRay.x265.10bit.HDR.DTS-HD.MA.7.1-GROUP')
  assert.equal(r.title, 'Dune Part Two')
  assert.equal(r.year, 2024)
  assert.equal(r.resolution, 1080)
  assert.equal(r.source, 'bluray')
  assert.equal(r.codec, 'hevc')
  assert.equal(r.hdr, 'HDR')
  assert.deepEqual(r.languages, ['multi', 'fr'])
  assert.equal(r.group, 'GROUP')
})

test('English 4K WEB-DL, Dolby Vision', () => {
  const r = parseRelease('Oppenheimer 2023 2160p WEB-DL DV HDR10 DDP5.1 Atmos H.265')
  assert.equal(r.resolution, 2160)
  assert.equal(r.source, 'webdl')
  assert.equal(r.codec, 'hevc')
  assert.equal(r.dolbyVision, true)
  assert.deepEqual(r.languages, ['orig'])
  assert.equal(r.audio, 'Atmos')
})

test('VOSTFR does not count as a French dub', () => {
  const r = parseRelease('Parasite.2019.VOSTFR.720p.WEBRip.x264')
  assert.deepEqual(r.languages, ['vostfr'])
  assert.equal(r.source, 'webrip')
})

test('CAM detected', () => {
  assert.equal(parseRelease('Some Movie 2025 HDCAM x264').source, 'cam')
  assert.equal(parseRelease('Some.Movie.2025.TS.XviD').source, 'cam')
})

test('numeric title and site prefix', () => {
  const r = parseRelease('[www.site.org] - 2012.2009.1080p.BluRay.x264')
  assert.equal(r.title, '2012')
  assert.equal(r.year, 2009)
})

test('sizes and counts', () => {
  assert.equal(parseSize('1.5 GB'), Math.round(1.5 * 1024 ** 3))
  assert.equal(parseSize('700 MiB'), 700 * 1024 ** 2)
  assert.equal(parseSize('2,3 Go'), Math.round(2.3 * 1024 ** 3))
  assert.equal(parseSize('abc'), 0)
  assert.equal(parseCount(' 1,234 '), 1234)
  assert.ok(Number.isNaN(parseCount('12 GB')))
})
