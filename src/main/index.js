/**
 * @file Entry point of the main process.
 *
 * Creates the services and wires them together and to the interface.
 * The business logic lives in the imported modules.
 */

import { app, BrowserWindow, dialog, Notification } from 'electron'
import { captureLogs, buildDiagnostics } from './services/diagnostics.js'
import { Settings } from './services/settings.js'
import { Library } from './services/library.js'
import { Tmdb } from './services/tmdb.js'
import { SourceManager } from './sources/manager.js'
import { DownloadManager } from './torrent/downloads.js'
import { MpvPlayer } from './player/mpv.js'
import { Overlay } from './player/overlay.js'
import { SoloPlayback } from './player/solo.js'
import { WatchHistory } from './services/history.js'
import { SeriesUpdates } from './services/updates.js'
import { Updater } from './services/updater.js'
import { DiscordPresence } from './services/discord.js'
import { PartyController } from './party/controller.js'
import { warmUp } from './party/room.js'
import { createMainWindow } from './window.js'
import { registerIpc } from './ipc.js'
import { t, setLanguage } from './i18n.js'
import { normalizeCode, formatCode } from './party/code.js'
import path from 'node:path'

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

// The last lines of the log go in the diagnostic report (Settings > About)
captureLogs()

// Windows: notifications need the id of the app
if (process.platform === 'win32') app.setAppUserModelId('ch.vitafeu.watchparty')

// Every page and helper process runs in the Chromium sandbox, unless it was turned off with
// --no-sandbox: in a container running as root, or by the AppImage launcher on a Linux system
// without user namespaces (the only way the sandbox can work in an AppImage)
const SANDBOX = !app.commandLine.hasSwitch('no-sandbox')
if (SANDBOX) app.enableSandbox()
console.log('[main] Chromium sandbox:', SANDBOX ? 'on' : 'off (--no-sandbox)')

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

// --- Invitation links: watchparty://join/<room code> ---
const PROTOCOL = 'watchparty'
if (process.defaultApp) {
  // Development: Electron must be given the path of the app
  if (process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])])
} else {
  app.setAsDefaultProtocolClient(PROTOCOL)
}

/**
 * Room code of an invitation link found in command-line arguments.
 *
 * @param {string[]} argv Arguments (the system passes the link as one of them).
 * @returns {string|null} Formatted room code, or null.
 */
function inviteFrom (argv) {
  const link = argv.find((a) => typeof a === 'string' && a.toLowerCase().startsWith(PROTOCOL + '://'))
  if (!link) return null
  try {
    const u = new URL(link)
    if (u.hostname !== 'join') return null
    const code = normalizeCode(decodeURIComponent(u.pathname.replace(/^\/+|\/+$/g, '')))
    return code ? formatCode(code) : null
  } catch {
    return null
  }
}
// Invitation that started the app, given to the interface when it asks for it
let pendingInvite = inviteFrom(process.argv)

/**
 * Sends an event to the interface, if the window is still open.
 *
 * @param {string} channel Event name (see `EVENTS` in the preload script).
 * @param {*} data Payload.
 */
function send (channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data)
}

app.on('second-instance', (_e, argv) => {
  const code = inviteFrom(argv)
  if (code) {
    pendingInvite = code
    send('invite', code)
  }
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
})
// macOS gives links through this event
app.on('open-url', (e, url) => {
  e.preventDefault()
  const code = inviteFrom([url])
  if (!code) return
  pendingInvite = code
  send('invite', code)
})

app.whenReady().then(async () => {
  const settings = await new Settings().load()
  setLanguage(settings.get().ui.language)
  settings.on('change', (d) => setLanguage(d.ui.language))
  const library = new Library(settings)
  await library.init()
  const tmdb = new Tmdb(settings)
  const sources = new SourceManager(settings)
  const downloads = new DownloadManager({ settings, library })
  // The window opens in full screen unless turned off in the settings
  const player = new MpvPlayer({ fullscreen: () => settings.get().prefs.fullscreen !== false })
  const overlay = new Overlay(player)
  const history = new WatchHistory().load()
  const party = new PartyController({ settings, library, downloads, sources, player, history, overlay, version: app.getVersion() })
  const solo = new SoloPlayback({ player, library, history, overlay, inParty: () => party.active })
  // Positions are recorded while the player plays, solo or in a room
  player.on('state', (s) => history.update(s))
  player.on('close', () => history.commit())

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
  party.on('reaction', (r) => send('reaction', r))
  history.on('change', () => send('history', history.list()))
  // New episodes of the series in My list: home page row, notification and toast
  const updates = new SeriesUpdates({ settings, tmdb })
  updates.on('change', () => send('updates', updates.list()))
  updates.on('new', (items) => {
    for (const it of items.slice(0, 3)) {
      const code = 'S' + String(it.season).padStart(2, '0') + 'E' + String(it.episode).padStart(2, '0')
      const text = t('updates.toast', { title: it.title, code })
      send('toast', { kind: 'ok', text })
      if (Notification.isSupported()) {
        const n = new Notification({ title: t('updates.notifTitle'), body: text, silent: true })
        n.on('click', () => {
          if (!win) return
          if (win.isMinimized()) win.restore()
          win.focus()
        })
        n.show()
      }
    }
  })
  updates.start()
  // What the user watches, on their Discord profile (if turned on)
  const discord = new DiscordPresence({ settings, player, party, solo, library })
  discord.start()
  // New versions of the app (GitHub releases)
  const updater = new Updater()
  updater.on('change', (s) => send('update', s))
  updater.start()
  player.on('state', (s) => send('player', { open: true, ...s }))
  player.on('close', () => send('player', { open: false }))
  player.on('error', (e) => send('toast', { kind: 'error', text: e }))

  registerIpc({
    settings, library, downloads, sources, tmdb, party, player, history, solo, updates, updater, getWin,
    diagnostics: () => buildDiagnostics({ settings, library, downloads, party, updater, discord }),
    // The interface takes the invitation once (it only prefills the code: joining stays a click)
    takeInvite: () => {
      const c = pendingInvite
      pendingInvite = null
      return c
    }
  })

  warmUp()
  win = createMainWindow()
  win.on('closed', () => { win = null })

  downloads.resumeInterrupted(library.interrupted ?? [])
  // Genres for the library filters, for items recorded without them (then for new ones)
  setTimeout(() => library.backfillGenres(tmdb).catch(() => {}), 15_000)
  let genresTimer = null
  library.on('change', () => {
    clearTimeout(genresTimer)
    genresTimer = setTimeout(() => library.backfillGenres(tmdb).catch(() => {}), 20_000)
  })

  let quitting = false
  app.on('before-quit', () => {
    if (quitting) return // (again after the settings were written, see will-quit)
    quitting = true
    history.commit()
    history.flush()
    player.quit()
    party.leave().catch(() => {})
    downloads.destroy().catch(() => {})
  })
  // Settings are written asynchronously (encryption of the secrets): wait for the last write
  let settingsFlushed = false
  app.on('will-quit', (e) => {
    if (settingsFlushed) return
    settingsFlushed = true
    e.preventDefault()
    Promise.race([settings.flush(), new Promise((resolve) => setTimeout(resolve, 2000))]).finally(() => app.quit())
  })
})

app.on('window-all-closed', () => app.quit())
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && app.isReady()) {
    win = createMainWindow()
    win.on('closed', () => { win = null })
  }
})
