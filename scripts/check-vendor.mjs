/**
 * @file Checks the mpv binaries bundled in `vendor/` against the recorded SHA-256 checksums,
 * so that a modified or unexpected file never ends up in an installer.
 *
 * Usage: `node scripts/check-vendor.mjs <win|linux> [--update]`
 * (`--update` records the current files after you have checked them yourself).
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const target = process.argv[2] // 'win' or 'linux'
const update = process.argv.includes('--update')

const DIRS = { win: 'vendor/mpv-win', linux: 'vendor/mpv-linux' }
const SUMS = 'vendor/checksums.json'

/**
 * Prints an error and exits with code 1.
 *
 * @param {string} msg Message.
 */
function fail (msg) {
  console.error('✖ ' + msg)
  process.exit(1)
}

/**
 * @param {string} dir Folder.
 * @returns {string[]} Every file under it, recursively.
 */
function walk (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : [p]
  })
}

/**
 * @param {string} file File path.
 * @returns {string} SHA-256 of its content, in hex.
 */
function sha256 (file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

const dir = DIRS[target]
if (!dir) fail('usage: node scripts/check-vendor.mjs <win|linux> [--update]')
if (!fs.existsSync(dir)) fail(`${dir} not found: download or build mpv first`)

const files = walk(dir)
const current = Object.fromEntries(
  files.map((f) => [f.split(path.sep).join('/'), sha256(f)])
)

const all = fs.existsSync(SUMS) ? JSON.parse(fs.readFileSync(SUMS, 'utf8')) : {}

if (update) {
  all[target] = current
  fs.writeFileSync(SUMS, JSON.stringify(all, null, 2) + '\n')
  console.log(`✔ checksums recorded for ${target} (${files.length} file(s))`)
  process.exit(0)
}

const expected = all[target]
if (!expected) {
  fail(`no checksums recorded for ${target}: run "node scripts/check-vendor.mjs ${target} --update" after checking the binary`)
}

const keys = new Set([...Object.keys(current), ...Object.keys(expected)])
const bad = [...keys].filter((k) => current[k] !== expected[k])
if (bad.length) fail('modified, added or missing files:\n  ' + bad.join('\n  '))

if (target === 'linux') {
  if (process.platform === 'win32') {
    console.warn('⚠ Linux build from Windows: the execute permission of mpv is not guaranteed, build on Linux or WSL instead')
  } else if (!(fs.statSync('vendor/mpv-linux/mpv').mode & 0o111)) {
    fail('vendor/mpv-linux/mpv is not executable (chmod +x)')
  }
}

console.log(`✔ ${dir}: ${files.length} file(s) match`)