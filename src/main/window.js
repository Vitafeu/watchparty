/**
 * @file Main window, locked down: no navigation, no new windows, no web permissions.
 */

import { BrowserWindow, session } from 'electron'
import path from 'node:path'

// Folder of out/main once built
const here = import.meta.dirname

/**
 * Creates the main window and loads the interface (dev server or built files).
 *
 * @returns {Electron.BrowserWindow} The window, shown once its first frame is ready.
 */
export function createMainWindow () {
  // No web permission, except copying the room code to the clipboard
  const allowed = (perm) => perm === 'clipboard-sanitized-write'
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed(perm)))
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => allowed(perm))
  session.defaultSession.on('will-download', (e) => e.preventDefault())

  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#0a0b10',
    autoHideMenuBar: true,
    title: 'WatchParty',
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
