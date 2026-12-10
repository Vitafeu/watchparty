// Adaptateur Torznab : Prowlarr, Jackett et la plupart des indexeurs compatibles.
// C'est le moyen le plus fiable de brancher un site : Prowlarr/Jackett gèrent
// eux-mêmes les particularités de chaque site.

import { XMLParser } from 'fast-xml-parser'
import { t } from '../i18n.js'

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false })

function withParams (base, params) {
  const u = new URL(base)
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v))
  return u.href
}

const asArray = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x])

/** Le point d'accès répond-il comme un serveur Torznab ? (module pur : on lui donne le XML) */
export function isCapsXml (xml) {
  try {
    const doc = parser.parse(xml)
    return !!doc?.caps
  } catch {
    return false
  }
}

export function capsUrl (url, apiKey) {
  return withParams(url, { t: 'caps', apikey: apiKey })
}

/** URL de recherche : par identifiant IMDb si on l'a (plus précis), sinon par texte */
export function searchUrl (url, apiKey, { query, imdbId }) {
  if (imdbId) {
    return withParams(url, { t: 'movie', imdbid: imdbId.replace(/^tt/, ''), apikey: apiKey, cat: 2000 })
  }
  return withParams(url, { t: 'search', q: query, apikey: apiKey, cat: 2000 })
}

/** Transforme une réponse Torznab en résultats standard */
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
