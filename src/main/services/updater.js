/**
 * @file Automatic updates from the GitHub releases of the project (electron-updater).
 *
 * Only in an installed app (NSIS on Windows, AppImage on Linux): a new version is downloaded in
 * the background, checked against the SHA-512 published with it, and installed when the user
 * restarts (or when the app quits). Nothing happens in development.
 */

import { app } from 'electron'
import { EventEmitter } from 'node:events'
import electronUpdater from 'electron-updater'

const { autoUpdater } = electronUpdater

const FIRST_CHECK = 30_000 // ms after startup
const EVERY = 6 * 60 * 60 * 1000 // ms between two checks

/**
 * State of the updates, for the interface.
 *
 * @fires Updater#change With {@link Updater#state}.
 */
export class Updater extends EventEmitter {
  constructor () {
    super()
    // idle | unsupported | checking | latest | downloading | ready | error
    this.state = { status: app.isPackaged ? 'idle' : 'unsupported', version: null, progress: 0, error: null, current: app.getVersion() }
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
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false
    autoUpdater.logger = { info: (m) => console.log('[update]', m), warn: (m) => console.log('[update]', m), error: (m) => console.log('[update]', m), debug: () => {} }

    autoUpdater.on('checking-for-update', () => this.#set({ status: 'checking', error: null }))
    autoUpdater.on('update-not-available', () => this.#set({ status: 'latest' }))
    autoUpdater.on('update-available', (info) => this.#set({ status: 'downloading', version: info.version, progress: 0 }))
    autoUpdater.on('download-progress', (p) => this.#set({ status: 'downloading', progress: Math.max(0, Math.min(1, (p.percent ?? 0) / 100)) }))
    autoUpdater.on('update-downloaded', (info) => this.#set({ status: 'ready', version: info.version, progress: 1 }))
    autoUpdater.on('error', (e) => this.#fail(e))

    setTimeout(() => this.check(), FIRST_CHECK)
    this.timer = setInterval(() => this.check(), EVERY)
  }

  /** Looks for a new version now. */
  async check () {
    if (!this.supported || this.state.status === 'downloading' || this.state.status === 'ready') return this.state
    try {
      await autoUpdater.checkForUpdates()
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
