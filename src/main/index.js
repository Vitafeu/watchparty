// Point d'entrée du processus principal : crée les services, les relie entre eux
// et à l'interface. La logique métier vit dans les modules importés.

import { app, BrowserWindow } from 'electron'
import { Settings } from './services/settings.js'
import { Library } from './services/library.js'
import { Tmdb } from './services/tmdb.js'
import { SourceManager } from './sources/manager.js'
import { DownloadManager } from './torrent/downloads.js'
import { MpvPlayer } from './player/mpv.js'
import { PartyController } from './party/controller.js'
import { warmUp } from './party/room.js'
import { createMainWindow } from './window.js'
import { registerIpc } from './ipc.js'
import { t, setLanguage } from './i18n.js'

// une seule instance : les ports torrent et le socket mpv ne se partagent pas
if (!app.requestSingleInstanceLock()) app.quit()

// Toutes les pages et les processus auxiliaires tournent dans le bac à sable de Chromium
// (sauf si on le désactive explicitement avec --no-sandbox, ex. conteneur lancé en root)
if (!app.commandLine.hasSwitch('no-sandbox')) app.enableSandbox()

// Règles communes à toutes les pages : pas de nouvelle fenêtre, pas de <webview>,
// et uniquement du http(s) pour les fenêtres des sources (pas de file://, ni de
// protocoles qui lanceraient une autre application)
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', (e) => e.preventDefault())
  const httpOnly = (e, url) => {
    if (contents === win?.webContents) return // la fenêtre principale a ses propres règles
    if (!/^https?:\/\//i.test(url)) e.preventDefault()
  }
  contents.on('will-navigate', httpOnly)
  contents.on('will-redirect', httpOnly)
})

let win = null
const getWin = () => win

function send (channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data)
}

app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
})

app.whenReady().then(async () => {
  const settings = new Settings().load()
  setLanguage(settings.get().ui.language)
  settings.on('change', (d) => setLanguage(d.ui.language))
  const library = new Library(settings)
  await library.init()
  const tmdb = new Tmdb(settings)
  const sources = new SourceManager(settings)
  const downloads = new DownloadManager({ settings, library })
  const player = new MpvPlayer()
  const party = new PartyController({ settings, library, downloads, sources, player })

  // --- événements vers l'interface ---
  settings.on('change', () => send('settings', settings.publicView()))
  library.on('change', () => send('library', library.list()))
  downloads.on('change', () => send('downloads', downloads.snapshot()))
  downloads.on('error', (e) => send('toast', { kind: 'error', text: e }))
  downloads.on('completed', (ih) => {
    const title = library.get(ih)?.meta?.title ?? t('toast.aMovie')
    send('toast', { kind: 'ok', text: t('toast.ready', { title }) })
  })
  party.on('state', (s) => send('party', s))
  player.on('state', (s) => send('player', { open: true, ...s }))
  player.on('close', () => send('player', { open: false }))
  player.on('error', (e) => send('toast', { kind: 'error', text: e }))

  registerIpc({ settings, library, downloads, sources, tmdb, party, player, getWin })

  warmUp()
  win = createMainWindow()
  win.on('closed', () => { win = null })

  downloads.resumeInterrupted(library.interrupted ?? [])

  app.on('before-quit', () => {
    player.quit()
    party.leave().catch(() => {})
    downloads.destroy().catch(() => {})
  })
})

app.on('window-all-closed', () => app.quit())
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && app.isReady()) {
    win = createMainWindow()
    win.on('closed', () => { win = null })
  }
})
