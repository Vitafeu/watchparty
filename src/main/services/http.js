/**
 * @file Network access of the main process.
 *
 * - {@link request}, {@link fetchText}, {@link fetchJson}: direct requests, with size and time limits.
 * - {@link renderPage}: loads a page in a hidden window (sites that build the page in
 *   JavaScript, or that show a "Just a moment..." check).
 *
 * Torrent sources have their own session (cookies kept apart from the app).
 */

import { BrowserWindow, session, net } from 'electron'
import { t } from '../i18n.js'

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const PARTITION = 'persist:sources'
const MAX_BYTES = 5 * 1024 * 1024
const CHALLENGE_RE = /just a moment|un instant|checking your browser|attention required|ddos-guard|please wait/i

let sourcesSession = null

/**
 * Session of the torrent sources, created on first use.
 *
 * @returns {Electron.Session} Persistent session `persist:sources`.
 */
function srcSession () {
  if (sourcesSession) return sourcesSession
  sourcesSession = session.fromPartition(PARTITION)
  sourcesSession.setUserAgent(UA, 'fr-FR,fr;q=0.9,en;q=0.8')
  // No permission (camera, notifications...) and no automatic download
  sourcesSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  sourcesSession.setPermissionCheckHandler(() => false)
  sourcesSession.on('will-download', (e) => e.preventDefault())
  return sourcesSession
}

/**
 * @param {number} ms Delay in milliseconds.
 * @returns {Promise<void>} Resolves after the delay.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Typed network error. */
export class FetchError extends Error {
  /**
   * @param {'CHALLENGE'|'HTTP'|'NETWORK'|'TIMEOUT'} code Kind of failure.
   * @param {string} message Readable message.
   * @param {object} [extra] Extra fields copied onto the error (e.g. `status`).
   */
  constructor (code, message, extra = {}) {
    super(message)
    this.code = code
    Object.assign(this, extra)
  }
}

const CHALLENGE_BODY_RE = /challenge-platform|cf-chl-|__cf_chl|turnstile|ddos-guard|captcha-delivery|px-captcha|hcaptcha|recaptcha/i

/**
 * Plain-language message for the most common Chromium network errors.
 *
 * @param {number} code Chromium error code (negative).
 * @param {string} [desc] Chromium description, used for other codes.
 * @returns {string} Translated message.
 */
function netMessage (code, desc) {
  if (code === -105) return t('net.dns')
  if (code === -202 || code === -200 || code === -201) return t('net.cert')
  if (code === -118 || code === -7) return t('net.noResponse')
  if (code === -102 || code === -101 || code === -100) return t('net.refused')
  return desc || t('net.loadFailed')
}

/**
 * @param {string} url Address to load.
 * @returns {URL} Parsed address.
 * @throws {Error} If it is not an http(s) address.
 */
function checkUrl (url) {
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol)) throw new Error(t('err.notHttp'))
  return u
}

/**
 * Reads a response body, stopping as soon as it exceeds a size.
 *
 * @param {Response} res Fetch response.
 * @param {number} max Maximum size in bytes.
 * @returns {Promise<Buffer>} Body.
 * @throws {Error} If the body is too large.
 */
async function readLimited (res, max) {
  const len = Number(res.headers.get('content-length') || 0)
  if (len > max) throw new Error(t('net.tooLarge'))
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > max) {
      reader.cancel().catch(() => {})
      throw new Error(t('net.tooLarge'))
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/**
 * Direct request.
 *
 * @param {string} url http(s) address.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.forSources=true] Use the sources session (cookies shared with {@link renderPage}).
 * @param {number} [opts.timeout=15000] Time limit in milliseconds.
 * @param {number} [opts.maxBytes] Maximum body size.
 * @param {Record<string, string>} [opts.headers] Extra headers.
 * @param {'follow'|'manual'} [opts.redirect='follow'] With `'manual'`, a redirection is returned as
 *   `{ redirect }` instead of being followed (useful for links that redirect to a magnet).
 * @returns {Promise<{ body: Buffer, status: number, finalUrl: string, type: string }|{ redirect: string, status: number, finalUrl: string }>}
 * @throws {FetchError} On network error, timeout, HTTP error or anti-bot check.
 */
export async function request (url, { forSources = true, timeout = 15000, maxBytes = MAX_BYTES, headers = {}, redirect = 'follow' } = {}) {
  checkUrl(url)
  // Electron's fetch cancels redirections in 'manual' mode ("Redirect was cancelled"):
  // in that case Node's fetch is used, which does return the 3xx response and its Location
  // (essential for Prowlarr/Jackett, whose links redirect to a magnet).
  const fetcher = redirect === 'manual'
    ? globalThis.fetch
    : forSources ? srcSession().fetch.bind(srcSession()) : net.fetch
  let res
  try {
    res = await fetcher(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', ...headers },
      redirect,
      signal: AbortSignal.timeout(timeout)
    })
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new FetchError('TIMEOUT', t('net.timeout'))
    const m = /ERR_[A-Z_]+/.exec(e?.message ?? '')
    if (m?.[0] === 'ERR_CERT_AUTHORITY_INVALID' || m?.[0]?.startsWith('ERR_CERT')) throw new FetchError('NETWORK', netMessage(-202))
    if (m?.[0] === 'ERR_NAME_NOT_RESOLVED') throw new FetchError('NETWORK', netMessage(-105))
    throw new FetchError('NETWORK', e?.message ?? t('net.error'))
  }
  if (redirect === 'manual' && res.status >= 300 && res.status < 400) {
    return { redirect: res.headers.get('location'), status: res.status, finalUrl: url }
  }
  if (!res.ok) {
    // 403 / 503 with an anti-bot check page (Cloudflare, DDoS-Guard...)
    if ([403, 429, 503].includes(res.status)) {
      const text = (await readLimited(res, 512 * 1024).catch(() => Buffer.alloc(0))).toString('utf8')
      if (res.headers.get('cf-mitigated') || CHALLENGE_BODY_RE.test(text) || CHALLENGE_RE.test(text.slice(0, 3000))) {
        throw new FetchError('CHALLENGE', t('net.challenge'), { status: res.status })
      }
    }
    throw new FetchError('HTTP', t('net.http', { status: res.status }), { status: res.status })
  }
  const body = await readLimited(res, maxBytes)
  return { body, status: res.status, finalUrl: res.url || url, type: res.headers.get('content-type') || '' }
}

/**
 * Downloads a page as text.
 *
 * @param {string} url http(s) address.
 * @param {object} [opts] Options of {@link request}.
 * @returns {Promise<{ html: string, finalUrl: string }>} Page and address after redirections.
 */
export async function fetchText (url, opts) {
  const r = await request(url, opts)
  return { html: r.body.toString('utf8'), finalUrl: r.finalUrl }
}

/**
 * Downloads and parses a JSON document (default session, not the sources one).
 *
 * @param {string} url http(s) address.
 * @param {object} [opts] Options of {@link request}.
 * @returns {Promise<*>} Parsed JSON.
 */
export async function fetchJson (url, opts) {
  const r = await request(url, { forSources: false, ...opts, headers: { Accept: 'application/json', ...opts?.headers } })
  return JSON.parse(r.body.toString('utf8'))
}

// --- Rendering in a hidden window: one page at a time ---

let queue = Promise.resolve()

/**
 * Loads a page in a hidden, sandboxed window and returns its HTML once the site's
 * JavaScript has run. Pages are rendered one after the other.
 *
 * @param {string} url http(s) address.
 * @param {{ timeout?: number }} [opts] Time limit in milliseconds (30 s by default).
 * @returns {Promise<{ html: string, finalUrl: string, title: string }>} Rendered page.
 * @throws {FetchError} On load error, timeout, HTTP error or interactive anti-bot check.
 */
export function renderPage (url, { timeout = 30000 } = {}) {
  checkUrl(url)
  const run = () => new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: srcSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        images: false,
        backgroundThrottling: false
      }
    })
    win.webContents.setAudioMuted(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Ad scripts try WebRTC: useless here
    win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')

    let status = 0
    win.webContents.on('did-navigate', (_e, _url, code) => { status = code })

    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!win.isDestroyed()) win.destroy()
      err ? reject(err) : resolve(value)
    }
    const timer = setTimeout(() => {
      const challenged = !win.isDestroyed() && CHALLENGE_RE.test(win.webContents.getTitle())
      finish(challenged
        ? new FetchError('CHALLENGE', t('net.challenge'))
        : new FetchError('TIMEOUT', t('net.timeout')))
    }, timeout)

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) finish(new FetchError('NETWORK', netMessage(code, desc)))
    })
    win.webContents.once('did-finish-load', async () => {
      try {
        // Anti-bot check: wait for it to give way to the real page
        for (let i = 0; i < 15 && !win.isDestroyed() && CHALLENGE_RE.test(win.webContents.getTitle()); i++) await sleep(1000)
        if (win.isDestroyed()) return
        if (CHALLENGE_RE.test(win.webContents.getTitle())) {
          // Interactive check (checkbox): a human is needed
          return finish(new FetchError('CHALLENGE', t('net.challenge')))
        }
        await sleep(1200) // let the site's JavaScript fill the page
        if (win.isDestroyed()) return
        const html = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
        if (status >= 400 && CHALLENGE_BODY_RE.test(html)) return finish(new FetchError('CHALLENGE', t('net.challenge')))
        if (status >= 400) return finish(new FetchError('HTTP', t('net.http', { status }), { status }))
        finish(null, { html, finalUrl: win.webContents.getURL(), title: win.webContents.getTitle() })
      } catch (e) {
        finish(e)
      }
    })
    win.loadURL(url, { userAgent: UA }).catch(() => {})
  })
  const p = queue.then(run, run)
  queue = p.catch(() => {})
  return p
}

/**
 * Opens the site in a real window, with the sources session: the user can pass an
 * anti-bot check themselves, and the cookies obtained are then used by the searches.
 *
 * @param {string} url http(s) address.
 * @param {Electron.BrowserWindow} [parent] Parent window.
 * @returns {Promise<void>} Resolves when the window is closed.
 */
export function openVisible (url, parent) {
  const u = checkUrl(url)
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      parent: parent ?? undefined,
      title: t('net.checkWindow', { host: u.hostname }),
      autoHideMenuBar: true,
      webPreferences: { session: srcSession(), sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    win.on('closed', () => resolve())
    win.loadURL(u.href, { userAgent: UA }).catch(() => {})
  })
}

/**
 * HTML page, fetched directly or through the hidden browser.
 *
 * @param {string} url http(s) address.
 * @param {{ render?: boolean }} [opts] `render: true` to use {@link renderPage}.
 * @returns {Promise<{ html: string, finalUrl: string }>} Page.
 */
export function fetchPage (url, { render = false } = {}) {
  return render ? renderPage(url) : fetchText(url)
}
