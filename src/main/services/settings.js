// Réglages de l'application : userData/settings.json, écriture atomique.
// Les secrets (clé TMDB, clés API Torznab) sont chiffrés par le système (safeStorage)
// quand c'est disponible, et ne sont jamais renvoyés à l'interface.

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

function defaults () {
  return {
    version: 1,
    onboarded: false,
    downloadDir: path.join(app.getPath('videos'), 'WatchParty'),
    sources: [],
    ui: { language: 'en' },
    tmdb: { apiKey: '', language: 'en-US' },
    prefs: { audioLang: 'en', maxResolution: 'auto', maxSizeGB: 0, seedAfterDownload: false },
    party: { nickname: '' }
  }
}

// --- chiffrement des secrets ---

function seal (value) {
  if (!value) return ''
  if (safeStorage.isEncryptionAvailable()) {
    return { enc: safeStorage.encryptString(value).toString('base64') }
  }
  return value
}

function unseal (value) {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (value.enc && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(value.enc, 'base64'))
    } catch {
      return ''
    }
  }
  return ''
}

// --- validation ---

const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '')

function cleanSource (s) {
  const type = ['torznab', 'prowlarr'].includes(s.type) ? s.type : 'html'
  const keyed = type !== 'html'
  const url = new URL(type === 'html' ? s.searchUrl.replace(/\{q\}/g, 'QQ') : s.url) // lève si invalide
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

export class Settings extends EventEmitter {
  constructor () {
    super()
    this.file = path.join(app.getPath('userData'), 'settings.json')
    this.data = defaults()
  }

  load () {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const d = defaults()
      this.data = {
        ...d,
        ...raw,
        ui: { ...d.ui, ...raw.ui },
        tmdb: { ...d.tmdb, ...raw.tmdb, apiKey: unseal(raw.tmdb?.apiKey) },
        prefs: { ...d.prefs, ...raw.prefs },
        party: { ...d.party, ...raw.party },
        sources: (raw.sources ?? []).map((s) => ({ ...s, apiKey: unseal(s.apiKey) }))
      }
    } catch (e) {
      if (e.code !== 'ENOENT') console.log('[settings] lecture impossible, valeurs par défaut :', e.message)
    }
    return this
  }

  #save () {
    const disk = {
      ...this.data,
      tmdb: { ...this.data.tmdb, apiKey: seal(this.data.tmdb.apiKey) },
      sources: this.data.sources.map((s) => (s.type !== 'html' ? { ...s, apiKey: seal(s.apiKey) } : s))
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2))
    fs.renameSync(tmp, this.file)
    this.emit('change', this.data)
  }

  /** Réglages complets, secrets compris (processus principal uniquement) */
  get () {
    return this.data
  }

  /** Vue pour l'interface : sans aucun secret */
  publicView () {
    const d = this.data
    return {
      onboarded: d.onboarded,
      downloadDir: d.downloadDir,
      ui: { ...d.ui },
      tmdb: { language: d.tmdb.language, hasKey: !!d.tmdb.apiKey },
      prefs: { ...d.prefs },
      party: { ...d.party },
      sources: d.sources.map(({ apiKey, ...s }) => ({ ...s, hasApiKey: !!apiKey }))
    }
  }

  /** Mise à jour partielle et validée depuis l'interface */
  update (patch = {}) {
    const d = this.data
    if (typeof patch.onboarded === 'boolean') d.onboarded = patch.onboarded
    if (patch.ui && isLanguage(patch.ui.language) && patch.ui.language !== d.ui.language) {
      d.ui.language = patch.ui.language
      const l = LANGUAGES.find((x) => x.code === patch.ui.language)
      // la langue des fiches TMDB suit celle de l'app (modifiable ensuite dans les options)
      if (!patch.tmdb?.language) d.tmdb.language = l.tmdb
      // pendant le premier lancement, la langue audio préférée suit aussi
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
    }
    if (patch.party && typeof patch.party.nickname === 'string') {
      d.party.nickname = patch.party.nickname.trim().slice(0, 24)
    }
    this.#save()
    return this.publicView()
  }

  setDownloadDir (dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error(t('err.invalidFolder'))
    this.data.downloadDir = dir
    this.#save()
  }

  addSource (def) {
    const s = cleanSource(def)
    const dup = this.data.sources.find((x) => (x.searchUrl ?? x.url) === (s.searchUrl ?? s.url))
    if (dup) throw new Error(t('err.duplicateSource', { name: dup.name }))
    this.data.sources.push(s)
    this.#save()
    return s
  }

  updateSource (id, patch = {}) {
    const s = this.data.sources.find((x) => x.id === id)
    if (!s) throw new Error(t('err.sourceNotFound'))
    if (typeof patch.enabled === 'boolean') s.enabled = patch.enabled
    if (typeof patch.name === 'string' && patch.name.trim()) s.name = patch.name.trim().slice(0, 80)
    if (s.type !== 'html' && typeof patch.apiKey === 'string' && patch.apiKey) s.apiKey = patch.apiKey.trim().slice(0, 200)
    if (s.type === 'prowlarr' && Number.isInteger(patch.indexerCount)) s.indexerCount = patch.indexerCount
    this.#save()
  }

  /** Ajoute la source Prowlarr, ou met à jour celle qui existe déjà */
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

  removeSource (id) {
    this.data.sources = this.data.sources.filter((x) => x.id !== id)
    this.#save()
  }
}
