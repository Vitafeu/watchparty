// Classement des releases : pertinence par rapport au film, puis meilleur choix
// selon l'écran, la langue préférée, la santé du torrent et la qualité.
// Module pur, testé dans test/rank.test.js

import { RESOLUTIONS, normalizeTitle } from './release.js'

const GB = 1024 ** 3

/** Résolution de lecture utile pour un écran (en pixels physiques) */
export function screenClass ({ width = 1920, height = 1080 } = {}) {
  const w = Math.max(width, height)
  const h = Math.min(width, height)
  if (w >= 3200 || h >= 1800) return 2160
  if (w >= 1800 || h >= 1000) return 1080
  if (w >= 1200 || h >= 700) return 720
  return 480
}

/** Résolution visée : celle de l'écran, plafonnée par le réglage "max" */
export function targetResolution (screen, maxResolution = 'auto') {
  const s = screenClass(screen)
  const max = parseInt(maxResolution, 10)
  return Number.isFinite(max) ? Math.min(s, max) : s
}

/**
 * La release correspond-elle au film ? Le titre (ou titre original) doit apparaître
 * en entier, et l'année, si elle est indiquée, doit être à ±1 an.
 */
export function matchesMovie (release, movie) {
  if (!movie) return true
  const name = ' ' + normalizeTitle(release.name) + ' '
  const titles = [movie.title, movie.originalTitle]
    .filter(Boolean)
    .map(normalizeTitle)
    .filter((t) => t.length > 0)
  const titleOk = titles.some((t) => name.includes(' ' + t + ' '))
  if (!titleOk) return false
  const y = release.parsed?.year
  if (y && movie.year && Math.abs(y - movie.year) > 1) return false
  return true
}

const SOURCE_SCORE = { remux: 12, bluray: 14, webdl: 12, webrip: 8, hdtv: 2, dvd: 0 }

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
 * Note une release. Renvoie { score, reasons } ; reasons = arguments affichés
 * pour la meilleure option.
 */
export function scoreRelease (release, { target, prefs = {} }) {
  const p = release.parsed
  const reasons = []
  let score = 0

  if (p.source === 'cam') return { score: -1000, reasons: ['Copie filmée en salle'] }

  // santé du torrent
  const seeders = Number.isFinite(release.seeders) ? release.seeders : null
  if (seeders === 0) score -= 500
  else if (seeders !== null) {
    score += Math.min(40, Math.log2(seeders + 1) * 6)
    if (seeders >= 50) reasons.push('Très partagé')
  }

  // résolution vs écran
  if (p.resolution) {
    const steps = RESOLUTIONS.indexOf(p.resolution) - RESOLUTIONS.indexOf(target)
    if (steps === 0) {
      score += 30
      reasons.push(`${p.resolution === 2160 ? '4K' : p.resolution + 'p'}, adapté à ton écran`)
    } else if (steps > 0) {
      score += 30 - 12 * steps // plus lourd sans gain visible
    } else {
      score += 30 - 20 * -steps
    }
  }

  // langue
  const ls = langScore(p.languages, prefs.audioLang)
  score += ls
  if (ls >= 20) reasons.push('Dans ta langue')

  // qualité de la source et du codec
  score += SOURCE_SCORE[p.source] ?? 0
  if (p.source === 'remux' && target < 2160) score -= 8
  if (p.codec === 'hevc') score += 4
  if (p.codec === 'av1') score += 2
  if (p.codec === 'xvid') score -= 6
  if (p.dolbyVision && p.hdr === 'DV') score -= 6 // Dolby Vision seul : couleurs aléatoires sans écran adapté

  // taille
  const size = release.size || 0
  const maxGB = Number(prefs.maxSizeGB) || 0
  if (maxGB > 0 && size > maxGB * GB) score -= 40
  if (size > 0 && size < 300 * 1024 ** 2 && (p.resolution ?? 0) >= 1080) score -= 15 // trop petit pour être honnête

  return { score: Math.round(score * 10) / 10, reasons }
}

/**
 * Trie une liste de releases pour un film.
 * @returns {{ best, results, hidden }} results = pertinentes triées, hidden = non pertinentes
 */
export function rankReleases (releases, { movie, screen, prefs = {} } = {}) {
  const target = targetResolution(screen, prefs.maxResolution)
  const relevant = []
  const hidden = []
  for (const r of releases) {
    const { score, reasons } = scoreRelease(r, { target, prefs })
    const item = { ...r, score, reasons }
    ;(matchesMovie(r, movie) ? relevant : hidden).push(item)
  }
  const byScore = (a, b) => b.score - a.score || (b.seeders ?? 0) - (a.seeders ?? 0)
  relevant.sort(byScore)
  hidden.sort(byScore)
  const best = relevant.find((r) => r.score > 0) ?? null
  return { best, results: relevant, hidden, target }
}
