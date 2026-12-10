/**
 * @file Resets WatchParty: settings, keys, sources, library, cache.
 * Downloaded movies are kept, unless `--films` is given.
 *
 * - `npm run reset`: app data
 * - `npm run reset -- --films`: app data and the movies folder
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const withFilms = process.argv.includes('--films')

// Same logic as Electron's app.getPath('appData')
const appData =
  process.platform === 'win32'
    ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')

// "watchparty" in development (package name), "WatchParty" once packaged
const dirs = [...new Set(['watchparty', 'WatchParty'].map((n) => path.join(appData, n)))].filter((d) =>
  fs.existsSync(d)
)

// Movies folder, read before anything is deleted
const filmDirs = new Set()
if (withFilms) {
  for (const d of dirs) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(d, 'settings.json'), 'utf8'))
      if (s.downloadDir) filmDirs.add(s.downloadDir)
    } catch {}
  }
  filmDirs.add(path.join(os.homedir(), 'Videos', 'WatchParty'))
}

/**
 * Deletes a folder, explaining the usual failure (app still open on Windows).
 *
 * @param {string} dir Folder.
 */
function remove (dir) {
  if (!fs.existsSync(dir)) return
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
    console.log('✔ deleted', dir)
  } catch (e) {
    console.error(`✖ ${dir}: ${e.code || e.message}`)
    if (e.code === 'EBUSY' || e.code === 'EPERM') console.error('  Close WatchParty, then run the command again.')
    process.exitCode = 1
  }
}

if (!dirs.length && !filmDirs.size) console.log('Nothing to delete, the app is already reset.')
dirs.forEach(remove)
filmDirs.forEach(remove)
if (!withFilms) console.log('Movies kept (add -- --films to delete them too).')
