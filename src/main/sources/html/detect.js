// Détection automatique de la recherche sur un site torrent quelconque.
// Ordre : URL fournie avec {q} > Torznab > OpenSearch > formulaires de la page > motifs courants.
// Chaque candidat est essayé avec de vraies requêtes : on garde le premier qui renvoie des résultats.
// Chaque essai est consigné (tried) pour pouvoir expliquer un échec à l'utilisateur.
// Les accès réseau sont injectés (fetchPage), ce qui rend le module testable sans Electron.

import { scrapeHome, scrapeResults, scrapeDetail, parseOpenSearch, pageTitle } from './scrape.js'

const PROBE_QUERIES = ['matrix', 'avatar']
const MAX_PROBES = 16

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
 * @returns {Promise<{ ok, type, name, searchUrl?, url?, render?, strategy?, sample?, reason?, message?, tried }>}
 *   reason en cas d'échec : 'challenge' | 'network' | 'blocked' | 'noresults'
 */
export async function detectSource (input, deps) {
  const log = deps.log ?? (() => {})
  const url = normalizeUrl(input)
  const tried = []
  const note = (entry) => {
    tried.push(entry)
    log(`${entry.step}${entry.render ? ' [navigateur]' : ''} ${entry.url ?? ''} -> ${entry.error ?? `${entry.count ?? 0} résultat(s)`}${entry.title ? ` « ${entry.title} »` : ''}`)
  }

  // 1) Torznab (Prowlarr / Jackett) : on tente quand l'URL ressemble à une API
  if (/\/api\b|torznab|prowlarr|jackett/i.test(url.href) && deps.torznabCaps) {
    try {
      if (await deps.torznabCaps(url.href)) {
        return { ok: true, type: 'torznab', name: url.hostname, url: url.href, tried }
      }
      note({ step: 'torznab', url: url.href, error: 'pas une API Torznab' })
    } catch (e) {
      note({ step: 'torznab', url: url.href, error: e.message })
    }
  }

  // 2) page d'accueil, en direct puis dans le navigateur caché
  const candidates = []
  const raw = String(input).trim()
  if (raw.includes('{q}')) candidates.push(normalizeUrl(raw).href.replace(/%7Bq%7D/gi, '{q}'))

  let home = null
  let render = false
  const homeErrors = []
  for (const mode of [false, true]) {
    try {
      // avec une adresse contenant {q}, l'accueil est la racine du site
      const homeUrl = raw.includes('{q}') ? url.origin + '/' : url.origin + url.pathname
      const page = await deps.fetchPage(homeUrl, { render: mode })
      note({ step: 'accueil', url: url.href, render: mode, count: 0, title: pageTitle(page.html) })
      if (page?.html && page.html.length > 200) {
        home = scrapeHome(page.html, page.finalUrl || url.href)
        render = mode
        if (home.formTemplates.length || home.openSearch) break
      }
    } catch (e) {
      homeErrors.push(e)
      note({ step: 'accueil', url: url.href, render: mode, error: e.message, code: e.code })
    }
  }

  if (!home && !candidates.length) {
    // l'accueil est inaccessible dans les deux modes : inutile d'essayer les recherches
    const challenge = homeErrors.find((e) => e.code === 'CHALLENGE')
    const network = homeErrors.find((e) => e.code === 'NETWORK')
    return {
      ok: false,
      type: null,
      name: url.hostname,
      reason: challenge ? 'challenge' : network ? 'network' : 'blocked',
      message: (challenge ?? network ?? homeErrors.at(-1))?.message ?? 'Site inaccessible',
      tried
    }
  }

  if (home?.openSearch) {
    try {
      const desc = await deps.fetchPage(home.openSearch, { render: false })
      const tpl = parseOpenSearch(desc.html)
      if (tpl) candidates.push(tpl)
    } catch (e) {
      note({ step: 'opensearch', url: home.openSearch, error: e.message })
    }
  }
  if (home) candidates.push(...home.formTemplates)
  for (const p of COMMON_PATTERNS) candidates.push(url.origin + p)

  const unique = [...new Set(candidates)]

  // 3) essais réels
  let probes = 0
  let challenges = 0
  for (const template of unique) {
    if (probes >= MAX_PROBES) break
    let templateDone = false
    for (const q of PROBE_QUERIES) {
      if (templateDone || probes >= MAX_PROBES) break
      // si l'accueil n'a marché qu'avec le navigateur, inutile de retenter en direct
      for (const mode of render ? [true] : [false, true]) {
        probes++
        const target = fillTemplate(template, q)
        let page
        try {
          page = await deps.fetchPage(target, { render: mode })
        } catch (e) {
          note({ step: 'recherche', url: target, render: mode, error: e.message, code: e.code })
          if (e.code === 'CHALLENGE') challenges++
          // vérification dans les deux modes : toutes les pages du site seront bloquées pareil
          if (challenges >= 2) return failChallenge()
          if (e.code === 'HTTP' && e.status === 404) { templateDone = true; break } // ce gabarit n'existe pas
          continue
        }
        const { results, strategy } = scrapeResults(page.html, page.finalUrl || target, { query: q })
        note({ step: 'recherche', url: target, render: mode, count: results.length, strategy, title: pageTitle(page.html) })

        if (strategy === 'links') {
          // site "à fiches" : on vérifie qu'une fiche contient bien un torrent
          const ok = await checkDetail(results.slice(0, 3), mode, deps, note)
          if (ok) return success(template, mode, 'links', results)
          templateDone = true
          break
        }
        if (results.length >= 3 || (results.length >= 1 && strategy === 'magnet')) {
          return success(template, mode, strategy, results)
        }
        if (results.length === 0 && !mode) continue // page vide en direct : on retente avec le navigateur
        templateDone = results.length === 0
        break
      }
    }
  }

  return {
    ok: false,
    type: null,
    name: home?.title || url.hostname,
    reason: challenges > 0 ? 'challenge' : 'noresults',
    message: challenges > 0
      ? 'Le site affiche une vérification anti-robot sur ses pages de recherche.'
      : "Aucune page de recherche n'a donné de résultats reconnaissables.",
    tried
  }

  function failChallenge () {
    return {
      ok: false,
      type: null,
      name: home?.title || url.hostname,
      reason: 'challenge',
      message: 'Le site affiche une vérification anti-robot sur ses pages de recherche.',
      tried
    }
  }

  function success (template, mode, strategy, results) {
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
}

async function checkDetail (links, render, deps, note) {
  for (const r of links) {
    try {
      const page = await deps.fetchPage(r.detailUrl, { render })
      const found = scrapeDetail(page.html, page.finalUrl || r.detailUrl)
      note({ step: 'fiche', url: r.detailUrl, render, count: found ? 1 : 0, title: pageTitle(page.html) })
      if (found) return true
    } catch (e) {
      note({ step: 'fiche', url: r.detailUrl, render, error: e.message, code: e.code })
    }
  }
  return false
}
