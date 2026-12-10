// Intégration directe avec Prowlarr : détection automatique de l'instance locale
// (clé API lue dans son fichier de configuration) et recherche globale sur tous
// les indexeurs configurés dans Prowlarr, en une seule source pour WatchParty.
// Les indexeurs se gèrent dans l'interface de Prowlarr.

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_URL = 'http://localhost:9696'

/** Emplacements habituels du config.xml de Prowlarr */
export function configPaths () {
  if (process.platform === 'win32') {
    return [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Prowlarr', 'config.xml')]
  }
  const home = os.homedir()
  return [
    path.join(home, '.config', 'Prowlarr', 'config.xml'),
    path.join(home, '.config', 'prowlarr', 'config.xml'), // volume du conteneur (cf. README)
    '/var/lib/prowlarr/config.xml'
  ]
}

const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`, 'i').exec(xml)
  return m ? m[1].trim() : ''
}

/** Lit l'adresse et la clé API dans le config.xml de Prowlarr (module pur) */
export function parseConfigXml (xml) {
  const apiKey = tag(xml, 'ApiKey')
  if (!/^[A-Za-z0-9]{16,64}$/.test(apiKey)) return null
  const port = parseInt(tag(xml, 'Port'), 10) || 9696
  let base = tag(xml, 'UrlBase').replace(/\/+$/, '')
  if (base && !base.startsWith('/')) base = '/' + base
  return { apiKey, url: `http://localhost:${port}${base}` }
}

/** Cherche une installation locale de Prowlarr */
export async function findLocalConfig () {
  for (const p of configPaths()) {
    try {
      const cfg = parseConfigXml(await fs.readFile(p, 'utf8'))
      if (cfg) return { ...cfg, configPath: p }
    } catch {}
  }
  return null
}

/** Normalise l'adresse saisie : http://localhost:9696 sans slash final */
export function normalizeBase (url) {
  let s = String(url ?? '').trim() || DEFAULT_URL
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  const u = new URL(s)
  return (u.origin + u.pathname).replace(/\/+$/, '')
}

const isMovieCat = (cats) =>
  !Array.isArray(cats) || !cats.length || cats.some((c) => {
    const id = typeof c === 'number' ? c : c?.id
    return id >= 2000 && id < 3000 || id >= 100000 // catégories propres aux indexeurs
  })

/** Résultats de /api/v1/search -> format standard (module pur) */
export function mapResults (json) {
  if (!Array.isArray(json)) return []
  return json
    .filter((r) => r && r.protocol !== 'usenet' && typeof r.title === 'string' && isMovieCat(r.categories))
    .map((r) => {
      const magnet = typeof r.magnetUrl === 'string' && r.magnetUrl.startsWith('magnet:') ? r.magnetUrl : null
      // sinon : lien de téléchargement de Prowlarr (renvoie le .torrent ou redirige vers un magnet)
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

/** Client minimal de l'API Prowlarr ; get(url, headers) est injecté (net.fetch côté app) */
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
    async search (query) {
      return mapResults(await call('/search', { query, type: 'search', limit: 100 }))
    }
  }
}
