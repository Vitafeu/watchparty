/**
 * @file Helpers shared by both uses of WebTorrent (solo downloads and Watch Together).
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseEpisode } from '../media/release.js'
import Torrent from 'webtorrent/lib/torrent.js'

// WebTorrent 3 bug: a peer connection whose timer fires after its torrent was destroyed calls
// `torrent._debug()`, which reads `this.client._debugId` while `client` is already null, and the
// exception ends up in Electron's error dialog (typically at the end of a download, when the
// torrent is closed). A destroyed torrent has nothing left to log.
const debugLog = Torrent.prototype._debug
Torrent.prototype._debug = function (...args) {
  if (!this.client || this.destroyed) return
  return debugLog.apply(this, args)
}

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

/**
 * Season and episode of a file of a series torrent, read from its name (then from its
 * folders, for packs organized as "Season 1/Episode 3.mkv").
 *
 * @param {{ name: string, path: string }} file WebTorrent file.
 * @returns {{ season: number|null, episode: number|null }} Numbers found.
 */
export function episodeOf (file) {
  const words = (s) => s.replace(/[._[\]()]+/g, ' ')
  const own = parseEpisode(words(file.name))
  if (own.episode) return { season: own.season, episode: own.episode }
  const full = parseEpisode(words(file.path.split(/[\\/]/).join(' ')))
  if (full.episode) return { season: full.season, episode: full.episode }
  // "Season 1/Episode 3.mkv", "Season 1/E03.mkv"
  const alone = /\b(?:episode|[eé]pisode|folge|ep|e)\s?(\d{1,3})\b/i.exec(words(file.name))
  return { season: full.season, episode: alone ? parseInt(alone[1], 10) : null }
}

/**
 * Chooses the files to download and selects only them.
 *
 * - Movie (`want` empty): the largest video, see {@link pickMainFile}.
 * - Episode: the video of that episode (the largest video if the names say nothing).
 * - Season pack (`want.episode` null): every video of that season, in episode order.
 *
 * @param {{ files: object[] }} torrent Torrent with its metadata.
 * @param {{ season: number, episode: number|null }|null} [want] Wanted episode or season of a series.
 * @returns {{ files: object[], episodes: object[] }|null} Selected files and, for a series, the
 *   episodes of the torrent (see {@link episodeStates}); null if the torrent has no video.
 */
export function pickFiles (torrent, want = null) {
  if (!want) {
    const main = pickMainFile(torrent)
    return main ? { files: [main], episodes: [] } : null
  }
  const videos = torrent.files.filter((f) => VIDEO_EXT.test(f.name))
  if (!videos.length) return null
  const tagged = videos.map((f) => ({ f, ...episodeOf(f) }))
  const largest = (list) => list.reduce((a, b) => (b.f.length > a.f.length ? b : a))
  let chosen
  if (want.episode) {
    const same = tagged.filter((x) => x.episode === want.episode && (x.season === null || x.season === want.season))
    chosen = [largest(same.length ? same : tagged)]
  } else {
    const season = tagged.filter((x) => x.episode && (x.season === null || x.season === want.season))
    chosen = season.length ? season.sort((a, b) => a.episode - b.episode) : tagged
  }
  const keep = new Set(chosen.map((x) => x.f))
  for (const f of torrent.files) if (!keep.has(f)) f.deselect()
  for (const f of keep) f.select()
  // Remembered on the torrent, for the episode list and for the completion of each file
  torrent._wpTags = new Map(tagged.map((x) => [x.f, { season: x.season ?? want.season, episode: x.episode ?? (keep.has(x.f) ? want.episode || null : null) }]))
  torrent._wpChosen = keep
  return { files: chosen.map((x) => x.f), episodes: episodeStates(torrent) }
}

/**
 * Episodes of a series torrent to record in the library: the files chosen for download,
 * and any other episode already complete on disk (for instance after Watch Together on a
 * single episode of a pack that was downloaded before).
 *
 * @param {{ files: object[], _wpTags?: Map, _wpChosen?: Set }} torrent Torrent after {@link pickFiles}.
 * @returns {Array<{ season: number|null, episode: number|null, filePath: string, fileSize: number, complete: boolean }>}
 *   Episodes in season and episode order.
 */
export function episodeStates (torrent) {
  const tags = torrent._wpTags
  if (!tags) return []
  const out = []
  for (const [f, tag] of tags) {
    const complete = f.progress >= 1
    if (!torrent._wpChosen?.has(f) && !complete) continue
    if (!tag.episode && !torrent._wpChosen?.has(f)) continue
    out.push({ season: tag.season, episode: tag.episode, filePath: f.path, fileSize: f.length, complete })
  }
  return out.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0))
}

/**
 * @param {{ _wpTags?: Map }} torrent Torrent after {@link pickFiles}.
 * @returns {string} Short signature of which episodes are complete (changes when one completes).
 */
export function completionKey (torrent) {
  if (!torrent._wpTags) return ''
  let k = ''
  for (const f of torrent._wpTags.keys()) k += f.progress >= 1 ? '1' : '0'
  return k
}

/**
 * Several files followed as one (season pack): same fields as a WebTorrent file.
 *
 * @param {object[]} files WebTorrent files.
 * @returns {{ readonly progress: number, readonly downloaded: number, readonly length: number, path: string, name: string }} Group.
 */
export function fileGroup (files) {
  if (files.length === 1) return files[0]
  return {
    path: files[0].path,
    name: files[0].name,
    get length () { return files.reduce((n, f) => n + f.length, 0) },
    get downloaded () { return files.reduce((n, f) => n + Math.min(f.downloaded, f.length), 0) },
    get progress () { const l = this.length; return l ? this.downloaded / l : 0 }
  }
}
