// Fenêtre principale, verrouillée : pas de navigation, pas de nouvelle fenêtre,
// aucune permission web.

import { BrowserWindow, session } from 'electron'
import path from 'node:path'

// dossier de out/main une fois compilé
const here = import.meta.dirname

export function createMainWindow () {
  // aucune permission web, sauf copier le code de la room dans le presse-papiers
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
