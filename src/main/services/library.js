// Librairie des films téléchargés (ou en cours).
// - index rapide : userData/library.json
// - à côté des fichiers : <dossier>/.watchparty/<infohash>/meta.json + source.torrent
//   (titre, affiche, lien magnet, release...). C'est ce qui permet de relancer une
//   watchparty sur un film déjà téléchargé, et de retrouver la librairie si l'index est perdu.

import { app } from 'electron'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { parseRelease } from '../media/release.js'
import { t } from '../i18n.js'

const HASH_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
const META_DIR = '.watchparty'

function inside (parent, child) {
  const rel = path.relative(parent, child)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Garde uniquement des métadonnées propres (elles peuvent venir d'un autre membre de la room) */
export function cleanMeta (m = {}) {
  const s = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
  const img = (p) => (typeof p === 'string' && /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(p) ? p : null)
  return {
    mediaType: 'movie',
    tmdbId: Number.isInteger(m.tmdbId) && m.tmdbId > 0 ? m.tmdbId : null,
    title: s(m.title, 200) || t('library.untitled'),
    originalTitle: s(m.originalTitle, 200),
    year: Number.isInteger(m.year) && m.year > 1880 && m.year < 2100 ? m.year : null,
    overview: s(m.overview, 2000),
    posterPath: img(m.posterPath),
    backdropPath: img(m.backdropPath),
    rating: typeof m.rating === 'number' && m.rating >= 0 && m.rating <= 10 ? m.rating : null
  }
}

const STATUSES = new Set(['downloading', 'paused', 'done', 'error'])
const relPath = (v) => (typeof v === 'string' && v.length < 4096 && !path.isAbsolute(v) ? v : null)

/**
 * Fiche lue dans le dossier des films (.watchparty/<hash>/meta.json) : ce dossier peut
 * venir d'ailleurs (disque externe, dossier partagé), on ne garde que des champs propres.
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
    error: typeof raw.error === 'string' ? raw.error.slice(0, 500) : null
  }
}

export class Library extends EventEmitter {
  constructor (settings) {
    super()
    this.settings = settings
    this.file = path.join(app.getPath('userData'), 'library.json')
    this.items = new Map()
    this.saveTimer = null
  }

  async init () {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file, 'utf8'))
      for (const it of raw.items ?? []) if (HASH_RE.test(it.infoHash)) this.items.set(it.infoHash, it)
    } catch {}
    await this.scan(this.settings.get().downloadDir)
    // téléchargements interrompus par la fermeture de l'app : relancés par le DownloadManager
    this.interrupted = []
    for (const it of this.items.values()) {
      if (it.status === 'downloading') {
        it.status = 'paused'
        this.interrupted.push(it.infoHash)
      }
    }
    this.#saveSoon()
  }

  /** Récupère les films présents dans un dossier (après réinstallation, changement de dossier...) */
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

  #saveSoon () {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.#save().catch((e) => console.log('[library]', e.message)), 300)
    this.emit('change')
  }

  async #save () {
    const tmp = this.file + '.tmp'
    await fsp.writeFile(tmp, JSON.stringify({ version: 1, items: [...this.items.values()] }, null, 2))
    await fsp.rename(tmp, this.file)
  }

  #sidecarDir (item) {
    return path.join(item.dir, META_DIR, item.infoHash)
  }

  async #writeSidecar (item) {
    const dir = this.#sidecarDir(item)
    await fsp.mkdir(dir, { recursive: true })
    const { dir: _d, ...portable } = item
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(portable, null, 2))
  }

  get (infoHash) {
    return this.items.get(infoHash) ?? null
  }

  /** Crée ou met à jour un film ; écrit aussi le meta.json à côté des fichiers */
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
      meta: patch.meta ? cleanMeta(patch.meta) : prev?.meta ?? cleanMeta({})
    }
    this.items.set(infoHash, item)
    this.#saveSoon()
    await this.#writeSidecar(item).catch((e) => console.log('[library] meta.json :', e.message))
    return item
  }

  async saveTorrentFile (infoHash, buffer) {
    const item = this.items.get(infoHash)
    if (!item || !buffer?.length) return
    const dir = this.#sidecarDir(item)
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, 'source.torrent'), buffer)
  }

  async torrentFile (infoHash) {
    const item = this.items.get(infoHash)
    if (!item) return null
    try {
      return await fsp.readFile(path.join(this.#sidecarDir(item), 'source.torrent'))
    } catch {
      return null
    }
  }

  /** Chemin absolu du fichier vidéo, s'il existe */
  videoPath (infoHash) {
    const item = this.items.get(infoHash)
    if (!item?.filePath) return null
    const p = path.resolve(item.dir, item.filePath)
    if (!inside(item.dir, p)) return null
    return fs.existsSync(p) ? p : null
  }

  markPlayed (infoHash) {
    const item = this.items.get(infoHash)
    if (!item) return
    item.lastPlayedAt = Date.now()
    this.#saveSoon()
  }

  /** Vue pour l'interface (sans chemins absolus) */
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
        addedAt: it.addedAt,
        completedAt: it.completedAt ?? null,
        lastPlayedAt: it.lastPlayedAt ?? null,
        available: it.status === 'done' && !!this.videoPath(it.infoHash)
      }))
  }

  /**
   * Espace disque : taille réelle de chaque film (fichier vidéo sur le disque),
   * total utilisé, et espace libre / total du disque qui contient le dossier des films.
   */
  async diskUsage () {
    const items = {}
    let used = 0
    for (const it of this.items.values()) {
      if (!it.filePath) continue
      const p = path.resolve(it.dir, it.filePath)
      if (!inside(it.dir, p)) continue
      try {
        const st = await fsp.stat(p)
        // les fichiers en cours de téléchargement peuvent être creux : on compte les blocs réellement écrits si possible
        const size = st.blocks ? Math.min(st.size, st.blocks * 512) : st.size
        items[it.infoHash] = size
        used += size
      } catch {}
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
    // lettre du lecteur sous Windows (« D: ») ; pas de nom utile ailleurs
    const drive = process.platform === 'win32' ? path.parse(dir).root.replace(/\\$/, '') : null
    return { used, free, total, drive, items }
  }

  /** Supprime de la librairie, et du disque si demandé */
  async remove (infoHash, deleteFiles = false) {
    const item = this.items.get(infoHash)
    if (!item) return
    if (deleteFiles) await this.#deleteFiles(item)
    await fsp.rm(this.#sidecarDir(item), { recursive: true, force: true }).catch(() => {})
    this.items.delete(infoHash)
    this.#saveSoon()
  }

  /**
   * Supprime uniquement les fichiers du torrent, puis les dossiers devenus vides.
   * Jamais de suppression récursive d'un dossier entier : si l'utilisateur y a rangé
   * autre chose, ou si un dossier du même nom existait déjà, son contenu est conservé.
   */
  async #deleteFiles (item) {
    const root = item.rootName ? path.resolve(item.dir, item.rootName) : null
    if (!root || !inside(item.dir, root) || path.basename(root).startsWith('.')) return
    const files = Array.isArray(item.files) && item.files.length ? item.files : item.filePath ? [item.filePath] : []
    const dirs = new Set()
    for (const rel of files) {
      const p = path.resolve(item.dir, rel)
      if (p !== root && !inside(root, p)) continue
      await fsp.rm(p, { force: true }).catch((e) => console.log('[library] suppression', e.message))
      for (let d = path.dirname(p); inside(root, d) || d === root; d = path.dirname(d)) dirs.add(d)
    }
    // les plus profonds d'abord ; rmdir échoue (et on ignore) si le dossier n'est pas vide
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) await fsp.rmdir(d).catch(() => {})
  }

  /** Emplacement à montrer dans l'explorateur */
  revealPath (infoHash) {
    const item = this.items.get(infoHash)
    if (!item) return null
    return this.videoPath(infoHash) ?? (item.rootName ? path.resolve(item.dir, item.rootName) : item.dir)
  }
}
