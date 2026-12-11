/**
 * @file Main window, locked down: no navigation, no new windows, no web permissions.
 */

import { BrowserWindow, session } from 'electron'
import path from 'node:path'
import icon from '../../resources/icon.png?asset'

// Folder of out/main once built
const here = import.meta.dirname

/**
 * Creates the main window and loads the interface (dev server or built files).
 *
 * @returns {Electron.BrowserWindow} The window, shown once its first frame is ready.
 */
export function createMainWindow () {
  let win = null
  // No web permission, except copying the room code to the clipboard and the microphone
  // (voice chat), and only for the app page: never the camera or the screen
  const allowed = (wc, perm, details = {}) => {
    if (perm === 'clipboard-sanitized-write') return true
    if (perm !== 'media' || wc !== win?.webContents) return false
    const types = details.mediaTypes ?? (details.mediaType ? [details.mediaType] : [])
    return types.length > 0 && types.every((t) => t === 'audio')
  }
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(allowed(wc, perm, details)))
  session.defaultSession.setPermissionCheckHandler((wc, perm, _origin, details) => allowed(wc, perm, details))
  session.defaultSession.on('will-download', (e) => e.preventDefault())

  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#160c10',
    autoHideMenuBar: true,
    title: 'WatchParty',
    // Windows takes the icon of the .exe; Linux needs it on the window
    icon,
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      navigateOnDragDrop: false
    }
  })

  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // The interface is a single page: any other URL is refused
  const stay = (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  }
  win.webContents.on('will-navigate', stay)
  win.webContents.on('will-redirect', stay)

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(here, '../renderer/index.html'))
  }
  return win
}
