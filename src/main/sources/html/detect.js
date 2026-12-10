// Détection automatique de la recherche sur un site torrent quelconque.
// Ordre : URL fournie avec {q} > Torznab > OpenSearch > formulaires de la page > motifs courants.
// Chaque candidat est essayé avec de vraies requêtes : on garde le premier qui renvoie des résultats.
// Les accès réseau sont injectés (fetchPage), ce qui rend le module testable sans Electron.

import { scrapeHome, scrapeResults, parseOpenSearch } from './scrape.js'

const PROBE_QUERIES = ['matrix', 'avatar', '2023']
const MAX_PROBES = 14

const COMMON_PATTERNS = [
  '/search?q={q}',
  '/search/{q}/1/',
  '/search/{q}',
  '/search/all/{q}/',
  '/?s={q}',
  '/torrents?search={q}',
  '/torrents/?search={q}',
  '/browse?search={q}',
  '/search?query={q}',
  '/search.php?q={q}',
  '/recherche/{q}',
  '/index.php?do=search&subaction=search&story={q}'
]

export function normalizeUrl (input) {
  let s = String(input ?? '').trim()
  if (!s) throw new Error('Adresse vide')
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s
  const u = new URL(s)
  if (!/^https?:$/.test(u.protocol)) throw new Error('Seules les adresses http(s) sont acceptées')
  return u
}

export function fillTemplate (template, query) {
  return template.replace(/\{q\}/g, encodeURIComponent(query))
}

/**
 * @param {string} input  adresse saisie (site, page de recherche, ou URL avec {q})
 * @param {object} deps   { fetchPage(url, {render}) -> {html, finalUrl}, torznabCaps(url) -> boolean, log? }
 * @returns {Promise<{ ok, type, name, searchUrl?, url?, render?, strategy?, sample?, tried }>}
 */
export async function detectSource (input, deps) {
  const log = deps.log ?? (() => {})
  const url = normalizeUrl(input)
  const tried = []

  // 1) Torznab (Prowlarr / Jackett) : on tente quand l'URL ressemble à une API
  if (/\/api\b|torznab|prowlarr|jackett/i.test(url.href) && deps.torznabCaps) {
    try {
      if (await deps.torznabCaps(url.href)) {
        return { ok: true, type: 'torznab', name: url.hostname, url: url.href, tried }
      }
    } catch (e) {
      log(`torznab: ${e.message}`)
    }
  }

  // 2) gabarits candidats
  const candidates = []
  const raw = String(input).trim()
  if (raw.includes('{q}')) candidates.push(normalizeUrl(raw).href.replace(/%7Bq%7D/gi, '{q}'))

  let home = null
  let render = false
  for (const mode of [false, true]) {
    try {
      const page = await deps.fetchPage(url.origin + url.pathname, { render: mode })
      if (page?.html && page.html.length > 200) {
        home = scrapeHome(page.html, page.finalUrl || url.href)
        render = mode
        if (home.formTemplates.length || home.openSearch) break
      }
    } catch (e) {
      log(`accueil (${mode ? 'navigateur' : 'direct'}): ${e.message}`)
    }
  }

  if (home?.openSearch) {
    try {
      const desc = await deps.fetchPage(home.openSearch, { render: false })
      const tpl = parseOpenSearch(desc.html)
      if (tpl) candidates.push(tpl)
    } catch (e) {
      log(`opensearch: ${e.message}`)
    }
  }
  if (home) candidates.push(...home.formTemplates)
  for (const p of COMMON_PATTERNS) candidates.push(url.origin + p)

  const unique = [...new Set(candidates)]

  // 3) essais réels
  let probes = 0
  for (const template of unique) {
    for (const q of PROBE_QUERIES.slice(0, 2)) {
      if (probes++ >= MAX_PROBES) break
      for (const mode of render ? [true] : [false, true]) {
        const target = fillTemplate(template, q)
        try {
          const page = await deps.fetchPage(target, { render: mode })
          const { results, strategy } = scrapeResults(page.html, page.finalUrl || target)
          tried.push({ template, query: q, render: mode, count: results.length })
          if (results.length >= 3 || (results.length >= 1 && strategy === 'magnet')) {
            return {
              ok: true,
              type: 'html',
              name: home?.title || url.hostname,
              searchUrl: template,
              render: mode,
              strategy,
              sample: results.slice(0, 5).map((r) => r.name),
              tried
            }
          }
          if (results.length === 0 && !mode) continue // page vide en direct : on retente avec le navigateur
          break
        } catch (e) {
          tried.push({ template, query: q, render: mode, error: e.message })
        }
      }
      if (tried.at(-1)?.count === 0 && tried.at(-1)?.template === template) break // aucun résultat : gabarit suivant
    }
    if (probes >= MAX_PROBES) break
  }

  return { ok: false, type: null, name: home?.title || url.hostname, tried }
}
