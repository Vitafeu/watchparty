/**
 * @file Generic extraction of results from the search page of a torrent site.
 *
 * There are no per-site rules: structures are recognized (magnet links, tables with
 * seed/leech columns, cards) and the title, size, seeders and leechers are read from them.
 * Pure module (cheerio only), tested in `test/scrape.test.js`.
 */

import * as cheerio from 'cheerio'
import { parseSize, parseCount, normalizeTitle } from '../../media/release.js'
import { magnetName, infoHashFromMagnet } from '../magnet.js'

// Column headers and hints of a release name
const SEED_RE = /^(seed(s|ers?)?|se|s|sources?|↑|up)$/i
const LEECH_RE = /^(leech(ers?|s)?|le|l|peers?|clients?|↓|down|dl)$/i
const SIZE_HDR_RE = /^(size|taille|tamaño|größe|grosse)$/i
const RELEASE_HINT = /\b(2160p|1080p|720p|480p|x26[45]|hevc|bluray|web-?dl|webrip|french|multi|vostfr|\d{4})\b/i
const MAX_RESULTS = 100

/**
 * @param {string} href Link found on the page.
 * @param {string} base Address of the page.
 * @returns {string|null} Absolute http(s) address, or null.
 */
function abs (href, base) {
  try {
    const u = new URL(href, base)
    return /^https?:$/.test(u.protocol) ? u.href : null
  } catch {
    return null
  }
}

/**
 * @param {*} s Text.
 * @returns {string} Text with whitespace collapsed and trimmed.
 */
function clean (s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * "Main" link of a row: the one whose text looks most like a release name.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {import('cheerio').Cheerio} $row Row (or card) element.
 * @param {string} base Address of the page.
 * @returns {{ text: string, href: string|null }|null} Best link, or null.
 */
function mainLink ($, $row, base) {
  let best = null
  let bestScore = -1
  $row.find('a[href]').each((_, a) => {
    const href = $(a).attr('href') || ''
    if (/^(magnet:|javascript:|#)/i.test(href)) return
    const text = clean($(a).attr('title') || $(a).text())
    if (text.length < 4) return
    let score = text.length
    if (RELEASE_HINT.test(text)) score += 40
    if (/\/(user|profile|uploader|cat(egory)?|browse|tag)s?\//i.test(href)) score -= 50
    if (score > bestScore) {
      bestScore = score
      best = { text, href: abs(href, base) }
    }
  })
  return best
}

/**
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {import('cheerio').Cheerio} $row Row element.
 * @param {string} base Address of the page.
 * @returns {string|null} Link to a .torrent file in the row, or null.
 */
function torrentLink ($, $row, base) {
  let url = null
  $row.find('a[href]').each((_, a) => {
    const href = $(a).attr('href') || ''
    if (/\.torrent(\?|$)/i.test(href) || /\/download(\.php)?[/?]/i.test(href)) {
      url = abs(href, base)
      return false
    }
  })
  return url
}

/**
 * Column -> role mapping, read from the table header.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {import('cheerio').Cheerio} $table Table element.
 * @returns {{ seeders?: number, leechers?: number, size?: number }} Column index of each role.
 */
function headerMap ($, $table) {
  let $head = $table.find('thead tr').first()
  if (!$head.length) $head = $table.find('tr').first()
  const map = {}
  $head.children('th,td').each((i, c) => {
    const t = clean($(c).attr('title') || $(c).text()).replace(/[:.]/g, '')
    if (SEED_RE.test(t) && map.seeders === undefined) map.seeders = i
    else if (LEECH_RE.test(t) && map.leechers === undefined) map.leechers = i
    else if (SIZE_HDR_RE.test(t) && map.size === undefined) map.size = i
  })
  return map
}

/**
 * Reads the seeders, leechers and size of a row.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {import('cheerio').Cheerio} $row Row element.
 * @param {object} [map] Column mapping from {@link headerMap}.
 * @returns {{ seeders: number|null, leechers: number|null, size: number }} Numbers found.
 */
function rowNumbers ($, $row, map = {}) {
  const out = { seeders: null, leechers: null, size: 0 }
  const cells = $row.children('td,th')

  // 1) Table header
  if (map.seeders !== undefined) out.seeders = parseCount(cells.eq(map.seeders).text())
  if (map.leechers !== undefined) out.leechers = parseCount(cells.eq(map.leechers).text())
  if (map.size !== undefined) out.size = parseSize(cells.eq(map.size).text())

  // 2) Explicit CSS classes
  if (!Number.isFinite(out.seeders)) {
    const el = $row.find('[class*="seed" i]').filter((_, e) => Number.isFinite(parseCount($(e).text()))).first()
    if (el.length) out.seeders = parseCount(el.text())
  }
  if (!Number.isFinite(out.leechers)) {
    const el = $row.find('[class*="leech" i],[class*="peer" i]').filter((_, e) => Number.isFinite(parseCount($(e).text()))).first()
    if (el.length) out.leechers = parseCount(el.text())
  }

  // 3) Size: first text that looks like a size
  if (!out.size) {
    cells.each((_, c) => {
      const s = parseSize($(c).text())
      if (s) { out.size = s; return false }
    })
    if (!out.size) out.size = parseSize($row.text())
  }

  // 4) Otherwise: the first two purely numeric cells after the size
  if (!Number.isFinite(out.seeders) && cells.length) {
    const nums = []
    let afterSize = false
    cells.each((_, c) => {
      const t = $(c).text()
      if (parseSize(t)) { afterSize = true; return }
      const n = parseCount(t)
      if (Number.isFinite(n) && afterSize) nums.push(n)
    })
    if (nums.length >= 2) {
      out.seeders = nums[0]
      out.leechers = nums[1]
    }
  }

  if (!Number.isFinite(out.seeders)) out.seeders = null
  if (!Number.isFinite(out.leechers)) out.leechers = null
  return out
}

/**
 * Element holding one result around a magnet link.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {*} el Magnet link element.
 * @returns {import('cheerio').Cheerio} Table row, or the largest ancestor holding only this magnet link.
 */
function rowFor ($, el) {
  const tr = $(el).closest('tr')
  if (tr.length) return tr
  // Climb up to the largest ancestor that holds a single magnet link
  let $cur = $(el)
  for (let i = 0; i < 8; i++) {
    const $p = $cur.parent()
    if (!$p.length || $p.is('body')) break
    if ($p.find('a[href^="magnet:"]').length > 1) break
    $cur = $p
  }
  return $cur
}

/**
 * Strategy A: the page contains magnet links directly.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {string} base Address of the page.
 * @returns {object[]} Results.
 */
function fromMagnets ($, base) {
  const results = []
  const tables = new Map()
  $('a[href^="magnet:"]').each((_, a) => {
    if (results.length >= MAX_RESULTS) return false
    const magnet = $(a).attr('href')
    if (!infoHashFromMagnet(magnet)) return
    const $row = rowFor($, a)
    const $table = $row.closest('table')
    let map = {}
    if ($table.length) {
      if (!tables.has($table[0])) tables.set($table[0], headerMap($, $table))
      map = tables.get($table[0])
    }
    const link = mainLink($, $row, base)
    const title = magnetName(magnet) || link?.text
    if (!title) return
    results.push({
      name: title,
      magnet,
      detailUrl: link?.href ?? null,
      ...rowNumbers($, $row, map)
    })
  })
  return results
}

/**
 * Strategy B: results table with seed/leech columns, magnet on the detail page.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {string} base Address of the page.
 * @returns {object[]} Results (with `detailUrl`, and `torrentUrl` when present).
 */
function fromTables ($, base) {
  let bestTable = null
  let bestRows = 0
  $('table').each((_, t) => {
    const $t = $(t)
    const map = headerMap($, $t)
    if (map.seeders === undefined && map.leechers === undefined) return
    const rows = $t.find('tr').filter((_, r) => $(r).find('a[href]').length > 0).length
    if (rows > bestRows) { bestRows = rows; bestTable = $t }
  })
  if (!bestTable) return []
  const map = headerMap($, bestTable)
  const results = []
  bestTable.find('tr').each((_, r) => {
    if (results.length >= MAX_RESULTS) return false
    const $r = $(r)
    if ($r.find('th').length && !$r.find('td').length) return
    const link = mainLink($, $r, base)
    if (!link?.href) return
    results.push({
      name: link.text,
      magnet: null,
      torrentUrl: torrentLink($, $r, base),
      detailUrl: link.href,
      ...rowNumbers($, $r, map)
    })
  })
  return results
}

/**
 * Strategy C: cards or lists of links that look like release names.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {string} base Address of the page.
 * @returns {object[]} Results (with `detailUrl`).
 */
function fromCards ($, base) {
  const results = []
  const seen = new Set()
  $('a[href]').each((_, a) => {
    if (results.length >= MAX_RESULTS) return false
    const $a = $(a)
    const text = clean($a.attr('title') || $a.text())
    const href = abs($a.attr('href'), base)
    if (!href || seen.has(href) || text.length < 8) return
    // A release name contains a resolution, a codec or a language (not just a year)
    if (!/\b(2160p|1080p|720p|480p|x26[45]|hevc|bluray|web-?dl|webrip|multi|truefrench|vostfr)\b/i.test(text)) return
    seen.add(href)
    const $row = $a.closest('li,article,tr,div')
    results.push({
      name: text,
      magnet: null,
      torrentUrl: torrentLink($, $row, base),
      detailUrl: href,
      ...rowNumbers($, $row)
    })
  })
  return results
}

/**
 * Strategy D: sites with detail pages (one page per movie, with its torrents in it).
 * The search page only lists titles: links whose text contains the searched words are
 * kept. The torrents are read afterwards on each page.
 *
 * @param {import('cheerio').CheerioAPI} $ Loaded page.
 * @param {string} base Address of the page.
 * @param {string} [query] Searched text.
 * @returns {object[]} Links to detail pages (`needsDetail: true`).
 */
function fromQueryLinks ($, base, query) {
  const words = normalizeTitle(query).split(' ').filter((w) => w.length >= 3)
  if (!words.length) return []
  const baseHost = (() => { try { return new URL(base).hostname } catch { return '' } })()
  const results = []
  const seen = new Set()
  $('a[href]').each((_, a) => {
    if (results.length >= 30) return false
    const $a = $(a)
    const href = abs($a.attr('href'), base)
    if (!href || seen.has(href)) return
    try {
      const u = new URL(href)
      if (u.hostname !== baseHost) return
      if (/[?&](q|s|query|search|keyword)=/i.test(u.search) || /\/(search|recherche|tag|genre|cat(egory)?|user|page)\b/i.test(u.pathname)) return
    } catch { return }
    const text = clean($a.attr('title') || $a.text() || $a.find('img').attr('alt'))
    const norm = normalizeTitle(text)
    if (text.length < 3 || text.length > 200 || !words.every((w) => norm.includes(w))) return
    seen.add(href)
    results.push({ name: text, magnet: null, torrentUrl: null, detailUrl: href, seeders: null, leechers: null, size: 0, needsDetail: true })
  })
  return results
}

/**
 * Extracts the results of a search page, trying the strategies in order.
 *
 * @param {string} html Page.
 * @param {string} baseUrl Address of the page.
 * @param {{ query?: string }} [opts] Searched text (used to recognize sites with detail pages).
 * @returns {{ results: object[], strategy: 'magnet'|'table'|'cards'|'links'|null }} Results and the strategy that found them.
 */
export function scrapeResults (html, baseUrl, { query } = {}) {
  const $ = cheerio.load(html)
  $('script,style,noscript,svg').remove()
  for (const [strategy, fn] of [['magnet', fromMagnets], ['table', fromTables], ['cards', fromCards]]) {
    const results = fn($, baseUrl)
    if (results.length) return { results, strategy }
  }
  if (query) {
    const results = fromQueryLinks($, baseUrl, query)
    if (results.length) return { results, strategy: 'links' }
  }
  return { results: [], strategy: null }
}

/**
 * @param {string} html Page.
 * @returns {string} Title of the page (for diagnostics).
 */
export function pageTitle (html) {
  const m = /<title[^>]*>([^<]{0,200})/i.exec(html)
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}

/**
 * On a detail page: the magnet link, otherwise the .torrent link.
 *
 * @param {string} html Page.
 * @param {string} baseUrl Address of the page.
 * @returns {{ magnet: string }|{ torrentUrl: string }|null} Link found, or null.
 */
export function scrapeDetail (html, baseUrl) {
  const $ = cheerio.load(html)
  const magnet = $('a[href^="magnet:"]').toArray().map((a) => $(a).attr('href')).find((m) => infoHashFromMagnet(m))
  if (magnet) return { magnet }
  const torrentUrl = torrentLink($, $('body'), baseUrl)
  return torrentUrl ? { torrentUrl } : null
}

/**
 * Information on the home page that helps detect the search.
 *
 * @param {string} html Home page.
 * @param {string} baseUrl Address of the page.
 * @returns {{ title: string, openSearch: string|null, formTemplates: string[] }} Site name, OpenSearch
 *   description address, and search addresses built from the GET forms (most likely first).
 */
export function scrapeHome (html, baseUrl) {
  const $ = cheerio.load(html)
  const title = clean($('meta[property="og:site_name"]').attr('content') || $('title').first().text())

  const openSearch = $('link[rel="search"][type="application/opensearchdescription+xml"]').attr('href')

  const forms = []
  $('form').each((_, f) => {
    const $f = $(f)
    const method = ($f.attr('method') || 'get').toLowerCase()
    if (method !== 'get') return
    const $input = $f.find('input[type="search"], input[type="text"], input:not([type])').filter((_, i) => !!$(i).attr('name')).first()
    if (!$input.length) return
    const action = abs($f.attr('action') || baseUrl, baseUrl)
    if (!action) return
    const params = new URLSearchParams()
    $f.find('input[type="hidden"][name]').each((_, h) => params.set($(h).attr('name'), $(h).attr('value') ?? ''))
    $f.find('select[name]').each((_, s) => {
      const v = $(s).find('option[selected]').attr('value') ?? $(s).find('option').first().attr('value')
      if (v !== undefined) params.set($(s).attr('name'), v)
    })
    params.set($input.attr('name'), '__Q__')
    const u = new URL(action)
    for (const [k, v] of params) u.searchParams.set(k, v)
    // A "search" hint in the form: higher priority
    const hint = /search|recherche|query|find|q\b/i.test($f.attr('action') + ' ' + $input.attr('name') + ' ' + ($f.attr('class') || '') + ' ' + ($f.attr('id') || ''))
    forms.push({ template: u.href.replace('__Q__', '{q}'), hint })
  })
  forms.sort((a, b) => Number(b.hint) - Number(a.hint))

  return {
    title,
    openSearch: openSearch ? abs(openSearch, baseUrl) : null,
    formTemplates: forms.map((f) => f.template)
  }
}

/**
 * Search address template from an OpenSearch description.
 *
 * @param {string} xml OpenSearch description.
 * @returns {string|null} Address with `{q}`, or null.
 */
export function parseOpenSearch (xml) {
  const $ = cheerio.load(xml, { xml: true })
  let tpl = null
  $('Url').each((_, u) => {
    const type = $(u).attr('type') || ''
    if (/text\/html/i.test(type) && !tpl) tpl = $(u).attr('template')
  })
  return tpl ? tpl.replace(/\{searchTerms\}/g, '{q}').replace(/\{[a-zA-Z:]+\?\}/g, '') : null
}
