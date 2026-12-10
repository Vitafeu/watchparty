// Fenêtre principale, verrouillée : pas de navigation, pas de nouvelle fenêtre,
// aucune permission web.

import { BrowserWindow, session } from 'electron'
import path from 'node:path'

// dossier de out/main une fois compilé
const here = import.meta.dirname

export function createMainWindow () {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))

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
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(here, '../renderer/index.html'))
  }
  return win
}
