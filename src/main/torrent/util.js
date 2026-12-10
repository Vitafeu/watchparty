// Outils communs aux deux usages de WebTorrent (téléchargements solo et watchparty)

import fs from 'node:fs'
import path from 'node:path'

export const VIDEO_EXT = /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv)$/i
// caractères que le stockage de WebTorrent retire des noms de fichiers (filename-reserved-regex)
const RESERVED_RE = /[<>:"/\\|?*\u0000-\u001F]/g
const MAX_FILES = 5000

// destroy() selon les versions : callback ou promesse. Garde-fou de 3 s si rien ne revient.
export function destroyAsync (obj) {
  if (obj?.destroyed) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    try {
      const r = obj.destroy(done)
      if (r && typeof r.then === 'function') r.then(done, done)
    } catch {
      done()
    }
  })
}

/** Premier élément du chemin des fichiers : le dossier du torrent, ou le fichier s'il est seul */
export function topLevelName (torrent) {
  const files = torrent.files ?? []
  if (!files.length) return null
  const parts = files[0].path.split(/[\\/]/)
  return parts.length === 1 ? parts[0].replace(RESERVED_RE, '') : parts[0]
}

/**
 * À appeler sur l'événement 'metadata', avant que le moindre octet soit écrit.
 * Refuse un torrent qui écraserait des fichiers existants du dossier, un nom caché
 * (comme .watchparty, où sont rangées les fiches) ou un torrent sans vidéo.
 * @param ownedRoot nom déjà enregistré pour ce même torrent (reprise) : collision autorisée
 * @returns {{ key: string, vars?: object } | null} problème (clé de traduction) ou null
 */
export function targetProblem (torrent, dir, ownedRoot = null) {
  const top = topLevelName(torrent)
  if (!top || top.startsWith('.') || top === '..') return { key: 'err.badTorrentName' }
  if (torrent.files.length > MAX_FILES) return { key: 'err.tooManyFiles' }
  if (!torrent.files.some((f) => VIDEO_EXT.test(f.name))) return { key: 'err.noVideo' }
  if (ownedRoot && ownedRoot === top) return null
  if (fs.existsSync(path.join(dir, top))) return { key: 'err.pathExists', vars: { name: top } }
  return null
}

/** Chemins relatifs de tous les fichiers du torrent (pour les supprimer un par un) */
export function torrentFiles (torrent) {
  return (torrent.files ?? []).slice(0, MAX_FILES).map((f) => f.path)
}

// Le film = le plus gros fichier vidéo du torrent ; on ne télécharge que lui
export function pickMainFile (torrent) {
  const videos = torrent.files.filter((f) => VIDEO_EXT.test(f.name))
  if (!videos.length) return null
  const file = videos.reduce((a, b) => (b.length > a.length ? b : a))
  for (const f of torrent.files) if (f !== file) f.deselect()
  file.select()
  return file
}
