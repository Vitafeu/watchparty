/**
 * @file Application settings, stored in `userData/settings.json` with atomic writes.
 *
 * Secrets (TMDB key, Torznab and Prowlarr API keys) are encrypted by the operating
 * system (safeStorage) when available, and are never sent to the interface.
 */

import { app, safeStorage } from 'electron'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { LANGUAGES, isLanguage } from '../../shared/i18n/index.js'
import { t } from '../i18n.js'

const LANGS = new Set(['fr', 'en', 'orig', 'any'])
const MAX_RES = new Set(['auto', '2160', '1080', '720'])
const TMDB_LANGS = new Set(['fr-FR', 'fr-CA', 'en-US', 'en-GB', 'de-DE', 'it-IT', 'es-ES'])

/**
 * Settings of a fresh installation.
 *
 * @returns {object} Default settings.
 */
function defaults () {
  return {
    version: 1,
    onboarded: false,
    downloadDir: path.join(app.getPath('videos'), 'WatchParty'),
    sources: [],
    ui: { language: 'en' },
    tmdb: { apiKey: '', language: 'en-US' },
    prefs: { audioLang: 'en', maxResolution: 'auto', maxSizeGB: 0, seedAfterDownload: false, fullscreen: true, discord: false, discordTitle: true },
    party: { nickname: '' },
    favorites: []
  }
}

/** Most favorites kept (the oldest go first). */
const MAX_FAVORITES = 500

/**
 * One favorite movie or series, with only what a poster needs.
 *
 * @param {*} f Raw favorite.
 * @returns {object|null} `{ id, mediaType, title, year, posterPath, backdropPath, rating, addedAt }`, or null if invalid.
 */
function cleanFavorite (f) {
  if (!f || !Number.isInteger(f.id) || f.id <= 0 || typeof f.title !== 'string' || !f.title.trim()) return null
  const p = (v) => (typeof v === 'string' && /^\/[\w.-]{1,100}$/.test(v) ? v : null)
  return {
    id: f.id,
    mediaType: f.mediaType === 'tv' ? 'tv' : 'movie',
    title: f.title.slice(0, 200),
    year: Number.isInteger(f.year) ? f.year : null,
    posterPath: p(f.posterPath),
    backdropPath: p(f.backdropPath),
    rating: typeof f.rating === 'number' && Number.isFinite(f.rating) ? f.rating : null,
    addedAt: Number.isFinite(f.addedAt) ? f.addedAt : Date.now()
  }
}

/**
 * @param {*} list Raw list.
 * @returns {object[]} Valid favorites, without duplicates, newest first.
 */
function cleanFavorites (list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const f = cleanFavorite(raw)
    if (!f || seen.has(f.mediaType + f.id)) continue
    seen.add(f.mediaType + f.id)
    out.push(f)
  }
  return out.sort((a, b) => b.addedAt - a.addedAt).slice(0, MAX_FAVORITES)
}

// --- Secret encryption ---

let encryption = null // Promise<boolean>: whether the system can encrypt (asked once)

/** @returns {Promise<boolean>} True if the system keychain can encrypt secrets. */
function canEncrypt () {
  encryption ??= safeStorage.isAsyncEncryptionAvailable().catch(() => false)
  return encryption
}

/**
 * Encrypts a secret for storage on disk.
 *
 * @param {string} value Secret in clear text.
 * @returns {Promise<string|{ enc: string }>} Encrypted value (base64), or the clear text if the
 *   system offers no encryption, or `''` for an empty value.
 */
async function seal (value) {
  if (!value) return ''
  if (await canEncrypt()) {
    return { enc: (await safeStorage.encryptStringAsync(value)).toString('base64') }
  }
  return value
}

/**
 * Decrypts a secret read from disk.
 *
 * @param {string|{ enc: string }} value Value written by {@link seal}.
 * @returns {Promise<{ value: string, reseal: boolean }>} Secret in clear text (`''` if it cannot be
 *   decrypted), and whether it should be encrypted again (the system rotated its key).
 */
async function unseal (value) {
  if (!value) return { value: '', reseal: false }
  if (typeof value === 'string') return { value, reseal: false }
  if (value.enc && (await canEncrypt())) {
    try {
      const r = await safeStorage.decryptStringAsync(Buffer.from(value.enc, 'base64'))
      return { value: r.result, reseal: !!r.shouldReEncrypt }
    } catch {
      return { value: '', reseal: false }
    }
  }
  return { value: '', reseal: false }
}

// --- Validation ---

/**
 * @param {*} v Any value.
 * @param {number} [max=500] Maximum length.
 * @returns {string} The value if it is a string (truncated), otherwise `''`.
 */
const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '')

/**
 * Validates and normalizes a source definition.
 *
 * @param {object} s Source as entered or detected (`type`, `name`, `url`, `searchUrl`, `apiKey`...).
 * @returns {object} Clean source, ready to be saved.
 * @throws {Error} If the address is invalid or not http(s).
 */
function cleanSource (s) {
  const type = ['torznab', 'prowlarr'].includes(s.type) ? s.type : 'html'
  const keyed = type !== 'html'
  const url = new URL(type === 'html' ? s.searchUrl.replace(/\{q\}/g, 'QQ') : s.url) // throws if invalid
  if (!/^https?:$/.test(url.protocol)) throw new Error(t('err.invalidAddress'))
  return {
    id: str(s.id, 40) || crypto.randomUUID(),
    type,
    name: str(s.name, 80) || (type === 'prowlarr' ? 'Prowlarr' : url.hostname),
    enabled: s.enabled !== false,
    url: type === 'torznab' ? url.href : type === 'prowlarr' ? (url.origin + url.pathname).replace(/\/+$/, '') : url.origin,
    searchUrl: type === 'html' ? str(s.searchUrl, 1000) : undefined,
    render: type === 'html' ? !!s.render : undefined,
    strategy: type === 'html' && ['magnet', 'table', 'cards', 'links'].includes(s.strategy) ? s.strategy : undefined,
    apiKey: keyed ? s.apiKey ?? '' : undefined,
    indexerCount: type === 'prowlarr' && Number.isInteger(s.indexerCount) ? s.indexerCount : undefined,
    addedAt: s.addedAt || Date.now()
  }
}

/**
 * Application settings.
 *
 * @fires Settings#change After every save, with the full settings (secrets included).
 */
export class Settings extends EventEmitter {
  constructor () {
    super()
    this.file = path.join(app.getPath('userData'), 'settings.json')
    this.data = defaults()
    this.writing = Promise.resolve() // writes happen one after the other, in order
  }

  /**
   * Reads the settings from disk, merged over the defaults (after the app is ready: the
   * secrets are decrypted with the system keychain).
   *
   * @returns {Promise<this>} The instance, for chaining.
   */
  async load () {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const d = defaults()
      const tmdbKey = await unseal(raw.tmdb?.apiKey)
      const keys = await Promise.all((raw.sources ?? []).map((s) => unseal(s.apiKey)))
      this.data = {
        ...d,
        ...raw,
        ui: { ...d.ui, ...raw.ui },
        tmdb: { ...d.tmdb, ...raw.tmdb, apiKey: tmdbKey.value },
        prefs: { ...d.prefs, ...raw.prefs },
        party: { ...d.party, ...raw.party },
        favorites: cleanFavorites(raw.favorites),
        sources: (raw.sources ?? []).map((s, i) => ({ ...s, apiKey: keys[i].value }))
      }
      // The keychain changed its key: write the secrets again with the new one
      if (tmdbKey.reseal || keys.some((k) => k.reseal)) this.#save()
      console.log(`[settings] loaded | keychain encryption: ${(await canEncrypt()) ? 'yes' : 'no (secrets stored in clear text)'}`)
    } catch (e) {
      if (e.code !== 'ENOENT') console.log('[settings] cannot read the file, using defaults:', e.message)
    }
    return this
  }

  /** @returns {Promise<void>} Resolves once every pending write is on disk (before quitting). */
  flush () {
    return this.writing
  }

  /**
   * Emits `change` and writes the settings to disk (secrets encrypted). Writes are queued,
   * so the file always ends with the latest state.
   */
  #save () {
    this.emit('change', this.data)
    this.writing = this.writing.then(() => this.#write()).catch((e) => console.log('[settings] cannot save:', e.message))
  }

  /** Writes the current settings, atomically. */
  async #write () {
    const data = this.data
    const disk = {
      ...data,
      tmdb: { ...data.tmdb, apiKey: await seal(data.tmdb.apiKey) },
      sources: await Promise.all(data.sources.map(async (s) => (s.type !== 'html' ? { ...s, apiKey: await seal(s.apiKey) } : s)))
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2))
    fs.renameSync(tmp, this.file)
  }

  /**
   * Full settings, secrets included (main process only).
   *
   * @returns {object} Live settings object; do not modify it directly.
   */
  get () {
    return this.data
  }

  /**
   * View for the interface, without any secret.
   *
   * @returns {object} Settings with `tmdb.hasKey` and `sources[].hasApiKey` instead of the keys.
   */
  publicView () {
    const d = this.data
    return {
      onboarded: d.onboarded,
      downloadDir: d.downloadDir,
      ui: { ...d.ui },
      tmdb: { language: d.tmdb.language, hasKey: !!d.tmdb.apiKey },
      prefs: { ...d.prefs },
      party: { ...d.party },
      favorites: d.favorites.map((f) => ({ ...f })),
      sources: d.sources.map(({ apiKey, ...s }) => ({ ...s, hasApiKey: !!apiKey }))
    }
  }

  /**
   * Partial update from the interface. Unknown or invalid values are ignored.
   *
   * @param {object} [patch] Fields to change (`onboarded`, `ui`, `tmdb`, `prefs`, `party`).
   * @returns {object} The new {@link Settings#publicView}.
   */
  update (patch = {}) {
    const d = this.data
    if (typeof patch.onboarded === 'boolean') d.onboarded = patch.onboarded
    if (patch.ui && isLanguage(patch.ui.language) && patch.ui.language !== d.ui.language) {
      d.ui.language = patch.ui.language
      const l = LANGUAGES.find((x) => x.code === patch.ui.language)
      // TMDB pages follow the app language (can be changed afterwards in the settings)
      if (!patch.tmdb?.language) d.tmdb.language = l.tmdb
      // During the first launch, the preferred audio language follows too
      if (!d.onboarded && !patch.prefs?.audioLang) d.prefs.audioLang = l.audio
    }
    if (patch.tmdb) {
      if (typeof patch.tmdb.apiKey === 'string') d.tmdb.apiKey = patch.tmdb.apiKey.trim().slice(0, 400)
      if (TMDB_LANGS.has(patch.tmdb.language)) d.tmdb.language = patch.tmdb.language
    }
    if (patch.prefs) {
      const p = patch.prefs
      if (LANGS.has(p.audioLang)) d.prefs.audioLang = p.audioLang
      if (MAX_RES.has(String(p.maxResolution))) d.prefs.maxResolution = String(p.maxResolution)
      if (Number.isFinite(p.maxSizeGB) && p.maxSizeGB >= 0 && p.maxSizeGB <= 500) d.prefs.maxSizeGB = p.maxSizeGB
      if (typeof p.seedAfterDownload === 'boolean') d.prefs.seedAfterDownload = p.seedAfterDownload
      if (typeof p.fullscreen === 'boolean') d.prefs.fullscreen = p.fullscreen
      if (typeof p.discord === 'boolean') d.prefs.discord = p.discord
      if (typeof p.discordTitle === 'boolean') d.prefs.discordTitle = p.discordTitle
    }
    if (patch.party && typeof patch.party.nickname === 'string') {
      d.party.nickname = patch.party.nickname.trim().slice(0, 24)
    }
    this.#save()
    return this.publicView()
  }

  /**
   * Adds a movie or series to the favorites, or removes it if it is already there.
   *
   * @param {{ id: number, mediaType: string, title: string }} item Movie or series (poster fields).
   * @returns {object} The new {@link Settings#publicView}.
   */
  toggleFavorite (item) {
    const f = cleanFavorite({ ...item, addedAt: Date.now() })
    if (!f) return this.publicView()
    const list = this.data.favorites
    const i = list.findIndex((x) => x.id === f.id && x.mediaType === f.mediaType)
    if (i >= 0) list.splice(i, 1)
    else this.data.favorites = cleanFavorites([f, ...list])
    this.#save()
    return this.publicView()
  }

  /**
   * Changes the movies folder.
   *
   * @param {string} dir Absolute path chosen in the system dialog.
   * @throws {Error} If the path is not absolute.
   */
  setDownloadDir (dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error(t('err.invalidFolder'))
    this.data.downloadDir = dir
    this.#save()
  }

  /**
   * Adds a source.
   *
   * @param {object} def Source definition (see {@link cleanSource}).
   * @returns {object} The saved source.
   * @throws {Error} If it is invalid or already exists.
   */
  addSource (def) {
    const s = cleanSource(def)
    const dup = this.data.sources.find((x) => (x.searchUrl ?? x.url) === (s.searchUrl ?? s.url))
    if (dup) throw new Error(t('err.duplicateSource', { name: dup.name }))
    this.data.sources.push(s)
    this.#save()
    return s
  }

  /**
   * Updates a source: enabled state, name, API key, indexer count.
   *
   * @param {string} id Source id.
   * @param {object} [patch] Fields to change.
   * @throws {Error} If the source does not exist.
   */
  updateSource (id, patch = {}) {
    const s = this.data.sources.find((x) => x.id === id)
    if (!s) throw new Error(t('err.sourceNotFound'))
    if (typeof patch.enabled === 'boolean') s.enabled = patch.enabled
    if (typeof patch.name === 'string' && patch.name.trim()) s.name = patch.name.trim().slice(0, 80)
    if (s.type !== 'html' && typeof patch.apiKey === 'string' && patch.apiKey) s.apiKey = patch.apiKey.trim().slice(0, 200)
    if (s.type === 'prowlarr' && Number.isInteger(patch.indexerCount)) s.indexerCount = patch.indexerCount
    this.#save()
  }

  /**
   * Adds the Prowlarr source, or updates the existing one (there is only ever one).
   *
   * @param {{ url: string, apiKey: string, indexerCount: number }} info Connection details.
   * @returns {object} The saved source.
   */
  upsertProwlarr ({ url, apiKey, indexerCount }) {
    const existing = this.data.sources.find((x) => x.type === 'prowlarr')
    if (existing) {
      Object.assign(existing, cleanSource({ ...existing, url, apiKey, indexerCount, enabled: true }))
      this.#save()
      return existing
    }
    const src = cleanSource({ type: 'prowlarr', name: 'Prowlarr', url, apiKey, indexerCount })
    this.data.sources.unshift(src)
    this.#save()
    return src
  }

  /**
   * Removes a source.
   *
   * @param {string} id Source id.
   */
  removeSource (id) {
    this.data.sources = this.data.sources.filter((x) => x.id !== id)
    this.#save()
  }
}
