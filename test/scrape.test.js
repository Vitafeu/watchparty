/**
 * @file Tests of the generic scraping, site detection, Torznab and Prowlarr parsing.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrapeResults, scrapeHome, scrapeDetail, parseOpenSearch } from '../src/main/sources/html/scrape.js'
import { detectSource } from '../src/main/sources/html/detect.js'
import { infoHashFromMagnet } from '../src/main/sources/magnet.js'
import { parseResults, isCapsXml } from '../src/main/sources/torznab.js'

const H = 'c12fe1c06bba254a9dc9f519b335aa7c1367a88a'

const magnetPage = `
<table class="list">
  <thead><tr><th>Name</th><th>Size</th><th>SE</th><th>LE</th></tr></thead>
  <tbody>
    <tr><td><a href="/t/1">Big.Buck.Bunny.2008.1080p.BluRay.x264</a> <a href="magnet:?xt=urn:btih:${H}&dn=Big.Buck.Bunny.2008.1080p.BluRay.x264">m</a></td><td>1.2 GB</td><td>120</td><td>4</td></tr>
    <tr><td><a href="/t/2">Sintel.2010.720p.WEB-DL</a> <a href="magnet:?xt=urn:btih:${H.replace('c', 'd')}&dn=Sintel">m</a></td><td>700 MB</td><td>30</td><td>1</td></tr>
  </tbody>
</table>`

const tablePage = `
<table><tr><th>Torrent</th><th>Taille</th><th>Seeders</th><th>Leechers</th></tr>
<tr><td><a href="/cat/films">Films</a> <a href="/torrent/42/big-buck-bunny">Big.Buck.Bunny.2008.MULTi.1080p.BluRay.x265</a></td><td>2,1 Go</td><td>55</td><td>3</td></tr>
<tr><td><a href="/torrent/43/sintel">Sintel.2010.FRENCH.720p.WEBRip</a></td><td>900 Mo</td><td>12</td><td>0</td></tr>
<tr><td><a href="/torrent/44/tears">Tears.of.Steel.2012.1080p.WEB-DL</a></td><td>1.1 Go</td><td>8</td><td>2</td></tr>
</table>`

test('magnet strategy + SE/LE columns', () => {
  const { results, strategy } = scrapeResults(magnetPage, 'https://ex.test/search?q=x')
  assert.equal(strategy, 'magnet')
  assert.equal(results.length, 2)
  assert.equal(results[0].name, 'Big.Buck.Bunny.2008.1080p.BluRay.x264')
  assert.equal(results[0].seeders, 120)
  assert.equal(results[0].leechers, 4)
  assert.ok(results[0].size > 1024 ** 3)
  assert.equal(results[0].detailUrl, 'https://ex.test/t/1')
})

test('table strategy: magnet on the detail page', () => {
  const { results, strategy } = scrapeResults(tablePage, 'https://ex.test/recherche/x')
  assert.equal(strategy, 'table')
  assert.equal(results.length, 3)
  assert.equal(results[0].name, 'Big.Buck.Bunny.2008.MULTi.1080p.BluRay.x265')
  assert.equal(results[0].detailUrl, 'https://ex.test/torrent/42/big-buck-bunny')
  assert.equal(results[0].seeders, 55)
  assert.equal(results[1].leechers, 0)
})

test('detail page', () => {
  const d = scrapeDetail(`<a href="magnet:?xt=urn:btih:${H}">Magnet</a>`, 'https://ex.test/')
  assert.equal(infoHashFromMagnet(d.magnet), H)
})

test('home page: form and OpenSearch', () => {
  const home = scrapeHome(`<title>Ex</title><link rel="search" type="application/opensearchdescription+xml" href="/os.xml">
    <form action="/search" method="get"><input name="q"><input type="hidden" name="cat" value="all"></form>`, 'https://ex.test/')
  assert.equal(home.openSearch, 'https://ex.test/os.xml')
  assert.equal(home.formTemplates[0], 'https://ex.test/search?cat=all&q={q}')
  assert.equal(parseOpenSearch('<OpenSearchDescription><Url type="text/html" template="https://ex.test/s/{searchTerms}/{startPage?}"/></OpenSearchDescription>'), 'https://ex.test/s/{q}/')
})

test('full detection on a fake site', async () => {
  const pages = {
    'https://ex.test/': '<html><head><title>Ex Torrents</title></head><body>' + 'x'.repeat(300) + '<form action="/recherche" method="get"><input type="text" name="query"></form></body></html>',
    'https://ex.test/recherche?query=matrix': tablePage
  }
  const res = await detectSource('ex.test', {
    fetchPage: async (url) => {
      if (!(url in pages)) throw new Error('404 ' + url)
      return { html: pages[url], finalUrl: url }
    }
  })
  assert.equal(res.ok, true)
  assert.equal(res.type, 'html')
  assert.equal(res.searchUrl, 'https://ex.test/recherche?query={q}')
  assert.equal(res.name, 'Ex Torrents')
})

test('Torznab', () => {
  assert.ok(isCapsXml('<?xml version="1.0"?><caps><server title="Prowlarr"/></caps>'))
  const xml = `<?xml version="1.0"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
    <item><title>Big.Buck.Bunny.2008.1080p</title><link>http://localhost:9696/dl/1</link><size>1000</size>
      <torznab:attr name="seeders" value="10"/><torznab:attr name="peers" value="14"/>
      <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:${H}"/></item>
    <item><title>Sintel</title><enclosure url="http://localhost:9696/dl/2" length="500"/></item>
  </channel></rss>`
  const r = parseResults(xml)
  assert.equal(r.length, 2)
  assert.equal(r[0].seeders, 10)
  assert.equal(r[0].leechers, 4)
  assert.ok(r[0].magnet)
  assert.equal(r[1].torrentUrl, 'http://localhost:9696/dl/2')
  assert.equal(r[1].size, 500)
})

test('site with detail pages: movie links, then torrents on the page', async () => {
  const pages = {
    'https://fiches.test/': '<html><head><title>Fiches</title></head><body>' + 'x'.repeat(300) + '<form action="/browse" method="get"><input type="search" name="keyword"></form></body></html>',
    'https://fiches.test/browse?keyword=matrix': `<nav><a href="/genre/action">Action</a></nav>
      <div class="grid"><a href="/movie/the-matrix-1999"><img alt="The Matrix"></a><a href="/movie/the-matrix-1999">The Matrix (1999)</a>
      <a href="/movie/matrix-resurrections-2021">The Matrix Resurrections</a><a href="/browse?keyword=matrix&page=2">2</a></div>`,
    'https://fiches.test/movie/the-matrix-1999': `<h1>The Matrix</h1><div class="dl"><span>1080p</span><a href="magnet:?xt=urn:btih:${H}&dn=The.Matrix.1999.1080p.BluRay">1080p</a></div>`
  }
  const res = await detectSource('fiches.test', {
    fetchPage: async (url) => {
      if (!(url in pages)) throw Object.assign(new Error('HTTP 404'), { code: 'HTTP', status: 404 })
      return { html: pages[url], finalUrl: url }
    }
  })
  assert.equal(res.ok, true)
  assert.equal(res.strategy, 'links')
  assert.equal(res.searchUrl, 'https://fiches.test/browse?keyword={q}')
})

test('anti-bot check: failure explained', async () => {
  const res = await detectSource('protege.test', {
    fetchPage: async () => { throw Object.assign(new Error('Le site affiche une vérification anti-robot'), { code: 'CHALLENGE' }) }
  })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'challenge')
  assert.ok(res.tried.length >= 2)
})

test('Prowlarr: config.xml and results', async () => {
  const { parseConfigXml, mapResults, normalizeBase } = await import('../src/main/sources/prowlarr.js')
  const cfg = parseConfigXml('<Config><Port>9797</Port><UrlBase>prowlarr</UrlBase><ApiKey>0123456789abcdef0123456789abcdef</ApiKey></Config>')
  assert.deepEqual(cfg, { apiKey: '0123456789abcdef0123456789abcdef', url: 'http://localhost:9797/prowlarr' })
  assert.equal(parseConfigXml('<Config><ApiKey></ApiKey></Config>'), null)
  assert.equal(normalizeBase('localhost:9696/'), 'http://localhost:9696')
  const r = mapResults([
    { title: 'Big.Buck.Bunny.2008.1080p', protocol: 'torrent', size: 10, seeders: 5, leechers: 1, downloadUrl: 'http://localhost:9696/1/download?x', magnetUrl: 'http://localhost:9696/1/download?m', indexer: 'Libre', categories: [{ id: 2040 }] },
    { title: 'Big.Buck.Bunny.2008.720p', protocol: 'torrent', magnetUrl: `magnet:?xt=urn:btih:${H}`, categories: [2000] },
    { title: 'Album', protocol: 'torrent', downloadUrl: 'http://x/1', categories: [{ id: 3000 }] },
    { title: 'Usenet', protocol: 'usenet', downloadUrl: 'http://x/2' }
  ])
  assert.equal(r.length, 2)
  assert.equal(r[0].torrentUrl, 'http://localhost:9696/1/download?x')
  assert.equal(r[0].indexer, 'Libre')
  assert.ok(r[1].magnet)
})
