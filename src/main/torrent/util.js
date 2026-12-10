/**
 * @file Helpers shared by both uses of WebTorrent (solo downloads and watch party).
 */

import fs from 'node:fs'
import path from 'node:path'

/** Extensions of the files that can be "the movie". */
export const VIDEO_EXT = /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv)$/i
// Characters that WebTorrent's storage strips from file names (filename-reserved-regex)
const RESERVED_RE = /[<>:"/\\|?*\u0000-\u001F]/g
const MAX_FILES = 5000

/**
 * Destroys a WebTorrent client or torrent and waits for it. Depending on the version,
 * `destroy()` takes a callback or returns a promise; a 3 s safety net covers neither.
 *
 * @param {{ destroy: Function, destroyed?: boolean }} obj Client or torrent.
 * @returns {Promise<void>} Resolves once destroyed (immediately if it already is).
 */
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

/**
 * First element of the files' path: the torrent's folder, or the file if it is alone.
 *
 * @param {{ files?: Array<{ path: string }> }} torrent Torrent with its metadata.
 * @returns {string|null} Name as written on disk, or null without files.
 */
export function topLevelName (torrent) {
  const files = torrent.files ?? []
  if (!files.length) return null
  const parts = files[0].path.split(/[\\/]/)
  return parts.length === 1 ? parts[0].replace(RESERVED_RE, '') : parts[0]
}

/**
 * To be called on the 'metadata' event, before a single byte is written.
 * Refuses a torrent that would overwrite existing files in the folder, that has a hidden
 * name (such as `.watchparty`, where the records are kept), or that has no video.
 *
 * @param {{ files: Array<{ path: string, name: string }> }} torrent Torrent with its metadata.
 * @param {string} dir Folder the torrent will be written to.
 * @param {string|null} [ownedRoot] Name already recorded for this same torrent (resume): a collision is allowed.
 * @returns {{ key: string, vars?: object }|null} Problem (translation key), or null if the torrent is fine.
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

/**
 * Relative paths of every file of the torrent (to delete them one by one later).
 *
 * @param {{ files?: Array<{ path: string }> }} torrent Torrent with its metadata.
 * @returns {string[]} Paths, capped to a maximum count.
 */
export function torrentFiles (torrent) {
  return (torrent.files ?? []).slice(0, MAX_FILES).map((f) => f.path)
}

/**
 * The movie is the largest video file of the torrent; only that file is downloaded.
 *
 * @param {{ files: object[] }} torrent Torrent with its metadata.
 * @returns {object|null} Selected WebTorrent file, or null if the torrent has no video.
 */
export function pickMainFile (torrent) {
  const videos = torrent.files.filter((f) => VIDEO_EXT.test(f.name))
  if (!videos.length) return null
  const file = videos.reduce((a, b) => (b.length > a.length ? b : a))
  for (const f of torrent.files) if (f !== file) f.deselect()
  file.select()
  return file
}
