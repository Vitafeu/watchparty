// Extraction générique de résultats sur une page de recherche de site torrent.
// Aucune règle par site : on reconnaît des structures (liens magnet, tableaux
// avec colonnes seed/leech, cartes) et on en tire titre, taille, seeders, leechers.
// Module pur (cheerio uniquement), testé dans test/scrape.test.js

import * as cheerio from 'cheerio'
import { parseSize, parseCount, normalizeTitle } from '../../media/release.js'
import { magnetName, infoHashFromMagnet } from '../magnet.js'

const SEED_RE = /^(seed(s|ers?)?|se|s|sources?|↑|up)$/i
const LEECH_RE = /^(leech(ers?|s)?|le|l|peers?|clients?|↓|down|dl)$/i
const SIZE_HDR_RE = /^(size|taille|tamaño|größe|grosse)$/i
const RELEASE_HINT = /\b(2160p|1080p|720p|480p|x26[45]|hevc|bluray|web-?dl|webrip|french|multi|vostfr|\d{4})\b/i
const MAX_RESULTS = 100

function abs (href, base) {
  try {
    const u = new URL(href, base)
    return /^https?:$/.test(u.protocol) ? u.href : null
  } catch {
    return null
  }
}

function clean (s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim()
}

/** Lien "principal" d'une ligne : celui dont le texte ressemble le plus à un nom de release */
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

/** Correspondance colonne -> rôle d'après l'en-tête du tableau */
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

/** Lit seeders / leechers / taille d'une ligne */
function rowNumbers ($, $row, map = {}) {
  const out = { seeders: null, leechers: null, size: 0 }
  const cells = $row.children('td,th')

  // 1) en-tête du tableau
  if (map.seeders !== undefined) out.seeders = parseCount(cells.eq(map.seeders).text())
  if (map.leechers !== undefined) out.leechers = parseCount(cells.eq(map.leechers).text())
  if (map.size !== undefined) out.size = parseSize(cells.eq(map.size).text())

  // 2) classes CSS explicites
  if (!Number.isFinite(out.seeders)) {
    const el = $row.find('[class*="seed" i]').filter((_, e) => Number.isFinite(parseCount($(e).text()))).first()
    if (el.length) out.seeders = parseCount(el.text())
  }
  if (!Number.isFinite(out.leechers)) {
    const el = $row.find('[class*="leech" i],[class*="peer" i]').filter((_, e) => Number.isFinite(parseCount($(e).text()))).first()
    if (el.length) out.leechers = parseCount(el.text())
  }

  // 3) taille : premier texte qui ressemble à une taille
  if (!out.size) {
    cells.each((_, c) => {
      const s = parseSize($(c).text())
      if (s) { out.size = s; return false }
    })
    if (!out.size) out.size = parseSize($row.text())
  }

  // 4) à défaut : les deux premières cellules purement numériques après la taille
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

function rowFor ($, el) {
  const tr = $(el).closest('tr')
  if (tr.length) return tr
  // remonte jusqu'au plus grand ancêtre qui ne contient qu'un seul lien magnet
  let $cur = $(el)
  for (let i = 0; i < 8; i++) {
    const $p = $cur.parent()
    if (!$p.length || $p.is('body')) break
    if ($p.find('a[href^="magnet:"]').length > 1) break
    $cur = $p
  }
  return $cur
}

/** Stratégie A : la page contient directement des liens magnet */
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

/** Stratégie B : tableau de résultats avec colonnes seed/leech, magnet sur la page de détail */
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

/** Stratégie C : cartes / listes de liens qui ressemblent à des noms de release */
function fromCards ($, base) {
  const results = []
  const seen = new Set()
  $('a[href]').each((_, a) => {
    if (results.length >= MAX_RESULTS) return false
    const $a = $(a)
    const text = clean($a.attr('title') || $a.text())
    const href = abs($a.attr('href'), base)
    if (!href || seen.has(href) || text.length < 8) return
    // un nom de release contient résolution, codec ou langue (pas juste une année)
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
 * Stratégie D : sites "à fiches" (une page par film, avec ses torrents dedans).
 * La page de recherche ne liste que des titres : on garde les liens dont le texte
 * contient les mots cherchés. Les torrents sont lus ensuite sur chaque fiche.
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
 * Extrait les résultats d'une page de recherche.
 * query : texte cherché (sert à reconnaître les sites "à fiches")
 * @returns {{ results: Array, strategy: 'magnet'|'table'|'cards'|'links'|null }}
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

/** Titre de la page (pour les diagnostics) */
export function pageTitle (html) {
  const m = /<title[^>]*>([^<]{0,200})/i.exec(html)
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}

/** Sur une page de détail : magnet, sinon lien .torrent */
export function scrapeDetail (html, baseUrl) {
  const $ = cheerio.load(html)
  const magnet = $('a[href^="magnet:"]').toArray().map((a) => $(a).attr('href')).find((m) => infoHashFromMagnet(m))
  if (magnet) return { magnet }
  const torrentUrl = torrentLink($, $('body'), baseUrl)
  return torrentUrl ? { torrentUrl } : null
}

/** Infos utiles de la page d'accueil pour détecter la recherche */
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
    // signe "recherche" dans le formulaire : priorité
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

/** Gabarit d'URL depuis une description OpenSearch */
export function parseOpenSearch (xml) {
  const $ = cheerio.load(xml, { xml: true })
  let tpl = null
  $('Url').each((_, u) => {
    const type = $(u).attr('type') || ''
    if (/text\/html/i.test(type) && !tpl) tpl = $(u).attr('template')
  })
  return tpl ? tpl.replace(/\{searchTerms\}/g, '{q}').replace(/\{[a-zA-Z:]+\?\}/g, '') : null
}
