/**
 * @file Library of downloaded (or downloading) movies.
 *
 * - Quick index: `userData/library.json`.
 * - Next to the files: `<folder>/.watchparty/<infohash>/meta.json` and `source.torrent`
 *   (title, poster, magnet link, release...). This is what allows Watch Together to be
 *   started again on a movie already downloaded, and the library to be rebuilt if the
 *   index is lost.
 */

import { app } from 'electron'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { parseRelease } from '../media/release.js'
import { t } from '../i18n.js'

const HASH_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
// Folder holding the movie records, inside the movies folder
const META_DIR = '.watchparty'

/**
 * @param {string} parent Folder.
 * @param {string} child Absolute path.
 * @returns {boolean} True if `child` is strictly inside `parent` (never `parent` itself).
 */
function inside (parent, child) {
  const rel = path.relative(parent, child)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Keeps only clean metadata (it may come from another member of the room).
 *
 * @param {object} [m] Raw metadata.
 * @returns {{ mediaType: 'movie', tmdbId: number|null, title: string, originalTitle: string, year: number|null, overview: string, posterPath: string|null, backdropPath: string|null, rating: number|null }} Clean metadata.
 */
export function cleanMeta (m = {}) {
  const s = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
  const img = (p) => (typeof p === 'string' && /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(p) ? p : null)
  return {
    mediaType: m.mediaType === 'tv' ? 'tv' : 'movie',
    tmdbId: Number.isInteger(m.tmdbId) && m.tmdbId > 0 ? m.tmdbId : null,
    title: s(m.title, 200) || t('library.untitled'),
    originalTitle: s(m.originalTitle, 200),
    year: Number.isInteger(m.year) && m.year > 1880 && m.year < 2100 ? m.year : null,
    overview: s(m.overview, 2000),
    posterPath: img(m.posterPath),
    backdropPath: img(m.backdropPath),
    rating: typeof m.rating === 'number' && m.rating >= 0 && m.rating <= 10 ? m.rating : null,
    // Genres from TMDB (names in the app's language), for the library filters; null = not known yet
    genres: Array.isArray(m.genres) ? m.genres.filter((g) => typeof g === 'string' && g.trim()).map((g) => g.trim().slice(0, 40)).slice(0, 8) : null
  }
}

/**
 * Wanted episode or season of a series download.
 *
 * @param {*} w Raw value.
 * @returns {{ season: number, episode: number|null }|null} Clean value, or null for a movie.
 */
export function cleanWant (w) {
  if (!w || !Number.isInteger(w.season) || w.season < 0 || w.season > 200) return null
  const episode = Number.isInteger(w.episode) && w.episode > 0 && w.episode < 5000 ? w.episode : null
  return { season: w.season, episode }
}

/**
 * Episodes contained in a series download.
 *
 * @param {*} list Raw list.
 * @returns {Array<{ season: number|null, episode: number|null, filePath: string, fileSize: number, complete: boolean }>}
 *   Clean list (relative paths only); `complete` is false while the file is being downloaded.
 */
export function cleanEpisodes (list) {
  if (!Array.isArray(list)) return []
  const n = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null)
  return list
    .filter((e) => e && typeof e.filePath === 'string' && e.filePath.length < 4096 && !path.isAbsolute(e.filePath))
    .slice(0, 2000)
    .map((e) => ({ season: n(e.season, 200), episode: n(e.episode, 5000), filePath: e.filePath, fileSize: Number.isFinite(e.fileSize) ? e.fileSize : 0, complete: e.complete !== false }))
}

const STATUSES = new Set(['downloading', 'paused', 'done', 'error'])
/**
 * @param {*} v Path read from a record.
 * @returns {string|null} The path if it is a relative path of reasonable length, otherwise null.
 */
const relPath = (v) => (typeof v === 'string' && v.length < 4096 && !path.isAbsolute(v) ? v : null)

/**
 * Movie record read from the movies folder (`.watchparty/<hash>/meta.json`). That folder
 * may come from elsewhere (external drive, shared folder), so only clean fields are kept.
 *
 * @param {object} [raw] Parsed `meta.json`.
 * @param {string} infoHash Info hash (name of the record's folder).
 * @param {string} dir Movies folder the record was found in.
 * @returns {object} Library item.
 */
export function cleanSidecar (raw = {}, infoHash, dir) {
  const files = Array.isArray(raw.files) ? raw.files.map(relPath).filter(Boolean).slice(0, 5000) : undefined
  return {
    infoHash,
    dir,
    status: STATUSES.has(raw.status) ? raw.status : 'paused',
    addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : Date.now(),
    completedAt: Number.isFinite(raw.completedAt) ? raw.completedAt : undefined,
    lastPlayedAt: Number.isFinite(raw.lastPlayedAt) ? raw.lastPlayedAt : undefined,
    rootName: relPath(raw.rootName) ?? undefined,
    filePath: relPath(raw.filePath) ?? undefined,
    fileSize: Number.isFinite(raw.fileSize) ? raw.fileSize : 0,
    files,
    meta: cleanMeta(raw.meta),
    release: raw.release && typeof raw.release.name === 'string'
      ? { name: raw.release.name.slice(0, 300), sourceName: typeof raw.release.sourceName === 'string' ? raw.release.sourceName.slice(0, 200) : '' }
      : null,
    magnet: typeof raw.magnet === 'string' && raw.magnet.startsWith('magnet:?') && raw.magnet.length < 8192 ? raw.magnet : null,
    error: typeof raw.error === 'string' ? raw.error.slice(0, 500) : null,
    want: cleanWant(raw.want),
    episodes: cleanEpisodes(raw.episodes)
  }
}

/**
 * Movie library.
 *
 * @fires Library#change Whenever an item is added, changed or removed.
 */
export class Library extends EventEmitter {
  /**
   * @param {import('./settings.js').Settings} settings Settings (movies folder).
   */
  constructor (settings) {
    super()
    this.settings = settings
    this.file = path.join(app.getPath('userData'), 'library.json')
    this.items = new Map()
    this.saveTimer = null
  }

  /**
   * Loads the index, adds the movies found in the movies folder, and marks the
   * downloads interrupted by the last shutdown (listed in `this.interrupted`).
   *
   * @returns {Promise<void>}
   */
  async init () {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file, 'utf8'))
      for (const it of raw.items ?? []) if (HASH_RE.test(it.infoHash)) this.items.set(it.infoHash, it)
    } catch {}
    await this.scan(this.settings.get().downloadDir)
    // Downloads interrupted when the app was closed: resumed by the DownloadManager
    this.interrupted = []
    for (const it of this.items.values()) {
      if (it.status === 'downloading') {
        it.status = 'paused'
        this.interrupted.push(it.infoHash)
      }
    }
    this.#saveSoon()
  }

  /**
   * Picks up the movies present in a folder (after a reinstall, a change of folder...).
   *
   * @param {string} dir Movies folder.
   * @returns {Promise<number>} Number of movies added.
   */
  async scan (dir) {
    const metaRoot = path.join(dir, META_DIR)
    let entries = []
    try {
      entries = await fsp.readdir(metaRoot)
    } catch {
      return 0
    }
    let added = 0
    for (const h of entries) {
      if (!HASH_RE.test(h) || this.items.has(h)) continue
      try {
        const file = path.join(metaRoot, h, 'meta.json')
        if ((await fsp.stat(file)).size > 1024 * 1024) continue
        const meta = JSON.parse(await fsp.readFile(file, 'utf8'))
        this.items.set(h, cleanSidecar(meta, h, dir))
        added++
      } catch {}
    }
    if (added) this.#saveSoon()
    return added
  }

  /** Saves the index shortly (changes are grouped) and emits `change` now. */
  #saveSoon () {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.#save().catch((e) => console.log('[library]', e.message)), 300)
    this.emit('change')
  }

  /** Writes the index atomically. */
  async #save () {
    const tmp = this.file + '.tmp'
    await fsp.writeFile(tmp, JSON.stringify({ version: 1, items: [...this.items.values()] }, null, 2))
    await fsp.rename(tmp, this.file)
  }

  /**
   * @param {object} item Library item.
   * @returns {string} Folder of its record, next to the movie.
   */
  #sidecarDir (item) {
    return path.join(item.dir, META_DIR, item.infoHash)
  }

  /**
   * Writes the record (`meta.json`) next to the movie, without the absolute folder.
   *
   * @param {object} item Library item.
   */
  async #writeSidecar (item) {
    const dir = this.#sidecarDir(item)
    await fsp.mkdir(dir, { recursive: true })
    const { dir: _d, ...portable } = item
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(portable, null, 2))
  }

  /**
   * @param {string} infoHash Info hash.
   * @returns {object|null} Library item, with absolute paths (main process only).
   */
  get (infoHash) {
    return this.items.get(infoHash) ?? null
  }

  /**
   * Creates or updates a movie; also writes its `meta.json` next to the files.
   *
   * @param {string} infoHash Info hash.
   * @param {object} patch Fields to change (`meta` is cleaned with {@link cleanMeta}).
   * @returns {Promise<object>} The updated item.
   * @throws {Error} If the info hash is invalid.
   */
  async upsert (infoHash, patch) {
    if (!HASH_RE.test(infoHash)) throw new Error(t('err.invalidId'))
    const prev = this.items.get(infoHash)
    const item = {
      infoHash,
      status: 'downloading',
      addedAt: Date.now(),
      dir: this.settings.get().downloadDir,
      ...prev,
      ...patch,
      // (genres already known are kept when the new description does not have them)
      meta: patch.meta ? cleanMeta({ ...patch.meta, genres: patch.meta.genres ?? prev?.meta?.genres }) : prev?.meta ?? cleanMeta({}),
      want: 'want' in patch ? cleanWant(patch.want) : prev?.want ?? null,
      episodes: 'episodes' in patch ? cleanEpisodes(patch.episodes) : prev?.episodes ?? []
    }
    this.items.set(infoHash, item)
    this.#saveSoon()
    await this.#writeSidecar(item).catch((e) => console.log('[library] meta.json:', e.message))
    return item
  }

  /**
   * Saves the `.torrent` file next to the movie (used to resume or share it later).
   *
   * @param {string} infoHash Info hash.
   * @param {Buffer} buffer Content of the `.torrent` file.
   */
  async saveTorrentFile (infoHash, buffer) {
    const item = this.items.get(infoHash)
    if (!item || !buffer?.length) return
    const dir = this.#sidecarDir(item)
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, 'source.torrent'), buffer)
  }

  /**
   * @param {string} infoHash Info hash.
   * @returns {Promise<Buffer|null>} Saved `.torrent` file, or null.
   */
  async torrentFile (infoHash) {
    const item = this.items.get(infoHash)
    if (!item) return null
    try {
      return await fsp.readFile(path.join(this.#sidecarDir(item), 'source.torrent'))
    } catch {
      return null
    }
  }

  /**
   * @param {string} infoHash Info hash.
   * @param {{ season: number, episode: number }|null} [episode] Episode of a series download.
   * @returns {string|null} Absolute path of the video file, if it exists inside the movie's folder.
   */
  videoPath (infoHash, episode = null) {
    const item = this.items.get(infoHash)
    const rel = episode
      ? item?.episodes?.find((e) => e.season === episode.season && e.episode === episode.episode)?.filePath
      : item?.filePath
    if (!rel) return null
    const p = path.resolve(item.dir, rel)
    if (!inside(item.dir, p)) return null
    return fs.existsSync(p) ? p : null
  }

  /**
   * Records that the movie was just played.
   *
   * @param {string} infoHash Info hash.
   */
  markPlayed (infoHash) {
    const item = this.items.get(infoHash)
    if (!item) return
    item.lastPlayedAt = Date.now()
    this.#saveSoon()
  }

  /**
   * View for the interface, most recent first, without absolute paths.
   *
   * @returns {object[]} Library items.
   */
  list () {
    return [...this.items.values()]
      .sort((a, b) => (b.completedAt ?? b.addedAt) - (a.completedAt ?? a.addedAt))
      .map((it) => ({
        infoHash: it.infoHash,
        status: it.status,
        error: it.error ?? null,
        meta: it.meta,
        release: it.release ? { name: it.release.name, sourceName: it.release.sourceName, parsed: it.release.parsed ?? parseRelease(it.release.name) } : null,
        fileName: it.filePath ? path.basename(it.filePath) : null,
        fileSize: it.fileSize ?? 0,
        want: it.want ?? null,
        episodes: (it.episodes ?? []).map((e) => ({
          season: e.season,
          episode: e.episode,
          fileSize: e.fileSize,
          fileName: e.filePath ? path.basename(e.filePath) : null,
          // An episode of a pack can be watched as soon as its own file is complete
          available: e.complete !== false && (it.status === 'done' || e.complete === true) && !!this.videoPath(it.infoHash, e)
        })),
        addedAt: it.addedAt,
        completedAt: it.completedAt ?? null,
        lastPlayedAt: it.lastPlayedAt ?? null,
        available: it.status === 'done' && !!this.videoPath(it.infoHash)
      }))
  }

  /**
   * Disk usage: real size of each movie (video file on disk), total used, and
   * free / total space of the drive holding the movies folder.
   *
   * @returns {Promise<{ used: number, free: number, total: number, drive: string|null, items: Record<string, number> }>}
   *   Sizes in bytes; `drive` is the drive letter on Windows (e.g. `D:`), null elsewhere.
   */
  async diskUsage () {
    const items = {}
    let used = 0
    for (const it of this.items.values()) {
      // A season pack counts all its episodes
      const rels = it.episodes?.length ? it.episodes.map((e) => e.filePath) : it.filePath ? [it.filePath] : []
      for (const rel of rels) {
        const p = path.resolve(it.dir, rel)
        if (!inside(it.dir, p)) continue
        try {
          const st = await fsp.stat(p)
          // Files being downloaded may be sparse: count the blocks actually written when possible
          const size = st.blocks ? Math.min(st.size, st.blocks * 512) : st.size
          items[it.infoHash] = (items[it.infoHash] ?? 0) + size
          used += size
        } catch {}
      }
    }
    let free = 0
    let total = 0
    const dir = this.settings.get().downloadDir
    for (let d = dir; d; d = path.dirname(d)) {
      try {
        const fs0 = await fsp.statfs(d)
        free = fs0.bavail * fs0.bsize
        total = fs0.blocks * fs0.bsize
        break
      } catch {}
      if (path.dirname(d) === d) break
    }
    // Drive letter on Windows ("D:"); no useful name elsewhere
    const drive = process.platform === 'win32' ? path.parse(dir).root.replace(/\\$/, '') : null
    return { used, free, total, drive, items }
  }

  /**
   * Removes a movie from the library, and from the disk if asked.
   *
   * @param {string} infoHash Info hash.
   * @param {boolean} [deleteFiles=false] Also delete the downloaded files.
   */
  async remove (infoHash, deleteFiles = false) {
    const item = this.items.get(infoHash)
    if (!item) return
    if (deleteFiles) await this.#deleteFiles(item)
    await fsp.rm(this.#sidecarDir(item), { recursive: true, force: true }).catch(() => {})
    this.items.delete(infoHash)
    this.#saveSoon()
  }

  /**
   * Deletes only the files of the torrent, then the folders left empty.
   * Never deletes a whole folder recursively: if the user stored something else in it,
   * or if a folder with the same name already existed, its content is kept.
   *
   * @param {object} item Library item.
   */
  async #deleteFiles (item) {
    const root = item.rootName ? path.resolve(item.dir, item.rootName) : null
    if (!root || !inside(item.dir, root) || path.basename(root).startsWith('.')) return
    const files = Array.isArray(item.files) && item.files.length ? item.files : item.filePath ? [item.filePath] : []
    const dirs = new Set()
    for (const rel of files) {
      const p = path.resolve(item.dir, rel)
      if (p !== root && !inside(root, p)) continue
      await fsp.rm(p, { force: true }).catch((e) => console.log('[library] delete', e.message))
      for (let d = path.dirname(p); inside(root, d) || d === root; d = path.dirname(d)) dirs.add(d)
    }
    // Deepest first; rmdir fails (ignored) if the folder is not empty
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) await fsp.rmdir(d).catch(() => {})
  }

  /**
   * Deletes the files of some episodes of a series download (cleanup of watched episodes).
   * The download stays in the library with its other episodes; if none is left, it is
   * removed. Only files listed as episodes of this download are touched.
   *
   * @param {string} infoHash Info hash.
   * @param {Array<{ season: number, episode: number }>} eps Episodes to delete.
   * @returns {Promise<number>} Number of files deleted.
   */
  async removeEpisodes (infoHash, eps) {
    const item = this.items.get(infoHash)
    if (!item) return 0
    const wanted = new Set(eps.map((e) => `${e.season}:${e.episode}`))
    const gone = (item.episodes ?? []).filter((e) => wanted.has(`${e.season}:${e.episode}`))
    if (!gone.length) return 0
    if (gone.length === item.episodes.length) {
      await this.remove(infoHash, true)
      return gone.length
    }
    const root = item.rootName ? path.resolve(item.dir, item.rootName) : null
    let n = 0
    for (const e of gone) {
      const p = path.resolve(item.dir, e.filePath)
      if (!root || !inside(root, p)) continue
      await fsp.rm(p, { force: true }).then(() => n++).catch((err) => console.log('[library] delete', err.message))
      await fsp.rmdir(path.dirname(p)).catch(() => {}) // a season folder left empty
    }
    const keep = item.episodes.filter((e) => !gone.includes(e))
    await this.upsert(infoHash, { episodes: keep })
    return n
  }

  /**
   * Fills in the genres of the movies and series recorded without them (older versions, or
   * received from a room), one TMDB request at a time.
   *
   * @param {{ enabled: boolean, movie: Function, show: Function }} tmdb TMDB client.
   * @returns {Promise<number>} Number of items completed.
   */
  async backfillGenres (tmdb) {
    if (this.backfilling || !tmdb.enabled) return 0
    this.backfilling = true
    let n = 0
    let failed = 0
    try {
      for (const it of [...this.items.values()]) {
        if (!it.meta?.tmdbId || Array.isArray(it.meta.genres)) continue
        try {
          const d = it.meta.mediaType === 'tv' ? await tmdb.show(it.meta.tmdbId) : await tmdb.movie(it.meta.tmdbId)
          if (!this.items.has(it.infoHash)) continue
          await this.upsert(it.infoHash, { meta: { ...it.meta, genres: d.genres ?? [] } })
          n++
        } catch {
          failed++ // offline or unknown id: tried again at the next start
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    } finally {
      this.backfilling = false
    }
    if (n || failed) console.log(`[library] genres filled in for ${n} item(s)${failed ? `, ${failed} failed (retried at the next start)` : ''}`)
    return n
  }

  /**
   * The episode that follows another one, among the episodes of the same series that are
   * on disk (in this download or another one of the same series).
   *
   * @param {string} infoHash Download of the current episode.
   * @param {{ season: number, episode: number }} ep Current episode.
   * @returns {{ infoHash: string, season: number, episode: number }|null} Next episode, if one is here.
   */
  nextEpisode (infoHash, ep) {
    const cur = this.items.get(infoHash)
    if (!cur || !ep?.episode) return null
    const sameShow = (it) => it.infoHash === infoHash || (cur.meta?.tmdbId != null && it.meta?.tmdbId === cur.meta.tmdbId && it.meta?.mediaType === 'tv')
    let best = null
    for (const it of this.items.values()) {
      if (!sameShow(it)) continue
      for (const e of it.episodes ?? []) {
        if (!e.episode || e.season === null || e.complete === false) continue
        const after = e.season > ep.season || (e.season === ep.season && e.episode > ep.episode)
        if (!after || !this.videoPath(it.infoHash, e)) continue
        if (!best || e.season < best.season || (e.season === best.season && e.episode < best.episode)) {
          best = { infoHash: it.infoHash, season: e.season, episode: e.episode }
        }
      }
    }
    // Only the very next one (no jump over a missing episode)
    if (!best) return null
    const next = best.season === ep.season ? best.episode === ep.episode + 1 : best.episode === 1
    return next ? best : null
  }

  /**
   * Location to show in the file explorer.
   *
   * @param {string} infoHash Info hash.
   * @param {{ season: number, episode: number }|null} [episode] Episode of a series, to show its own file.
   * @returns {string|null} Video file, else the torrent's folder, else the movies folder.
   */
  revealPath (infoHash, episode = null) {
    const item = this.items.get(infoHash)
    if (!item) return null
    return this.videoPath(infoHash, episode) ?? this.videoPath(infoHash) ?? (item.rootName ? path.resolve(item.dir, item.rootName) : item.dir)
  }
}
