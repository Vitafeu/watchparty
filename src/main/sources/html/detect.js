/**
 * @file Automatic detection of how to search any torrent site.
 *
 * Order: address given with `{q}` > Torznab > OpenSearch > forms on the page > common patterns.
 * Each candidate is tried with real requests, and the first one that returns results wins.
 * Every attempt is recorded (`tried`) so that a failure can be explained to the user.
 * Network access is injected (`fetchPage`), which makes the module testable without Electron.
 */

import { scrapeHome, scrapeResults, scrapeDetail, parseOpenSearch, pageTitle } from './scrape.js'
import { t } from '../../i18n.js'

// Test searches, and the maximum number of requests per detection
const PROBE_QUERIES = ['matrix', 'avatar']
const MAX_PROBES = 16

// Search addresses used by many sites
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

/**
 * Normalizes an address typed by the user (adds `https://` if missing).
 *
 * @param {*} input Address.
 * @returns {URL} Parsed address.
 * @throws {Error} If it is empty, invalid or not http(s).
 */
export function normalizeUrl (input) {
  let s = String(input ?? '').trim()
  if (!s) throw new Error(t('err.emptyAddress'))
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s
  const u = new URL(s)
  if (!/^https?:$/.test(u.protocol)) throw new Error(t('err.notHttp'))
  return u
}

/**
 * @param {string} template Search address containing `{q}`.
 * @param {string} query Search text.
 * @returns {string} Address with the encoded text in place of `{q}`.
 */
export function fillTemplate (template, query) {
  return template.replace(/\{q\}/g, encodeURIComponent(query))
}

/**
 * Detects how to search a site.
 *
 * @param {string} input Address typed by the user (site, search page, or address with `{q}`).
 * @param {object} deps Injected dependencies.
 * @param {(url: string, opts: { render: boolean }) => Promise<{ html: string, finalUrl?: string }>} deps.fetchPage Page loader.
 * @param {(url: string) => Promise<boolean>} [deps.torznabCaps] Checks whether an address is a Torznab endpoint.
 * @param {(message: string) => void} [deps.log] Logger.
 * @returns {Promise<{ ok: boolean, type: string|null, name: string, searchUrl?: string, url?: string, render?: boolean, strategy?: string, sample?: string[], reason?: 'challenge'|'network'|'blocked'|'noresults', message?: string, tried: object[] }>}
 *   Source definition on success; `reason` and `message` on failure.
 */
export async function detectSource (input, deps) {
  const log = deps.log ?? (() => {})
  const url = normalizeUrl(input)
  const tried = []
  // Records an attempt and logs it
  const note = (entry) => {
    tried.push(entry)
    log(`${entry.step}${entry.render ? ' [browser]' : ''} ${entry.url ?? ''} -> ${entry.error ?? `${entry.count ?? 0} result(s)`}${entry.title ? ` "${entry.title}"` : ''}`)
  }

  // 1) Torznab (Prowlarr / Jackett): tried when the address looks like an API
  if (/\/api\b|torznab|prowlarr|jackett/i.test(url.href) && deps.torznabCaps) {
    try {
      if (await deps.torznabCaps(url.href)) {
        return { ok: true, type: 'torznab', name: url.hostname, url: url.href, tried }
      }
      note({ step: 'torznab', url: url.href, error: t('detect.notTorznab') })
    } catch (e) {
      note({ step: 'torznab', url: url.href, error: e.message })
    }
  }

  // 2) Home page, directly then in the hidden browser
  const candidates = []
  const raw = String(input).trim()
  if (raw.includes('{q}')) candidates.push(normalizeUrl(raw).href.replace(/%7Bq%7D/gi, '{q}'))

  let home = null
  let render = false
  const homeErrors = []
  for (const mode of [false, true]) {
    try {
      // With an address containing {q}, the home page is the site root
      const homeUrl = raw.includes('{q}') ? url.origin + '/' : url.origin + url.pathname
      const page = await deps.fetchPage(homeUrl, { render: mode })
      note({ step: 'home', url: url.href, render: mode, count: 0, title: pageTitle(page.html) })
      if (page?.html && page.html.length > 200) {
        home = scrapeHome(page.html, page.finalUrl || url.href)
        render = mode
        if (home.formTemplates.length || home.openSearch) break
      }
    } catch (e) {
      homeErrors.push(e)
      note({ step: 'home', url: url.href, render: mode, error: e.message, code: e.code })
    }
  }

  if (!home && !candidates.length) {
    // The home page is unreachable in both modes: no point trying searches
    const challenge = homeErrors.find((e) => e.code === 'CHALLENGE')
    const network = homeErrors.find((e) => e.code === 'NETWORK')
    return {
      ok: false,
      type: null,
      name: url.hostname,
      reason: challenge ? 'challenge' : network ? 'network' : 'blocked',
      message: (challenge ?? network ?? homeErrors.at(-1))?.message ?? t('detect.unreachable'),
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

  // 3) Real attempts
  let probes = 0
  let challenges = 0
  for (const template of unique) {
    if (probes >= MAX_PROBES) break
    let templateDone = false
    for (const q of PROBE_QUERIES) {
      if (templateDone || probes >= MAX_PROBES) break
      // If the home page only worked with the browser, no point retrying directly
      for (const mode of render ? [true] : [false, true]) {
        probes++
        const target = fillTemplate(template, q)
        let page
        try {
          page = await deps.fetchPage(target, { render: mode })
        } catch (e) {
          note({ step: 'search', url: target, render: mode, error: e.message, code: e.code })
          if (e.code === 'CHALLENGE') challenges++
          // Check in both modes: every page of the site will be blocked the same way
          if (challenges >= 2) return failChallenge()
          if (e.code === 'HTTP' && e.status === 404) { templateDone = true; break } // this template does not exist
          continue
        }
        const { results, strategy } = scrapeResults(page.html, page.finalUrl || target, { query: q })
        note({ step: 'search', url: target, render: mode, count: results.length, strategy, title: pageTitle(page.html) })

        if (strategy === 'links') {
          // Site with detail pages: check that a page does contain a torrent
          const ok = await checkDetail(results.slice(0, 3), mode, deps, note)
          if (ok) return success(template, mode, 'links', results)
          templateDone = true
          break
        }
        if (results.length >= 3 || (results.length >= 1 && strategy === 'magnet')) {
          return success(template, mode, strategy, results)
        }
        if (results.length === 0 && !mode) continue // empty page directly: retry with the browser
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
      ? t('detect.challengeSearch')
      : t('detect.noResults'),
    tried
  }

  /** @returns {object} Failure caused by an anti-bot check. */
  function failChallenge () {
    return {
      ok: false,
      type: null,
      name: home?.title || url.hostname,
      reason: 'challenge',
      message: t('detect.challengeSearch'),
      tried
    }
  }

  /**
   * @param {string} template Working search address.
   * @param {boolean} mode True if the hidden browser is needed.
   * @param {string} strategy Extraction strategy that worked.
   * @param {object[]} results Results found.
   * @returns {object} Detected source definition.
   */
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

/**
 * Checks that at least one detail page contains a torrent.
 *
 * @param {object[]} links Results with a `detailUrl`.
 * @param {boolean} render Use the hidden browser.
 * @param {object} deps Injected dependencies (`fetchPage`).
 * @param {(entry: object) => void} note Attempt recorder.
 * @returns {Promise<boolean>} True as soon as one page has a magnet or a .torrent link.
 */
async function checkDetail (links, render, deps, note) {
  for (const r of links) {
    try {
      const page = await deps.fetchPage(r.detailUrl, { render })
      const found = scrapeDetail(page.html, page.finalUrl || r.detailUrl)
      note({ step: 'detail', url: r.detailUrl, render, count: found ? 1 : 0, title: pageTitle(page.html) })
      if (found) return true
    } catch (e) {
      note({ step: 'detail', url: r.detailUrl, render, error: e.message, code: e.code })
    }
  }
  return false
}
