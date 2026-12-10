// Recherche des releases d'un film sur les sources, puis classement.

import { screen } from 'electron'
import { rankReleases } from './media/rank.js'

/** Résolution physique de l'écran où se trouve la fenêtre */
export function currentScreen (win) {
  const d = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()
  return {
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor)
  }
}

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
 * Toutes les releases d'un film : on cherche par titre original et par titre traduit
 * (les sites francophones nomment souvent les films en français).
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

/** Recherche libre (sans fiche film) */
export async function releasesForQuery ({ sources, settings, win }, query) {
  const run = await sources.search({ query })
  const ranked = rankReleases(run.results, { movie: null, screen: currentScreen(win), prefs: settings.get().prefs })
  return { ...ranked, errors: run.errors, noSources: run.noSources }
}
