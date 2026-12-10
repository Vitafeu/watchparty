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
  if (BrowserWindow.getAllWindows().length === 0 && app.isReady()) createMainWindow()
})
