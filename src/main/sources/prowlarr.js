/**
 * @file Direct integration with Prowlarr.
 *
 * Detects the local instance automatically (API key read from its configuration file)
 * and searches all the indexers configured in Prowlarr at once, as a single source for
 * WatchParty. Indexers are managed in Prowlarr's own interface.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_URL = 'http://localhost:9696'

/**
 * Usual locations of Prowlarr's `config.xml`.
 *
 * @returns {string[]} Paths to try, for the current platform.
 */
export function configPaths () {
  if (process.platform === 'win32') {
    return [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Prowlarr', 'config.xml')]
  }
  const home = os.homedir()
  return [
    path.join(home, '.config', 'Prowlarr', 'config.xml'),
    path.join(home, '.config', 'prowlarr', 'config.xml'), // container volume (see README)
    '/var/lib/prowlarr/config.xml'
  ]
}

/**
 * @param {string} xml XML document.
 * @param {string} name Element name.
 * @returns {string} Text of the first such element, or `''`.
 */
const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`, 'i').exec(xml)
  return m ? m[1].trim() : ''
}

/**
 * Reads the address and API key from Prowlarr's `config.xml` (pure function).
 *
 * @param {string} xml Content of `config.xml`.
 * @returns {{ apiKey: string, url: string }|null} Connection details, or null without a valid key.
 */
export function parseConfigXml (xml) {
  const apiKey = tag(xml, 'ApiKey')
  if (!/^[A-Za-z0-9]{16,64}$/.test(apiKey)) return null
  const port = parseInt(tag(xml, 'Port'), 10) || 9696
  let base = tag(xml, 'UrlBase').replace(/\/+$/, '')
  if (base && !base.startsWith('/')) base = '/' + base
  return { apiKey, url: `http://localhost:${port}${base}` }
}

/**
 * Looks for a local Prowlarr installation.
 *
 * @returns {Promise<{ apiKey: string, url: string, configPath: string }|null>} First configuration found, or null.
 */
export async function findLocalConfig () {
  for (const p of configPaths()) {
    try {
      const cfg = parseConfigXml(await fs.readFile(p, 'utf8'))
      if (cfg) return { ...cfg, configPath: p }
    } catch {}
  }
  return null
}

/**
 * Normalizes the address typed by the user, e.g. `http://localhost:9696` without a trailing slash.
 *
 * @param {string} [url] Address; the default address when empty.
 * @returns {string} Base address of the instance.
 * @throws {TypeError} If the address is invalid.
 */
export function normalizeBase (url) {
  let s = String(url ?? '').trim() || DEFAULT_URL
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  const u = new URL(s)
  return (u.origin + u.pathname).replace(/\/+$/, '')
}

/**
 * @param {Array<number|{ id: number }>} [cats] Categories of a result.
 * @param {'movie'|'tv'} [kind='movie'] What is searched.
 * @returns {boolean} True for movies (2000-2999) or TV (5000-5999), or indexer-specific
 *   categories, or when unknown.
 */
const isWantedCat = (cats, kind = 'movie') =>
  !Array.isArray(cats) || !cats.length || cats.some((c) => {
    const id = typeof c === 'number' ? c : c?.id
    const base = kind === 'tv' ? 5000 : 2000
    return (id >= base && id < base + 1000) || id >= 100000 // indexer-specific categories
  })

/**
 * Converts the results of `/api/v1/search` into the standard format (pure function).
 * Usenet results and categories of the other kind are dropped.
 *
 * @param {*} json Response of the API.
 * @param {'movie'|'tv'} [kind='movie'] What was searched.
 * @returns {object[]} Results with a magnet link or a download link.
 */
export function mapResults (json, kind = 'movie') {
  if (!Array.isArray(json)) return []
  return json
    .filter((r) => r && r.protocol !== 'usenet' && typeof r.title === 'string' && isWantedCat(r.categories, kind))
    .map((r) => {
      const magnet = typeof r.magnetUrl === 'string' && r.magnetUrl.startsWith('magnet:') ? r.magnetUrl : null
      // Otherwise: Prowlarr's download link (returns the .torrent or redirects to a magnet)
      const link = [r.downloadUrl, r.magnetUrl].find((u) => typeof u === 'string' && /^https?:\/\//.test(u)) ?? null
      return {
        name: r.title.trim(),
        magnet,
        torrentUrl: magnet ? null : link,
        detailUrl: typeof r.infoUrl === 'string' ? r.infoUrl : null,
        seeders: Number.isInteger(r.seeders) ? r.seeders : null,
        leechers: Number.isInteger(r.leechers) ? r.leechers : null,
        size: Number(r.size) || 0,
        infoHash: typeof r.infoHash === 'string' && /^[0-9a-f]{40}$/i.test(r.infoHash) ? r.infoHash.toLowerCase() : null,
        indexer: typeof r.indexer === 'string' ? r.indexer : null
      }
    })
    .filter((r) => r.magnet || r.torrentUrl)
}

/**
 * Minimal client of the Prowlarr API.
 *
 * @param {string} base Base address of the instance.
 * @param {string} apiKey API key.
 * @param {(url: string, headers: Record<string, string>) => Promise<*>} get JSON getter, injected (net fetch in the app).
 * @returns {{ status: () => Promise<object>, indexers: () => Promise<Array<{ id: number, name: string }>>, search: (query: string, kind?: 'movie'|'tv') => Promise<object[]> }} Client.
 */
export function client (base, apiKey, get) {
  const call = (p, params = {}) => {
    const u = new URL(base + '/api/v1' + p)
    for (const [k, v] of Object.entries(params)) {
      for (const x of [].concat(v)) u.searchParams.append(k, String(x))
    }
    return get(u.href, { 'X-Api-Key': apiKey })
  }
  return {
    status: () => call('/system/status'),
    async indexers () {
      const list = await call('/indexer')
      return (Array.isArray(list) ? list : []).filter((i) => i.enable && i.protocol !== 'usenet').map((i) => ({ id: i.id, name: i.name }))
    },
    async search (query, kind = 'movie') {
      const categories = kind === 'tv' ? 5000 : 2000
      return mapResults(await call('/search', { query, type: 'search', categories, limit: 100 }), kind)
    }
  }
}
