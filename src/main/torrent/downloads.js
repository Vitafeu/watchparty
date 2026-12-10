// Téléchargements "solo" (hors watchparty). Un client WebTorrent dédié, port aléatoire.
// Par défaut, un torrent terminé est fermé aussitôt (pas de partage après coup) :
// réglable dans les options ("continuer à partager").

import WebTorrent from 'webtorrent'
import { EventEmitter } from 'node:events'
import { destroyAsync, pickMainFile, targetProblem, topLevelName, torrentFiles } from './util.js'
import { infoHashFromMagnet, sanitizeMagnet } from '../sources/magnet.js'
import { t } from '../i18n.js'

export class DownloadManager extends EventEmitter {
  constructor ({ settings, library }) {
    super()
    this.settings = settings
    this.library = library
    this.client = null
    this.active = new Map() // infoHash -> { torrent, file }
    this.timer = null
  }

  #client () {
    if (!this.client) {
      this.client = new WebTorrent()
      this.client.on('error', (e) => this.emit('error', e.message))
    }
    return this.client
  }

  has (infoHash) {
    return this.active.has(infoHash)
  }

  /**
   * Lance un téléchargement.
   * @param {{ magnet?: string, torrent?: Buffer }} src
   * @param {{ meta, release, dir? }} info  métadonnées sauvegardées avec le film
   */
  async start (src, { meta, release, dir: forcedDir } = {}) {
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

    // Dès que la liste des fichiers est connue, et avant toute écriture : on refuse un torrent
    // qui écraserait des fichiers existants, un nom caché ou un torrent sans vidéo.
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
      // le nom est enregistré tout de suite : c'est ce qui autorise une reprise plus tard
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
      // déjà en cours dans ce client (ajout d'un .torrent déjà présent) : ce n'est pas une erreur
      const dup = /duplicate torrent ([0-9a-f]{40,64})/i.exec(e?.message ?? '')
      if (dup) return { infoHash: dup[1].toLowerCase() }
      throw e
    }

    if (this.active.has(infoHash)) {
      // doublon détecté après coup (cas d'un .torrent) : WebTorrent a déjà refusé le second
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
      error: null
    })

    torrent.on('error', (e) => this.#fail(infoHash, e))
    torrent.on('ready', async () => {
      entry.file = pickMainFile(torrent)
      if (!entry.file) return this.#fail(infoHash, new Error(t('err.noVideo')))
      try {
        await this.library.saveTorrentFile(infoHash, Buffer.from(torrent.torrentFile))
      } catch {}
      await this.library.upsert(infoHash, {
        rootName: topLevelName(torrent),
        files: torrentFiles(torrent),
        filePath: entry.file.path,
        fileSize: entry.file.length,
        magnet: this.library.get(infoHash)?.magnet || torrent.magnetURI
      })
    })

    this.#ensureTimer()
    this.emit('change')
    return { infoHash }
  }

  /** Reprend un téléchargement en pause, depuis le .torrent sauvegardé (ou le magnet) */
  async resume (infoHash) {
    const item = this.library.get(infoHash)
    if (!item) throw new Error(t('err.notInLibrary'))
    if (this.active.has(infoHash)) return
    const torrent = await this.library.torrentFile(infoHash)
    const src = torrent ? { torrent } : item.magnet ? { magnet: item.magnet } : null
    if (!src) throw new Error(t('err.noResumeSource'))
    // le film reste dans le dossier où il a commencé
    await this.start(src, { meta: item.meta, release: item.release, dir: item.dir })
  }

  async pause (infoHash) {
    await this.#close(infoHash)
    if (this.library.get(infoHash)?.status === 'downloading') {
      await this.library.upsert(infoHash, { status: 'paused' })
    }
    this.emit('change')
  }

  /** Libère un torrent pour qu'un autre client (la watchparty) le prenne en charge */
  async detach (infoHash) {
    if (!this.active.has(infoHash)) return
    await this.pause(infoHash)
  }

  async remove (infoHash, deleteFiles) {
    await this.#close(infoHash)
    await this.library.remove(infoHash, deleteFiles)
    this.emit('change')
  }

  async #close (infoHash) {
    const entry = this.active.get(infoHash)
    if (!entry) return
    this.active.delete(infoHash)
    await destroyAsync(entry.torrent)
  }

  async #fail (infoHash, e) {
    console.log('[downloads] erreur', infoHash, e?.message)
    await this.#close(infoHash)
    await this.library.upsert(infoHash, { status: 'error', error: e?.message ?? String(e) }).catch(() => {})
    this.emit('change')
  }

  #ensureTimer () {
    if (this.timer) return
    this.timer = setInterval(() => this.#tick(), 1000)
  }

  async #tick () {
    if (!this.active.size) {
      clearInterval(this.timer)
      this.timer = null
      return
    }
    for (const [infoHash, entry] of this.active) {
      if (entry.file && entry.file.progress >= 1 && !entry.completing) {
        entry.completing = true
        await this.library.upsert(infoHash, { status: 'done', completedAt: Date.now(), error: null })
        if (!this.settings.get().prefs.seedAfterDownload) await this.#close(infoHash)
        this.emit('completed', infoHash)
      }
    }
    this.emit('change')
  }

  /** État en direct des téléchargements (pour l'interface) */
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

  /** Relance au démarrage ce qui était en cours à la fermeture */
  async resumeInterrupted (hashes) {
    for (const h of hashes) await this.resume(h).catch((e) => console.log('[downloads] reprise', h, e.message))
  }

  async destroy () {
    clearInterval(this.timer)
    for (const h of [...this.active.keys()]) await this.#close(h)
    if (this.client) await destroyAsync(this.client)
  }
}
