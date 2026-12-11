/**
 * @file Entry point of the main process.
 *
 * Creates the services and wires them together and to the interface.
 * The business logic lives in the imported modules.
 */

import { app, BrowserWindow, dialog } from 'electron'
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

// Single instance: the torrent ports and the mpv socket cannot be shared
if (!app.requestSingleInstanceLock()) app.quit()

// A peer that drops its connection is normal on a P2P network. Some sockets of the torrent
// libraries (uTP in particular) report it as an error nobody listens to, which would end up
// in Electron's "JavaScript error" dialog: those are only logged. Any other error is still
// shown, as Electron would.
const PEER_ERROR = /^(UTP_|ECONNRESET$|ECONNREFUSED$|EPIPE$|ETIMEDOUT$|EHOSTUNREACH$|ENETUNREACH$|EADDRNOTAVAIL$)/
process.on('uncaughtException', (err) => {
  const code = String(err?.code ?? err?.message ?? '')
  if (PEER_ERROR.test(code)) return console.log('[net] peer connection error ignored:', code)
  console.error('[main] uncaught exception:', err)
  try {
    dialog.showErrorBox('WatchParty', String(err?.stack ?? err))
  } catch {}
})

// Every page and helper process runs in the Chromium sandbox
// (unless explicitly disabled with --no-sandbox, e.g. in a container running as root)
if (!app.commandLine.hasSwitch('no-sandbox')) app.enableSandbox()

// Rules shared by every page: no new window, no <webview>, and only http(s) for the
// source windows (no file://, and no protocol that would launch another application)
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', (e) => e.preventDefault())
  const httpOnly = (e, url) => {
    if (contents === win?.webContents) return // the main window has its own rules
    if (!/^https?:\/\//i.test(url)) e.preventDefault()
  }
  contents.on('will-navigate', httpOnly)
  contents.on('will-redirect', httpOnly)
})

let win = null
const getWin = () => win

/**
 * Sends an event to the interface, if the window is still open.
 *
 * @param {string} channel Event name (see `EVENTS` in the preload script).
 * @param {*} data Payload.
 */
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

  // --- Events sent to the interface ---
  settings.on('change', () => send('settings', settings.publicView()))
  library.on('change', () => send('library', library.list()))
  downloads.on('change', () => send('downloads', downloads.snapshot()))
  downloads.on('error', (e) => send('toast', { kind: 'error', text: e }))
  downloads.on('completed', (ih) => {
    const title = library.get(ih)?.meta?.title ?? t('toast.aMovie')
    send('toast', { kind: 'ok', text: t('toast.ready', { title }) })
  })
  party.on('state', (s) => send('party', s))
  party.on('voice-in', (id, data) => send('voice', { id, data }))
  party.on('voice-leave', (id) => send('voice', { id, left: true }))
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
