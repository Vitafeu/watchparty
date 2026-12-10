// Gestion des sources configurées par l'utilisateur : détection, recherche
// sur toutes les sources en parallèle, dédoublonnage, résolution du lien final.
// L'interface ne voit jamais les URL : elle manipule des identifiants de résultat.

import crypto from 'node:crypto'
import { fetchPage, fetchText, fetchJson, request } from '../services/http.js'
import { detectSource, fillTemplate } from './html/detect.js'
import { scrapeResults, scrapeDetail } from './html/scrape.js'
import * as torznab from './torznab.js'
import * as prowlarr from './prowlarr.js'
import { infoHashFromMagnet, sanitizeMagnet } from './magnet.js'
import { resolvesToPrivate } from '../services/netguard.js'
import { parseRelease, normalizeTitle } from '../media/release.js'
import { t } from '../i18n.js'

const MAX_CACHE = 3000
const MAX_TORRENT = 5 * 1024 * 1024

function withTimeout (promise, ms, label) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(t('err.sourceTimeout', { name: label }))), ms) })
  ])
}

const sameSite = (url, origin) => {
  try {
    const a = new URL(url).hostname.replace(/^www\./, '')
    const b = new URL(origin).hostname.replace(/^www\./, '')
    return a === b || a.endsWith('.' + b) || b.endsWith('.' + a)
  } catch {
    return false
  }
}

export class SourceManager {
  constructor (settings) {
    this.settings = settings
    this.results = new Map() // id -> résultat complet (avec URLs)
  }

  // ---------- configuration ----------

  async detect (input, { apiKey } = {}) {
    console.log('[detect] analyse de', input)
    return detectSource(input, {
      fetchPage,
      torznabCaps: async (url) => {
        const { html } = await fetchText(torznab.capsUrl(url, apiKey), { timeout: 10000 })
        return torznab.isCapsXml(html)
      },
      log: (m) => console.log('[detect]', m)
    })
  }

  /** Test rapide d'une source enregistrée */
  async test (id) {
    const s = this.settings.get().sources.find((x) => x.id === id)
    if (!s) throw new Error(t('err.sourceNotFound'))
    if (s.type === 'prowlarr') {
      const indexers = await this.#prowlarr(s.url, s.apiKey).indexers()
      this.settings.updateSource(s.id, { indexerCount: indexers.length })
      if (!indexers.length) return { count: 0, sample: [], indexers: 0 }
    }
    const { results } = await this.#searchOne(s, { query: 'matrix' })
    return { count: results.length, sample: results.slice(0, 3).map((r) => r.name) }
  }

  // ---------- recherche ----------

  #prowlarr (url, apiKey) {
    return prowlarr.client(url, apiKey, (u, headers) => fetchJson(u, { headers, timeout: 60000 }))
  }

  /**
   * Connecte Prowlarr : sans clé, on lit la configuration de l'instance locale.
   * Vérifie l'accès, compte les indexeurs et enregistre la source.
   */
  async connectProwlarr ({ url, apiKey } = {}) {
    let base = url ? prowlarr.normalizeBase(url) : null
    let key = apiKey?.trim()
    if (!key) {
      const local = await prowlarr.findLocalConfig()
      if (!local) {
        const e = new Error(t('err.prowlarrNotFound'))
        e.code = 'NOT_FOUND'
        throw e
      }
      key = local.apiKey
      base = base ?? local.url
    }
    base = base ?? prowlarr.DEFAULT_URL
    const api = this.#prowlarr(base, key)
    try {
      await api.status()
    } catch (e) {
      if (/HTTP 401/.test(e.message)) throw new Error(t('err.prowlarrKey'))
      if (/CONNECTION_REFUSED|ECONNREFUSED|fetch failed/i.test(e.message)) {
        throw new Error(t('err.prowlarrDown', { url: base }))
      }
      throw new Error(t('err.prowlarrUnreachable', { url: base, error: e.message }))
    }
    const indexers = await api.indexers()
    const source = this.settings.upsertProwlarr({ url: base, apiKey: key, indexerCount: indexers.length })
    return { source: { id: source.id, url: base }, indexers }
  }

  async #searchOne (s, { query, imdbId }) {
    if (s.type === 'prowlarr') {
      return { results: await this.#prowlarr(s.url, s.apiKey).search(query) }
    }
    if (s.type === 'torznab') {
      const run = async (params) => {
        const { html } = await fetchText(torznab.searchUrl(s.url, s.apiKey, params), { timeout: 25000 })
        return torznab.parseResults(html)
      }
      let results = imdbId ? await run({ imdbId }).catch(() => []) : []
      if (!results.length) results = await run({ query })
      return { results }
    }
    const url = fillTemplate(s.searchUrl, query)
    const page = await fetchPage(url, { render: s.render })
    const out = scrapeResults(page.html, page.finalUrl || url, { query })
    if (out.strategy === 'links') return { results: await this.#expandDetails(s, out.results.slice(0, 6), query), strategy: 'links' }
    return out
  }

  // Site "à fiches" : les torrents sont sur la page de chaque film
  async #expandDetails (s, links, query) {
    const words = normalizeTitle(query).split(' ').filter((w) => w.length >= 3)
    const out = []
    const queue = [...links]
    const worker = async () => {
      while (queue.length) {
        const link = queue.shift()
        if (!sameSite(link.detailUrl, s.url)) continue
        try {
          const page = await fetchPage(link.detailUrl, { render: s.render })
          const { results } = scrapeResults(page.html, page.finalUrl || link.detailUrl)
          if (results.length) {
            for (const r of results) {
              // "1080p BluRay" tout seul ne dit pas quel film c'est : on préfixe avec le titre de la fiche
              const norm = normalizeTitle(r.name)
              const name = words.every((w) => norm.includes(w)) ? r.name : `${link.name} ${r.name}`
              out.push({ ...r, name, detailUrl: r.detailUrl ?? link.detailUrl })
            }
          } else {
            const found = scrapeDetail(page.html, page.finalUrl || link.detailUrl)
            if (found) out.push({ ...link, ...found, needsDetail: false })
          }
        } catch (e) {
          console.log('[sources] fiche', link.detailUrl, e.message)
        }
      }
    }
    await Promise.all([worker(), worker(), worker()])
    return out
  }

  /**
   * Cherche sur toutes les sources actives.
   * @returns {{ results, errors }} results sans aucune URL (identifiant opaque)
   */
  async search ({ query, imdbId }) {
    const q = String(query ?? '').trim().slice(0, 200)
    if (!q) return { results: [], errors: [] }
    const sources = this.settings.get().sources.filter((s) => s.enabled)
    if (!sources.length) return { results: [], errors: [], noSources: true }

    const settled = await Promise.allSettled(
      sources.map((s) => withTimeout(this.#searchOne(s, { query: q, imdbId }), s.render ? 60000 : 30000, s.name))
    )

    const errors = []
    const merged = new Map()
    settled.forEach((r, i) => {
      const s = sources[i]
      if (r.status === 'rejected') {
        errors.push({ source: s.name, message: r.reason?.message ?? String(r.reason) })
        return
      }
      for (const raw of r.value.results) {
        const infoHash = raw.infoHash || infoHashFromMagnet(raw.magnet)
        const key = infoHash || `${normalizeTitle(raw.name)}|${Math.round((raw.size || 0) / 1e7)}`
        const prev = merged.get(key)
        if (prev && (prev.seeders ?? -1) >= (raw.seeders ?? -1)) {
          const label = raw.indexer ? `${raw.indexer} (${s.name})` : s.name
          if (!prev.sources.includes(label)) prev.sources.push(label)
          continue
        }
        const label = raw.indexer ? `${raw.indexer} (${s.name})` : s.name
        merged.set(key, {
          ...raw,
          infoHash,
          sourceId: s.id,
          sources: prev ? [...new Set([label, ...prev.sources])] : [label]
        })
      }
    })

    const results = [...merged.values()].map((r) => {
      const id = crypto.randomUUID()
      this.results.set(id, r)
      if (this.results.size > MAX_CACHE) this.results.delete(this.results.keys().next().value)
      return {
        id,
        name: r.name,
        size: r.size || 0,
        seeders: r.seeders,
        leechers: r.leechers,
        sourceName: r.sources.join(', '),
        infoHash: r.infoHash ?? null,
        parsed: parseRelease(r.name)
      }
    })
    return { results, errors }
  }

  /** Infos internes d'un résultat (main uniquement) */
  get (id) {
    return this.results.get(id) ?? null
  }

  // ---------- résolution du lien final ----------

  /** -> { magnet } ou { torrent: Buffer } */
  async resolve (id) {
    const r = this.results.get(id)
    if (!r) throw new Error(t('err.resultExpired'))
    const source = this.settings.get().sources.find((s) => s.id === r.sourceId)
    if (r.magnet) {
      const magnet = sanitizeMagnet(r.magnet)
      if (magnet) return { magnet }
    }

    if (r.torrentUrl) {
      const got = await this.#download(r.torrentUrl, source)
      if (got) return got
    }
    if (r.detailUrl && source?.type === 'html') {
      if (!sameSite(r.detailUrl, source.url)) throw new Error(t('err.offsiteLink'))
      const page = await fetchPage(r.detailUrl, { render: source.render })
      const found = scrapeDetail(page.html, page.finalUrl || r.detailUrl)
      const magnet = found?.magnet ? sanitizeMagnet(found.magnet) : null
      if (magnet) {
        r.magnet = magnet
        return { magnet }
      }
      if (found?.torrentUrl) {
        const got = await this.#download(found.torrentUrl, source)
        if (got) return got
      }
    }
    throw new Error(t('err.resolveFailed'))
  }

  async #download (url, source) {
    // Prowlarr/Jackett redirigent parfois vers un lien magnet : on suit les redirections à la main
    let current = url
    for (let i = 0; i < 5; i++) {
      if (source?.type === 'html' && !sameSite(current, source.url)) throw new Error(t('err.offsiteLink'))
      // le lien vient d'un site : il peut viser le serveur de la source (Prowlarr en local par
      // exemple), ou une adresse publique, mais jamais un autre appareil du réseau local
      const host = new URL(current).hostname
      if (host !== (source ? new URL(source.url).hostname : null) && await resolvesToPrivate(host)) {
        throw new Error(t('err.localLink'))
      }
      const res = await request(current, { redirect: 'manual', maxBytes: MAX_TORRENT, timeout: 20000 })
      if (res.redirect) {
        if (res.redirect.startsWith('magnet:')) {
          const magnet = sanitizeMagnet(res.redirect)
          return magnet ? { magnet } : null
        }
        current = new URL(res.redirect, current).href
        continue
      }
      // un .torrent est un dictionnaire bencodé : il commence par "d"
      if (res.body[0] === 0x64) return { torrent: res.body }
      return null
    }
    return null
  }
}
