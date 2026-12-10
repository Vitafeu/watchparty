/**
 * @file Checks that every translation key used in the code exists in English, and that
 * every language has exactly the same keys. Also lists unused keys.
 *
 * Usage: `npm run check:i18n`
 */

import fs from 'node:fs'
import path from 'node:path'
import en from '../src/shared/i18n/en.js'
import fr from '../src/shared/i18n/fr.js'
import de from '../src/shared/i18n/de.js'
import es from '../src/shared/i18n/es.js'

// Keys built at runtime (`t('nav.' + id)`): prefix -> possible endings
const DYNAMIC = {
  'home.row.': ['trending', 'now', 'popular', 'top', 'tvTrending', 'tvPopular'],
  'lang.': ['fr', 'en', 'de', 'it', 'es', 'multi', 'vostfr', 'orig'],
  'nav.': ['home', 'search', 'library', 'downloads', 'party', 'settings'],
  'party.conn.': ['connecting', 'searching', 'ready'],
  'party.member.': ['idle', 'metadata', 'done'],
  'party.net.': ['online', 'room', 'offline'],
  'party.remote.': ['play', 'pause', 'seek'],
  'prefs.audio.': ['en', 'fr', 'orig', 'any'],
  'sources.step.': ['home', 'search', 'detail', 'torznab', 'opensearch'],
  'sources.tip.': ['challenge', 'network', 'blocked', 'noresults'],
  'status.': ['downloading', 'paused', 'error']
}
// Keys used outside of a t('...') call
const EXTRA = ['reason.seeded', 'reason.screenFit', 'reason.language', 'reason.cam']

/**
 * @param {string} dir Folder.
 * @returns {string[]} JavaScript files under it, recursively.
 */
function walk (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.(jsx?|mjs)$/.test(e.name) ? [p] : []
  })
}

const used = new Set(EXTRA)
for (const f of [...walk('src/main'), ...walk('src/renderer/src')]) {
  const src = fs.readFileSync(f, 'utf8')
  for (const m of src.matchAll(/\bt\(\s*'([^']+)'/g)) {
    const k = m[1]
    if (k.endsWith('.')) for (const v of DYNAMIC[k] ?? []) used.add(k + v)
    else used.add(k)
  }
  for (const m of src.matchAll(/\bt\(\s*[^'(),]+\s*\?\s*'([^']+)'\s*:\s*'([^']+)'/g)) used.add(m[1]).add(m[2])
  // Keys returned as { key: '…' } objects and translated elsewhere
  for (const m of src.matchAll(/\bkey:\s*'([a-z]+\.[A-Za-z.]+)'/g)) used.add(m[1])
}

const has = (dict, k) => k in dict || (k + '_one') in dict || (k + '_other') in dict
let errors = 0
for (const k of used) if (!has(en, k)) { console.log('missing in English:', k); errors++ }
for (const [name, dict] of Object.entries({ fr, de, es })) {
  for (const k of Object.keys(en)) if (!(k in dict)) { console.log(`missing in ${name}:`, k); errors++ }
  for (const k of Object.keys(dict)) if (!(k in en)) { console.log(`extra key in ${name}:`, k); errors++ }
}
const unused = Object.keys(en).filter((k) => !used.has(k.replace(/_(one|other)$/, '')))
if (unused.length) console.log('unused keys:', unused.join(', '))
console.log(errors ? `✖ ${errors} problem(s)` : `✔ ${Object.keys(en).length} keys, 4 complete languages`)
process.exit(errors ? 1 : 0)
