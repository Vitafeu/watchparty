/**
 * @file Automatic updates from the GitHub releases of the project (electron-updater).
 *
 * Only in an installed app (NSIS on Windows, AppImage on Linux): a few seconds after launch (then
 * every 6 hours) the app looks for a new version and asks the user. If they accept, it is
 * downloaded, checked against the SHA-512 published with it, and installed on restart.
 * Nothing happens in development.
 */

import { app } from 'electron'
import { EventEmitter } from 'node:events'
import electronUpdater from 'electron-updater'

const { autoUpdater } = electronUpdater

/**
 * @param {string|Array|null} notes Release notes from GitHub (HTML, or a list per version).
 * @returns {string} Plain text, short enough for a dialog.
 */
function plainNotes (notes) {
  const html = Array.isArray(notes) ? notes.map((n) => n.note ?? '').join('\n') : String(notes ?? '')
  return html
    .replace(/<\/(p|li|h[1-6]|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 3000)
}

const FIRST_CHECK = 2000 // ms after startup
const EVERY = 6 * 60 * 60 * 1000 // ms between two checks

/**
 * State of the updates, for the interface.
 *
 * @fires Updater#change With {@link Updater#state}.
 */
export class Updater extends EventEmitter {
  constructor () {
    super()
    // idle | unsupported | checking | latest | available | downloading | ready | error
    this.state = { status: app.isPackaged ? 'idle' : 'unsupported', version: null, notes: '', progress: 0, error: null, current: app.getVersion() }
    this.timer = null
  }

  /**
   * @returns {boolean} True when this copy of the app can update itself (installed app; on Linux,
   *   only the AppImage).
   */
  get supported () {
    if (!app.isPackaged) return false
    if (process.platform === 'linux') return !!process.env.APPIMAGE
    return process.platform === 'win32'
  }

  /** Starts the regular checks. */
  start () {
    if (!this.supported) {
      this.#set({ status: 'unsupported' })
      return
    }
    // The user is asked first (see the interface); once downloaded, it installs on restart or on quit
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false
    autoUpdater.logger = { info: (m) => console.log('[update]', m), warn: (m) => console.log('[update]', m), error: (m) => console.log('[update]', m), debug: () => {} }

    autoUpdater.on('checking-for-update', () => this.#set({ status: 'checking', error: null }))
    autoUpdater.on('update-not-available', () => this.#set({ status: 'latest' }))
    autoUpdater.on('update-available', (info) => this.#set({ status: 'available', version: info.version, notes: plainNotes(info.releaseNotes), progress: 0 }))
    autoUpdater.on('download-progress', (p) => this.#set({ status: 'downloading', progress: Math.max(0, Math.min(1, (p.percent ?? 0) / 100)) }))
    autoUpdater.on('update-downloaded', (info) => this.#set({ status: 'ready', version: info.version, progress: 1 }))
    autoUpdater.on('error', (e) => this.#fail(e))

    setTimeout(() => this.check(), FIRST_CHECK)
    this.timer = setInterval(() => this.check(), EVERY)
  }

  /** Looks for a new version now. */
  async check () {
    if (!this.supported || ['checking', 'downloading', 'ready'].includes(this.state.status)) return this.state
    try {
      await autoUpdater.checkForUpdates()
    } catch (e) {
      this.#fail(e)
    }
    return this.state
  }

  /** Downloads the new version the user accepted. */
  async download () {
    if (this.state.status !== 'available') return this.state
    this.#set({ status: 'downloading', progress: 0 })
    try {
      await autoUpdater.downloadUpdate()
    } catch (e) {
      this.#fail(e)
    }
    return this.state
  }

  /** Restarts the app on the downloaded version. */
  install () {
    if (this.state.status !== 'ready') return
    // Silent install on Windows, then the app starts again
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
  }

  /**
   * @param {*} e Error of the updater.
   */
  #fail (e) {
    const msg = String(e?.message ?? e).split('\n')[0].slice(0, 300)
    // Nothing published yet (or only drafts): that is not an error for the user
    if (/No published versions/i.test(msg)) return this.#set({ status: 'latest', error: null })
    this.#set({ status: 'error', error: msg })
  }

  /**
   * @param {object} patch Fields of the state to change.
   */
  #set (patch) {
    this.state = { ...this.state, ...patch }
    this.emit('change', this.state)
  }
}
