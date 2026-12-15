/**
 * @file Ranking of releases: relevance to the movie, then the best choice for the
 * screen, the preferred language, the health of the torrent and the quality.
 *
 * Pure module, tested in `test/rank.test.js`.
 */

import { RESOLUTIONS, normalizeTitle, parseRelease } from './release.js'

const GB = 1024 ** 3

/**
 * Playback resolution for a screen: the smallest common resolution that fills it. A screen
 * between two of them (1440p, 1366×768...) gets the one above, since releases in between
 * (1440p) are rare.
 *
 * @param {{ width?: number, height?: number }} [screen] Size in physical pixels.
 * @returns {number} One of {@link RESOLUTIONS}.
 */
export function screenClass ({ width = 1920, height = 1080 } = {}) {
  const w = Math.max(width, height)
  const h = Math.min(width, height)
  // A few pixels of tolerance (taskbars, odd panel sizes)
  if (w > 1980 || h > 1300) return 2160
  if (w > 1320 || h > 760) return 1080
  if (w > 880 || h > 500) return 720
  return 480
}

/**
 * Target resolution: the one chosen in the settings, or the screen's in automatic mode.
 *
 * @param {{ width?: number, height?: number }} screen Size in physical pixels.
 * @param {'auto'|'2160'|'1080'|'720'} [resolution='auto'] User setting.
 * @returns {number} Vertical resolution to aim for.
 */
export function targetResolution (screen, resolution = 'auto') {
  const r = parseInt(resolution, 10)
  return RESOLUTIONS.includes(r) ? r : screenClass(screen)
}

// Leading articles, ignored on both sides ("The Matrix" = "Matrix")
const ARTICLE = /^(the|a|an|le|la|les|l|un|une|der|die|das|el|los|las|il|lo|gli)\s+/
// Tags releases add after a title: year, country of a remake ("The Office US")
const TAIL = /\s+((19|20)\d\d|us|usa|uk|au|ca|nz|fr|be|de|es|it)$/

/**
 * Comparison key of a title: normalized, without a leading article, initials joined
 * ("House M.D." = "House MD"), and without a trailing year or country.
 *
 * @param {string} s Title.
 * @returns {string} Key (empty if nothing is left).
 */
function titleKey (s) {
  let k = normalizeTitle(s)
    .replace(/^www \S+ [a-z]{2,4} /, '') // "www.site.com - " prefixes
    .replace(/\b([a-z0-9]) (?=[a-z0-9]\b)/g, '$1') // "m d" -> "md", "s h i e l d" -> "shield"
  k = k.replace(ARTICLE, '')
  for (let prev = ''; prev !== k;) { prev = k; k = k.replace(TAIL, '') }
  return k.trim()
}

/**
 * Does the title of the release name the movie or the series? The title of the release
 * (the words before the year, the episode or the first technical marker) must be one of
 * the known titles, not merely contain it: "House" must not take "House of the Dragon".
 * A release that gives two titles ("Dr House - House MD", "X AKA Y") matches on either.
 *
 * @param {{ name: string, parsed?: object }} release Release.
 * @param {{ title?: string, originalTitle?: string, aliases?: string[] }} media Movie or series.
 * @returns {boolean} True if the release names it.
 */
export function titleMatches (release, media) {
  const known = new Set(
    [media.title, media.originalTitle, ...(Array.isArray(media.aliases) ? media.aliases : [])]
      .filter((t) => typeof t === 'string')
      .map(titleKey)
      .filter(Boolean)
  )
  if (!known.size) return false
  const title = release.parsed?.title ?? parseRelease(release.name).title
  const parts = [title, ...String(title).split(/\s+(?:[-–|/]|aka)\s+/i)]
  return parts.some((p) => known.has(titleKey(p)))
}

/**
 * Does the release match the movie? Its title must be the movie's (see `titleMatches`),
 * and the year, when given, must be within one year.
 *
 * @param {{ name: string, parsed?: object }} release Release.
 * @param {{ title?: string, originalTitle?: string, aliases?: string[], year?: number|null }|null} movie Movie, or null for a free search.
 * @returns {boolean} True if it matches (always true without a movie).
 */
export function matchesMovie (release, movie) {
  if (!movie) return true
  if (!titleMatches(release, movie)) return false
  const y = release.parsed?.year
  if (y && movie.year && Math.abs(y - movie.year) > 1) return false
  return true
}

/**
 * Does the release match the wanted episode or season of a series? Its title must be the
 * series' (see `titleMatches`), then:
 * - for an episode: same season, the episode is in the release's range, and it is not a pack;
 * - for a season: a pack covering that season (or a pack of the whole series).
 *
 * @param {{ name: string, parsed?: object }} release Release.
 * @param {{ title?: string, originalTitle?: string, aliases?: string[] }} show Series.
 * @param {{ season: number, episode?: number|null }} want Wanted season, and episode if any.
 * @returns {boolean} True if it matches.
 */
export function matchesShow (release, show, want) {
  if (!titleMatches(release, show)) return false
  const p = release.parsed ?? parseRelease(release.name)
  if (want.episode) {
    if (p.pack || p.season !== want.season || !p.episode) return false
    return want.episode >= p.episode && want.episode <= (p.episodeEnd ?? p.episode)
  }
  if (!p.pack) return false
  if (p.season === null) return true // whole series
  return want.season >= p.season && want.season <= (p.seasonEnd ?? p.season)
}

const SOURCE_SCORE = { remux: 12, bluray: 14, webdl: 12, webrip: 8, hdtv: 2, dvd: 0 }

/**
 * @param {string[]} languages Languages of the release.
 * @param {string} pref Preferred audio language (`fr`, `en`, `orig`, `any`).
 * @returns {number} Bonus or penalty.
 */
function langScore (languages, pref) {
  const has = (c) => languages.includes(c)
  switch (pref) {
    case 'fr':
      if (has('fr') || has('multi')) return 35
      if (has('vostfr')) return 10
      return -15
    case 'en':
      if (has('en') || has('multi')) return 25
      if (has('orig')) return 15
      if (has('vostfr')) return 10
      return -20
    case 'orig':
      if (has('orig') || has('vostfr') || has('multi') || has('en')) return 20
      return -10
    default:
      return 0
  }
}

/**
 * Scores a release.
 *
 * @param {{ parsed: object, size?: number, seeders?: number|null }} release Release with its parsed name.
 * @param {{ target: number, prefs?: object }} ctx Target resolution and user preferences.
 * @returns {{ score: number, reasons: Array<{ key: string, vars?: object }> }} Score, and the arguments
 *   shown for the best option (translation keys).
 */
export function scoreRelease (release, { target, prefs = {} }) {
  const p = release.parsed
  const reasons = []
  let score = 0

  if (p.source === 'cam') return { score: -1000, reasons: [{ key: 'reason.cam' }] }

  // Health of the torrent
  const seeders = Number.isFinite(release.seeders) ? release.seeders : null
  if (seeders === 0) score -= 500
  else if (seeders !== null) {
    score += Math.min(40, Math.log2(seeders + 1) * 6)
    if (seeders >= 50) reasons.push({ key: 'reason.seeded' })
  }

  // Resolution vs screen
  if (p.resolution) {
    const steps = RESOLUTIONS.indexOf(p.resolution) - RESOLUTIONS.indexOf(target)
    if (steps === 0) {
      score += 30
      reasons.push({ key: 'reason.screenFit', vars: { res: p.resolution } })
    } else if (steps > 0) {
      score += 30 - 12 * steps // heavier with no visible gain
    } else {
      score += 30 - 20 * -steps
    }
  }

  // Language
  const ls = langScore(p.languages, prefs.audioLang)
  score += ls
  if (ls >= 20) reasons.push({ key: 'reason.language' })

  // Quality of the source and codec
  score += SOURCE_SCORE[p.source] ?? 0
  if (p.source === 'remux' && target < 2160) score -= 8
  if (p.codec === 'hevc') score += 4
  if (p.codec === 'av1') score += 2
  if (p.codec === 'xvid') score -= 6
  if (p.dolbyVision && p.hdr === 'DV') score -= 6 // Dolby Vision only: random colors without a suitable screen

  // Size
  const size = release.size || 0
  const maxGB = Number(prefs.maxSizeGB) || 0
  // (the size limit is per movie or episode: it does not apply to season packs)
  if (maxGB > 0 && size > maxGB * GB && !p.pack) score -= 40
  if (size > 0 && size < 300 * 1024 ** 2 && (p.resolution ?? 0) >= 1080 && !p.pack) score -= 15 // too small to be genuine

  return { score: Math.round(score * 10) / 10, reasons }
}

/**
 * Sorts a list of releases for a movie.
 *
 * @param {object[]} releases Releases with their parsed names.
 * @param {{ movie?: object|null, show?: object, want?: { season: number, episode?: number|null }, screen?: object, prefs?: object }} [ctx]
 *   Movie, or series with the wanted season/episode; screen size and preferences.
 * @returns {{ best: object|null, results: object[], hidden: object[], target: number }} `results` are the
 *   relevant releases sorted best first, `hidden` the irrelevant ones, `best` the recommended one.
 */
export function rankReleases (releases, { movie, show, want, screen, prefs = {} } = {}) {
  const target = targetResolution(screen, prefs.maxResolution)
  const relevant = []
  const hidden = []
  const matches = show ? (r) => matchesShow(r, show, want ?? {}) : (r) => matchesMovie(r, movie)
  for (const r of releases) {
    const { score, reasons } = scoreRelease(r, { target, prefs })
    const item = { ...r, score, reasons }
    ;(matches(r) ? relevant : hidden).push(item)
  }
  const byScore = (a, b) => b.score - a.score || (b.seeders ?? 0) - (a.seeders ?? 0)
  relevant.sort(byScore)
  hidden.sort(byScore)
  const best = relevant.find((r) => r.score > 0) ?? null
  return { best, results: relevant, hidden, target }
}
