// Remet WatchParty à zéro : réglages, clés, sources, bibliothèque, cache.
// Les films téléchargés sont gardés, sauf avec --films.
//   npm run reset            → données de l'app
//   npm run reset -- --films → données + dossier de téléchargement
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const withFilms = process.argv.includes('--films')

// même logique qu'Electron pour app.getPath('appData')
const appData =
  process.platform === 'win32'
    ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')

// « watchparty » en dev (nom du package), « WatchParty » une fois packagée
const dirs = [...new Set(['watchparty', 'WatchParty'].map((n) => path.join(appData, n)))].filter((d) =>
  fs.existsSync(d)
)

// dossier de téléchargement, lu avant de tout effacer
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

function remove(dir) {
  if (!fs.existsSync(dir)) return
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
    console.log('✔ supprimé', dir)
  } catch (e) {
    console.error(`✖ ${dir} : ${e.code || e.message}`)
    if (e.code === 'EBUSY' || e.code === 'EPERM') console.error('  Ferme WatchParty puis relance la commande.')
    process.exitCode = 1
  }
}

if (!dirs.length && !filmDirs.size) console.log('Rien à supprimer, l’app est déjà à zéro.')
dirs.forEach(remove)
filmDirs.forEach(remove)
if (!withFilms) console.log('Films conservés (ajoute -- --films pour les supprimer aussi).')
