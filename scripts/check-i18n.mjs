// Vérifie que toutes les clés utilisées existent en anglais et que chaque langue est complète.
// Usage : node scripts/check-i18n.mjs
import fs from 'node:fs'
import path from 'node:path'
import en from '../src/shared/i18n/en.js'
import fr from '../src/shared/i18n/fr.js'
import de from '../src/shared/i18n/de.js'
import es from '../src/shared/i18n/es.js'

const DYNAMIC = {
  'home.row.': ['trending', 'now', 'popular', 'top'],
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
const EXTRA = ['reason.seeded', 'reason.screenFit', 'reason.language', 'reason.cam']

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
  // clés renvoyées sous forme d'objet { key: '…' } puis traduites ailleurs
  for (const m of src.matchAll(/\bkey:\s*'([a-z]+\.[A-Za-z.]+)'/g)) used.add(m[1])
}

const has = (dict, k) => k in dict || (k + '_one') in dict || (k + '_other') in dict
let errors = 0
for (const k of used) if (!has(en, k)) { console.log('manque en anglais :', k); errors++ }
for (const [name, dict] of Object.entries({ fr, de, es })) {
  for (const k of Object.keys(en)) if (!(k in dict)) { console.log(`manque en ${name} :`, k); errors++ }
  for (const k of Object.keys(dict)) if (!(k in en)) { console.log(`clé en trop en ${name} :`, k); errors++ }
}
const unused = Object.keys(en).filter((k) => !used.has(k.replace(/_(one|other)$/, '')))
if (unused.length) console.log('clés non utilisées :', unused.join(', '))
console.log(errors ? `✖ ${errors} problème(s)` : `✔ ${Object.keys(en).length} clés, 4 langues complètes`)
process.exit(errors ? 1 : 0)
