/**
 * @file Searches the sources for the releases of a movie, then ranks them.
 */

import { screen } from 'electron'
import { rankReleases } from './media/rank.js'

/**
 * Physical resolution of the screen the window is on.
 *
 * @param {Electron.BrowserWindow|null} win Main window; the primary display is used without one.
 * @returns {{ width: number, height: number }} Size in physical pixels (scale factor applied).
 */
export function currentScreen (win) {
  const d = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()
  return {
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor)
  }
}

/**
 * Merges several result lists, keeping the best-seeded copy of each release.
 *
 * @param {Array<Array<object>>} lists Results of each search.
 * @returns {Array<object>} Unique releases (by info hash, or by name when there is none).
 */
function dedupe (lists) {
  const seen = new Map()
  for (const r of lists.flat()) {
    const key = r.infoHash || r.name.toLowerCase()
    const prev = seen.get(key)
    if (!prev || (r.seeders ?? -1) > (prev.seeders ?? -1)) seen.set(key, r)
  }
  return [...seen.values()]
}

/**
 * Finds every release of a movie, searching by original title and by translated title
 * (sites in other languages often name movies in their own language).
 *
 * @param {{ sources: import('./sources/manager.js').SourceManager, settings: import('./services/settings.js').Settings, win: Electron.BrowserWindow|null }} ctx Services.
 * @param {{ title: string, originalTitle: string, year: number|null, imdbId: string|null }} movie Movie to look for.
 * @returns {Promise<object>} Ranked releases, plus `errors` (one per failing source) and `noSources`.
 */
export async function releasesForMovie ({ sources, settings, win }, movie) {
  const queries = new Set()
  const year = movie.year ? ` ${movie.year}` : ''
  if (movie.originalTitle) queries.add(movie.originalTitle + year)
  if (movie.title) queries.add(movie.title + year)

  const runs = await Promise.all([...queries].map((q, i) => sources.search({ query: q, imdbId: i === 0 ? movie.imdbId : null })))
  const errors = [...new Map(runs.flatMap((r) => r.errors).map((e) => [e.source, e])).values()]
  const noSources = runs.some((r) => r.noSources)

  const ranked = rankReleases(dedupe(runs.map((r) => r.results)), {
    movie,
    screen: currentScreen(win),
    prefs: settings.get().prefs
  })
  return { ...ranked, errors, noSources }
}

/**
 * Free-text search, without a movie page.
 *
 * @param {{ sources: object, settings: object, win: Electron.BrowserWindow|null }} ctx Services.
 * @param {string} query Text typed by the user.
 * @returns {Promise<object>} Ranked releases, plus `errors` and `noSources`.
 */
export async function releasesForQuery ({ sources, settings, win }, query) {
  const run = await sources.search({ query })
  const ranked = rankReleases(run.results, { movie: null, screen: currentScreen(win), prefs: settings.get().prefs })
  return { ...ranked, errors: run.errors, noSources: run.noSources }
}

/**
 * Finds the releases of one episode of a series, or of a whole season (packs), searching
 * by original title and by translated title.
 *
 * @param {{ sources: object, settings: object, win: Electron.BrowserWindow|null }} ctx Services.
 * @param {{ title: string, originalTitle: string }} show Series.
 * @param {{ season: number, episode: number|null }} want Season, and episode (null for a season pack).
 * @returns {Promise<object>} Ranked releases, plus `errors` and `noSources`.
 */
export async function releasesForEpisode ({ sources, settings, win }, show, want) {
  const queries = new Set([show.originalTitle, show.title].filter(Boolean))
  const runs = await Promise.all([...queries].map((q) => sources.search({ query: q, kind: 'tv', season: want.season, episode: want.episode })))
  const errors = [...new Map(runs.flatMap((r) => r.errors).map((e) => [e.source, e])).values()]
  const noSources = runs.some((r) => r.noSources)
  const ranked = rankReleases(dedupe(runs.map((r) => r.results)), {
    show,
    want,
    screen: currentScreen(win),
    prefs: settings.get().prefs
  })
  return { ...ranked, errors, noSources }
}
