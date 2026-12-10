/**
 * @file Sources configured by the user: detection, search on every source in parallel,
 * deduplication, and resolution of the final link.
 *
 * The interface never sees URLs: it only handles opaque result ids.
 */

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

/**
 * Rejects if a promise takes too long.
 *
 * @template T
 * @param {Promise<T>} promise Work to wait for.
 * @param {number} ms Time limit in milliseconds.
 * @param {string} label Source name, for the error message.
 * @returns {Promise<T>} Result of the promise.
 */
function withTimeout (promise, ms, label) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(t('err.sourceTimeout', { name: label }))), ms) })
  ])
}

/**
 * @param {string} url Address to check.
 * @param {string} origin Address of the source.
 * @returns {boolean} True if both are on the same site (subdomains and `www.` included).
 */
const sameSite = (url, origin) => {
  try {
    const a = new URL(url).hostname.replace(/^www\./, '')
    const b = new URL(origin).hostname.replace(/^www\./, '')
    return a === b || a.endsWith('.' + b) || b.endsWith('.' + a)
  } catch {
    return false
  }
}

/** Searches the configured sources and resolves the chosen result into a magnet or a .torrent. */
export class SourceManager {
  /**
   * @param {import('../services/settings.js').Settings} settings Settings holding the sources.
   */
  constructor (settings) {
    this.settings = settings
    this.results = new Map() // id -> full result (with URLs)
  }

  // ---------- Configuration ----------

  /**
   * Detects how to search a site (Torznab, search page, RSS...).
   *
   * @param {string} input Address typed by the user.
   * @param {{ apiKey?: string }} [opts] API key, for Torznab endpoints.
   * @returns {Promise<object>} Detected source definition (see `detectSource`).
   */
  async detect (input, { apiKey } = {}) {
    console.log('[detect] analyzing', input)
    return detectSource(input, {
      fetchPage,
      torznabCaps: async (url) => {
        const { html } = await fetchText(torznab.capsUrl(url, apiKey), { timeout: 10000 })
        return torznab.isCapsXml(html)
      },
      log: (m) => console.log('[detect]', m)
    })
  }

  /**
   * Quick test of a saved source: searches "matrix".
   *
   * @param {string} id Source id.
   * @returns {Promise<{ count: number, sample: string[], indexers?: number }>} Number of results and a few names.
   * @throws {Error} If the source does not exist or fails.
   */
  async test (id) {
    const s = this.settings.get().sources.find((x) => x.id === id)
    if (!s) throw new Error(t('err.sourceNotFound'))
    if (s.type === 'prowlarr') {
      const indexers = await this.#prowlarr(s.url, s.apiKey).indexers()
      this.settings.updateSource(s.id, { indexerCount: indexers.length })
      if (!indexers.length) return { count: 0, sample: [], indexers: 0 }
    }
    const { results } = await this.#searchOne(s, { query: 'matrix', text: 'matrix', kind: 'movie' })
    return { count: results.length, sample: results.slice(0, 3).map((r) => r.name) }
  }

  // ---------- Search ----------

  /**
   * @param {string} url Base address of Prowlarr.
   * @param {string} apiKey API key.
   * @returns {object} Prowlarr client (see `prowlarr.client`).
   */
  #prowlarr (url, apiKey) {
    return prowlarr.client(url, apiKey, (u, headers) => fetchJson(u, { headers, timeout: 60000 }))
  }

  /**
   * Connects Prowlarr: without a key, the configuration of the local instance is read.
   * Checks access, counts the indexers and saves the source.
   *
   * @param {{ url?: string, apiKey?: string }} [opts] Address and key typed by the user, both optional.
   * @returns {Promise<{ source: { id: string, url: string }, indexers: Array<{ id: number, name: string }> }>}
   * @throws {Error} With `code = 'NOT_FOUND'` if no local instance is found, or a readable message.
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

  /**
   * Searches one source.
   *
   * @param {object} s Saved source.
   * @param {{ query: string, text: string, imdbId?: string|null, kind: 'movie'|'tv', season?: number|null, episode?: number|null }} search
   *   Title, full search text (title with `S01E02` for a series), IMDb id when known, and for a series the season and episode.
   * @returns {Promise<{ results: object[], strategy?: string }>} Raw results, with URLs.
   */
  async #searchOne (s, { query, text, imdbId, kind, season, episode }) {
    if (s.type === 'prowlarr') {
      return { results: await this.#prowlarr(s.url, s.apiKey).search(text, kind) }
    }
    if (s.type === 'torznab') {
      const run = async (params) => {
        const { html } = await fetchText(torznab.searchUrl(s.url, s.apiKey, { kind, ...params }), { timeout: 25000 })
        return torznab.parseResults(html)
      }
      if (kind === 'tv') {
        // TV search with season and episode, then plain text if the indexer ignores them
        let results = await run({ query, season, episode }).catch(() => [])
        if (!results.length) results = await run({ query: text })
        return { results }
      }
      let results = imdbId ? await run({ imdbId }).catch(() => []) : []
      if (!results.length) results = await run({ query })
      return { results }
    }
    // HTML site: the full text, e.g. "Title S01E02"
    const url = fillTemplate(s.searchUrl, text)
    const page = await fetchPage(url, { render: s.render })
    const out = scrapeResults(page.html, page.finalUrl || url, { query: text })
    if (out.strategy === 'links') return { results: await this.#expandDetails(s, out.results.slice(0, 6), text), strategy: 'links' }
    return out
  }

  /**
   * Site with detail pages: the torrents are on the page of each movie, so the first
   * pages are opened (3 at a time, same site only).
   *
   * @param {object} s Saved source.
   * @param {object[]} links Links to detail pages found on the results page.
   * @param {string} query Search text, used to name releases that lack the movie title.
   * @returns {Promise<object[]>} Results found on the detail pages.
   */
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
              // "1080p BluRay" alone does not say which movie it is: prefix it with the page's title
              const norm = normalizeTitle(r.name)
              const name = words.every((w) => norm.includes(w)) ? r.name : `${link.name} ${r.name}`
              out.push({ ...r, name, detailUrl: r.detailUrl ?? link.detailUrl })
            }
          } else {
            const found = scrapeDetail(page.html, page.finalUrl || link.detailUrl)
            if (found) out.push({ ...link, ...found, needsDetail: false })
          }
        } catch (e) {
          console.log('[sources] detail page', link.detailUrl, e.message)
        }
      }
    }
    await Promise.all([worker(), worker(), worker()])
    return out
  }

  /**
   * Searches every enabled source, merges duplicates and keeps the full results in memory.
   *
   * @param {{ query: string, imdbId?: string|null, kind?: 'movie'|'tv', season?: number|null, episode?: number|null }} search
   *   Text, IMDb id when known; for a series, the season and the episode (none for a season pack).
   * @returns {Promise<{ results: object[], errors: Array<{ source: string, message: string }>, noSources?: boolean }>}
   *   Results without any URL (opaque `id`), and one error per failing source.
   */
  async search ({ query, imdbId, kind = 'movie', season = null, episode = null }) {
    const q = String(query ?? '').trim().slice(0, 200)
    if (!q) return { results: [], errors: [] }
    const sources = this.settings.get().sources.filter((s) => s.enabled)
    if (!sources.length) return { results: [], errors: [], noSources: true }

    // Series: "Title S01E02" for an episode, "Title S01" for a season pack
    const pad = (n) => String(n).padStart(2, '0')
    const text = kind === 'tv' && season ? `${q} S${pad(season)}${episode ? 'E' + pad(episode) : ''}` : q
    const search = { query: q, text, imdbId, kind, season, episode }
    const settled = await Promise.allSettled(
      sources.map((s) => withTimeout(this.#searchOne(s, search), s.render ? 60000 : 30000, s.name))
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

  /**
   * Internal data of a result (main process only).
   *
   * @param {string} id Result id.
   * @returns {object|null} Full result, with URLs.
   */
  get (id) {
    return this.results.get(id) ?? null
  }

  // ---------- Resolution of the final link ----------

  /**
   * Turns a result into something WebTorrent can open.
   *
   * @param {string} id Result id.
   * @returns {Promise<{ magnet: string }|{ torrent: Buffer }>} Clean magnet link or .torrent content.
   * @throws {Error} If the result expired or no link could be found.
   */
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

  /**
   * Downloads a .torrent, following redirections by hand (Prowlarr and Jackett sometimes
   * redirect to a magnet link).
   *
   * @param {string} url Download link.
   * @param {object} [source] Source the link comes from.
   * @returns {Promise<{ magnet: string }|{ torrent: Buffer }|null>} Link, file, or null if it is neither.
   * @throws {Error} If the link leaves the site of an HTML source or points to the local network.
   */
  async #download (url, source) {
    let current = url
    for (let i = 0; i < 5; i++) {
      if (source?.type === 'html' && !sameSite(current, source.url)) throw new Error(t('err.offsiteLink'))
      // The link comes from a site: it may point to the source's server (a local Prowlarr,
      // for example) or a public address, but never another device on the local network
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
      // A .torrent is a bencoded dictionary: it starts with "d"
      if (res.body[0] === 0x64) return { torrent: res.body }
      return null
    }
    return null
  }
}
