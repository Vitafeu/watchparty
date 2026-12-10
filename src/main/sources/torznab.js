/**
 * @file Torznab adapter: Prowlarr, Jackett and most compatible indexers.
 *
 * This is the most reliable way to plug in a site: Prowlarr and Jackett handle the
 * quirks of each site themselves.
 */

import { XMLParser } from 'fast-xml-parser'
import { t } from '../i18n.js'

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false })

/**
 * @param {string} base Address of the Torznab endpoint.
 * @param {Record<string, *>} params Query parameters; empty values are skipped.
 * @returns {string} Full address.
 */
function withParams (base, params) {
  const u = new URL(base)
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v))
  return u.href
}

/**
 * @param {*} x Value parsed from XML (missing, single or repeated element).
 * @returns {Array} Always an array.
 */
const asArray = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x])

/**
 * Does the endpoint answer like a Torznab server? (pure: takes the XML)
 *
 * @param {string} xml Response to `t=caps`.
 * @returns {boolean} True if it is a Torznab capabilities document.
 */
export function isCapsXml (xml) {
  try {
    const doc = parser.parse(xml)
    return !!doc?.caps
  } catch {
    return false
  }
}

/**
 * @param {string} url Torznab endpoint.
 * @param {string} [apiKey] API key.
 * @returns {string} Address of the capabilities request.
 */
export function capsUrl (url, apiKey) {
  return withParams(url, { t: 'caps', apikey: apiKey })
}

/**
 * Search address. Movies: by IMDb id when known (more precise), otherwise by text, in the
 * movies category (2000). Series: TV search by title with season and episode, in the TV
 * category (5000).
 *
 * @param {string} url Torznab endpoint.
 * @param {string} [apiKey] API key.
 * @param {{ query?: string, imdbId?: string|null, kind?: 'movie'|'tv', season?: number|null, episode?: number|null }} search
 *   Text or IMDb id (`tt1234567`); for a series, the season and episode.
 * @returns {string} Search address.
 */
export function searchUrl (url, apiKey, { query, imdbId, kind = 'movie', season = null, episode = null }) {
  if (kind === 'tv') {
    return withParams(url, { t: 'tvsearch', q: query, season, ep: episode, apikey: apiKey, cat: 5000 })
  }
  if (imdbId) {
    return withParams(url, { t: 'movie', imdbid: imdbId.replace(/^tt/, ''), apikey: apiKey, cat: 2000 })
  }
  return withParams(url, { t: 'search', q: query, apikey: apiKey, cat: 2000 })
}

/**
 * Converts a Torznab response into standard results.
 *
 * @param {string} xml Torznab RSS response.
 * @returns {Array<{ name: string, magnet: string|null, torrentUrl: string|null, detailUrl: string|null, seeders: number|null, leechers: number|null, size: number, infoHash: string|null }>} Results with a link.
 * @throws {Error} If the server returned a Torznab error.
 */
export function parseResults (xml) {
  const doc = parser.parse(xml)
  if (doc?.error) throw new Error(doc.error['@_description'] || t('err.torznab'))
  const items = asArray(doc?.rss?.channel?.item)
  return items.map((it) => {
    const attrs = {}
    for (const a of asArray(it['torznab:attr'])) attrs[a['@_name']] = a['@_value']
    const seeders = attrs.seeders !== undefined ? parseInt(attrs.seeders, 10) : null
    const peers = attrs.peers !== undefined ? parseInt(attrs.peers, 10) : null
    const enclosure = asArray(it.enclosure)[0]
    const link = typeof it.link === 'string' ? it.link : enclosure?.['@_url'] ?? null
    const magnet = attrs.magneturl || (typeof link === 'string' && link.startsWith('magnet:') ? link : null)
    return {
      name: String(it.title ?? '').trim(),
      magnet,
      torrentUrl: magnet ? null : link,
      detailUrl: typeof it.comments === 'string' ? it.comments : null,
      seeders: Number.isFinite(seeders) ? seeders : null,
      leechers: Number.isFinite(peers) && Number.isFinite(seeders) ? Math.max(0, peers - seeders) : null,
      size: parseInt(attrs.size ?? it.size ?? enclosure?.['@_length'] ?? '0', 10) || 0,
      infoHash: attrs.infohash ? String(attrs.infohash).toLowerCase() : null
    }
  }).filter((r) => r.name && (r.magnet || r.torrentUrl))
}
