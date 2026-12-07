import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const target = process.argv[2] // 'win' ou 'linux'
const update = process.argv.includes('--update')

const DIRS = { win: 'vendor/mpv-win', linux: 'vendor/mpv-linux' }
const SUMS = 'vendor/checksums.json'

function fail (msg) {
  console.error('✖ ' + msg)
  process.exit(1)
}

function walk (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : [p]
  })
}

function sha256 (file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

const dir = DIRS[target]
if (!dir) fail('usage : node scripts/check-vendor.mjs <win|linux> [--update]')
if (!fs.existsSync(dir)) fail(`${dir} introuvable : télécharge ou compile mpv d'abord`)

const files = walk(dir)
const current = Object.fromEntries(
  files.map((f) => [f.split(path.sep).join('/'), sha256(f)])
)

const all = fs.existsSync(SUMS) ? JSON.parse(fs.readFileSync(SUMS, 'utf8')) : {}

if (update) {
  all[target] = current
  fs.writeFileSync(SUMS, JSON.stringify(all, null, 2) + '\n')
  console.log(`✔ empreintes enregistrées pour ${target} (${files.length} fichier(s))`)
  process.exit(0)
}

const expected = all[target]
if (!expected) {
  fail(`aucune empreinte enregistrée pour ${target} : lance « node scripts/check-vendor.mjs ${target} --update » après avoir vérifié le binaire`)
}

const keys = new Set([...Object.keys(current), ...Object.keys(expected)])
const bad = [...keys].filter((k) => current[k] !== expected[k])
if (bad.length) fail('fichiers modifiés, ajoutés ou manquants :\n  ' + bad.join('\n  '))

if (target === 'linux') {
  if (process.platform === 'win32') {
    console.warn('⚠ build Linux depuis Windows : le droit d\'exécution de mpv n\'est pas garanti, build plutôt sous Linux ou WSL')
  } else if (!(fs.statSync('vendor/mpv-linux/mpv').mode & 0o111)) {
    fail('vendor/mpv-linux/mpv n\'est pas exécutable (chmod +x)')
  }
}

console.log(`✔ ${dir} : ${files.length} fichier(s) conformes`)