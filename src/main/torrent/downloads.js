/**
 * @file Solo downloads (outside Watch Together rooms), with a dedicated WebTorrent client on a
 * random port.
 *
 * By default a finished torrent is closed at once (no sharing afterwards); this can be
 * changed in the settings ("keep sharing").
 */

import WebTorrent from 'webtorrent'
import { EventEmitter } from 'node:events'
import { destroyAsync, pickFiles, fileGroup, targetProblem, topLevelName, torrentFiles, episodeStates, completionKey, episodeOf, VIDEO_EXT } from './util.js'
import { infoHashFromMagnet, sanitizeMagnet } from '../sources/magnet.js'
import { t } from '../i18n.js'

/**
 * Solo downloads.
 *
 * @fires DownloadManager#change When the state of a download changes (and every second while active).
 * @fires DownloadManager#completed With the info hash, when a movie is fully downloaded.
 * @fires DownloadManager#error With a message, on a client error.
 */
export class DownloadManager extends EventEmitter {
  /**
   * @param {{ settings: import('../services/settings.js').Settings, library: import('../services/library.js').Library }} deps Services.
   */
  constructor ({ settings, library }) {
    super()
    this.settings = settings
    this.library = library
    this.client = null
    this.active = new Map() // infoHash -> { torrent, file, error }
    this.timer = null
  }

  /** @returns {WebTorrent} The WebTorrent client, created on first use. */
  #client () {
    if (!this.client) {
      this.client = new WebTorrent()
      this.client.on('error', (e) => this.emit('error', e.message))
    }
    return this.client
  }

  /**
   * @param {string} infoHash Info hash.
   * @returns {boolean} True if the torrent is being handled by this manager.
   */
  has (infoHash) {
    return this.active.has(infoHash)
  }

  /**
   * Starts a download.
   *
   * @param {{ magnet?: string, torrent?: Uint8Array }} src Magnet link (cleaned here) or .torrent content.
   * @param {{ meta?: object, release?: object, dir?: string, want?: { season: number, episode: number|null }|null }} [info]
   *   Metadata saved with the movie, the folder to use (the movies folder by default) and,
   *   for a series, the wanted episode or season (only those files are downloaded).
   * @returns {Promise<{ infoHash: string, already?: boolean }>} Info hash; `already` if the movie is already downloaded.
   * @throws {Error} If the source is invalid.
   */
  async start (src, { meta, release, dir: forcedDir, want = null } = {}) {
    if (src.magnet) {
      const magnet = sanitizeMagnet(src.magnet)
      if (!magnet) throw new Error(t('err.invalidSource'))
      src = { magnet }
    } else if (!(src.torrent instanceof Uint8Array)) {
      throw new Error(t('err.invalidSource'))
    }
    const known = src.magnet ? infoHashFromMagnet(src.magnet) : null
    if (known) {
      const existing = this.library.get(known)
      if (existing?.status === 'done' && this.library.videoPath(known)) return { infoHash: known, already: true }
      if (this.active.has(known)) return { infoHash: known }
    }

    const dir = forcedDir ?? this.settings.get().downloadDir
    const torrent = this.#client().add(src.magnet ?? src.torrent, { path: dir })

    // As soon as the file list is known, and before anything is written: refuse a torrent
    // that would overwrite existing files, has a hidden name, or has no video.
    let rejected = null
    torrent.once('metadata', () => {
      const owned = this.library.get(torrent.infoHash)
      const problem = targetProblem(torrent, dir, owned?.dir === dir ? owned.rootName : null)
      if (problem) {
        rejected = new Error(t(problem.key, problem.vars))
        torrent.destroy()
        if (this.active.get(torrent.infoHash)?.torrent === torrent) this.#fail(torrent.infoHash, rejected)
        return
      }
      // The name is recorded right away: this is what allows resuming later
      this.library.upsert(torrent.infoHash, { rootName: topLevelName(torrent), files: torrentFiles(torrent) }).catch(() => {})
    })

    let infoHash
    try {
      infoHash = await new Promise((resolve, reject) => {
      const onHash = () => { cleanup(); resolve(torrent.infoHash) }
      const onErr = (e) => { cleanup(); reject(e) }
      const cleanup = () => { torrent.off('infoHash', onHash); torrent.off('error', onErr) }
      if (torrent.infoHash) return resolve(torrent.infoHash)
      torrent.once('infoHash', onHash)
      torrent.once('error', onErr)
      })
    } catch (e) {
      // Already running in this client (a .torrent added twice): not an error
      const dup = /duplicate torrent ([0-9a-f]{40,64})/i.exec(e?.message ?? '')
      if (dup) return { infoHash: dup[1].toLowerCase() }
      throw e
    }

    if (this.active.has(infoHash)) {
      // Duplicate found afterwards (case of a .torrent): WebTorrent already refused the second one
      return { infoHash }
    }

    const entry = { torrent, file: null, error: null }
    this.active.set(infoHash, entry)
    if (rejected) {
      await this.#fail(infoHash, rejected)
      return { infoHash }
    }
    await this.library.upsert(infoHash, {
      status: 'downloading',
      dir,
      meta,
      release: release ?? this.library.get(infoHash)?.release,
      magnet: src.magnet ?? this.library.get(infoHash)?.magnet ?? null,
      want,
      error: null
    })

    torrent.on('error', (e) => this.#fail(infoHash, e))
    torrent.on('ready', async () => {
      const picked = pickFiles(torrent, want)
      if (!picked) return this.#fail(infoHash, new Error(t('err.noVideo')))
      // A season pack is followed as one file
      entry.file = fileGroup(picked.files)
      try {
        await this.library.saveTorrentFile(infoHash, Buffer.from(torrent.torrentFile))
      } catch {}
      await this.library.upsert(infoHash, {
        rootName: topLevelName(torrent),
        files: torrentFiles(torrent),
        filePath: entry.file.path,
        fileSize: entry.file.length,
        episodes: picked.episodes,
        want,
        magnet: this.library.get(infoHash)?.magnet || torrent.magnetURI
      })
    })

    this.#ensureTimer()
    this.emit('change')
    return { infoHash }
  }

  /**
   * Resumes a paused download, from the saved .torrent (or the magnet link).
   *
   * @param {string} infoHash Info hash.
   * @throws {Error} If the movie is not in the library or has nothing to resume from.
   */
  async resume (infoHash) {
    const item = this.library.get(infoHash)
    if (!item) throw new Error(t('err.notInLibrary'))
    if (this.active.has(infoHash)) return
    const torrent = await this.library.torrentFile(infoHash)
    const src = torrent ? { torrent } : item.magnet ? { magnet: item.magnet } : null
    if (!src) throw new Error(t('err.noResumeSource'))
    // The movie stays in the folder where it started
    await this.start(src, { meta: item.meta, release: item.release, dir: item.dir, want: item.want ?? null })
  }

  /**
   * Pauses a download (the torrent is closed, the files stay).
   *
   * @param {string} infoHash Info hash.
   */
  async pause (infoHash) {
    await this.#close(infoHash)
    if (this.library.get(infoHash)?.status === 'downloading') {
      await this.library.upsert(infoHash, { status: 'paused' })
    }
    this.emit('change')
  }

  /**
   * Releases a torrent so that another client (Watch Together) can take it over.
   *
   * @param {string} infoHash Info hash.
   */
  async detach (infoHash) {
    if (!this.active.has(infoHash)) return
    await this.pause(infoHash)
  }

  /**
   * Stops a download and removes the movie from the library.
   *
   * @param {string} infoHash Info hash.
   * @param {boolean} deleteFiles Also delete the downloaded files.
   */
  async remove (infoHash, deleteFiles) {
    await this.#close(infoHash)
    await this.library.remove(infoHash, deleteFiles)
    this.emit('change')
  }

  /**
   * Closes a torrent handled by this manager.
   *
   * @param {string} infoHash Info hash.
   */
  async #close (infoHash) {
    const entry = this.active.get(infoHash)
    if (!entry) return
    this.active.delete(infoHash)
    await destroyAsync(entry.torrent)
  }

  /**
   * Stops a download on error and records the message in the library.
   *
   * @param {string} infoHash Info hash.
   * @param {Error|string} e Error.
   */
  async #fail (infoHash, e) {
    console.log('[downloads] error', infoHash, e?.message)
    await this.#close(infoHash)
    await this.library.upsert(infoHash, { status: 'error', error: e?.message ?? String(e) }).catch(() => {})
    this.emit('change')
  }

  /** Starts the one-second progress timer if needed. */
  #ensureTimer () {
    if (this.timer) return
    this.timer = setInterval(() => this.#tick(), 1000)
  }

  /** Marks finished downloads as done (and closes them unless seeding is on), then emits `change`. */
  async #tick () {
    if (!this.active.size) {
      clearInterval(this.timer)
      this.timer = null
      return
    }
    for (const [infoHash, entry] of this.active) {
      // Season pack: each episode becomes watchable as soon as its own file is complete
      const key = entry.file ? completionKey(entry.torrent) : ''
      if (key && key !== entry.epKey) {
        entry.epKey = key
        await this.library.upsert(infoHash, { episodes: episodeStates(entry.torrent) }).catch(() => {})
      }
      if (entry.file && entry.file.progress >= 1 && !entry.completing) {
        entry.completing = true
        await this.library.upsert(infoHash, { status: 'done', completedAt: Date.now(), error: null })
        if (!this.settings.get().prefs.seedAfterDownload) await this.#close(infoHash)
        this.emit('completed', infoHash)
      }
    }
    this.emit('change')
  }

  /**
   * Live state of the downloads (for the interface).
   *
   * @returns {Record<string, { phase: 'metadata'|'downloading'|'seeding', progress: number, downloaded: number, length: number, speed: number, uploadSpeed: number, peers: number, eta: number|null }>}
   *   State per info hash; speeds in bytes per second, `eta` in seconds.
   */
  snapshot () {
    const out = {}
    for (const [infoHash, { torrent, file }] of this.active) {
      const progress = file ? file.progress : 0
      const speed = torrent.downloadSpeed || 0
      const remaining = file ? file.length - file.downloaded : 0
      out[infoHash] = {
        phase: file ? (progress >= 1 ? 'seeding' : 'downloading') : 'metadata',
        progress,
        downloaded: file?.downloaded ?? 0,
        length: file?.length ?? 0,
        speed,
        uploadSpeed: torrent.uploadSpeed || 0,
        peers: torrent.numPeers || 0,
        eta: speed > 0 && remaining > 0 ? Math.round(remaining / speed) : null
      }
    }
    return out
  }

  /**
   * Looks on disk for every complete episode of a series download (for instance the rest
   * of a season pack after Watch Together on one episode). Each piece is checked against
   * the saved .torrent, with a client that has no network at all; nothing is downloaded.
   *
   * @param {string} infoHash Info hash of a series in the library.
   * @returns {Promise<number>} Number of complete episodes found.
   * @throws {Error} If the download is unknown, not a series, or has no saved .torrent.
   */
  async verifyEpisodes (infoHash) {
    const item = this.library.get(infoHash)
    if (!item || item.meta?.mediaType !== 'tv') throw new Error(t('err.notInLibrary'))
    if (this.active.has(infoHash)) return item.episodes?.filter((e) => e.complete !== false).length ?? 0
    const buf = await this.library.torrentFile(infoHash)
    if (!buf) throw new Error(t('err.noSavedSource'))
    const client = new WebTorrent({ dht: false, tracker: false, lsd: false, utPex: false, webSeeds: false, torrentPort: 0 })
    client.on('error', () => {})
    try {
      const torrent = client.add(buf, { path: item.dir, deselect: true, paused: true })
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(t('err.verifyTimeout'))), 15 * 60 * 1000)
        torrent.once('ready', () => { clearTimeout(timer); resolve() })
        torrent.once('error', (e) => { clearTimeout(timer); reject(e) })
      })
      const found = torrent.files
        .filter((f) => VIDEO_EXT.test(f.name) && f.progress >= 1)
        .map((f) => ({ f, ...episodeOf(f) }))
        .filter((x) => x.episode)
        .map((x) => ({ season: x.season ?? item.want?.season ?? null, episode: x.episode, filePath: x.f.path, fileSize: x.f.length, complete: true }))
      // Episodes still downloading (listed but not complete) stay in the list
      const paths = new Set(found.map((e) => e.filePath))
      const pending = (item.episodes ?? []).filter((e) => e.complete === false && !paths.has(e.filePath))
      const episodes = [...found, ...pending].sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0))
      if (found.length) await this.library.upsert(infoHash, { episodes })
      return found.length
    } finally {
      await destroyAsync(client)
    }
  }

  /**
   * On startup, resumes what was running when the app was closed.
   *
   * @param {string[]} hashes Info hashes listed by the library.
   */
  async resumeInterrupted (hashes) {
    for (const h of hashes) await this.resume(h).catch((e) => console.log('[downloads] resume', h, e.message))
  }

  /** Closes every torrent and the client (when the app quits). */
  async destroy () {
    clearInterval(this.timer)
    for (const h of [...this.active.keys()]) await this.#close(h)
    if (this.client) await destroyAsync(this.client)
  }
}
