// Accès réseau du processus principal.
// - fetchText / fetchBuffer : requêtes directes, taille et durée limitées
// - renderPage : chargement dans une fenêtre cachée (sites qui construisent la page
//   en JavaScript ou qui affichent une vérification "Just a moment...")
// Les sources torrent ont leur propre session (cookies séparés de l'app).

import { BrowserWindow, session, net } from 'electron'

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const PARTITION = 'persist:sources'
const MAX_BYTES = 5 * 1024 * 1024
const CHALLENGE_RE = /just a moment|un instant|checking your browser|attention required|ddos-guard|please wait/i

let sourcesSession = null

function srcSession () {
  if (sourcesSession) return sourcesSession
  sourcesSession = session.fromPartition(PARTITION)
  sourcesSession.setUserAgent(UA, 'fr-FR,fr;q=0.9,en;q=0.8')
  // aucune permission (caméra, notifications...) et aucun téléchargement automatique
  sourcesSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  sourcesSession.setPermissionCheckHandler(() => false)
  sourcesSession.on('will-download', (e) => e.preventDefault())
  return sourcesSession
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function checkUrl (url) {
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol)) throw new Error('Adresse non http(s)')
  return u
}

async function readLimited (res, max) {
  const len = Number(res.headers.get('content-length') || 0)
  if (len > max) throw new Error('Réponse trop volumineuse')
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > max) {
      reader.cancel().catch(() => {})
      throw new Error('Réponse trop volumineuse')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/**
 * Requête directe. forSources = true : session des sources (cookies partagés avec renderPage).
 * redirect 'manual' : renvoie { redirect } au lieu de suivre (utile pour les liens magnet).
 */
export async function request (url, { forSources = true, timeout = 15000, maxBytes = MAX_BYTES, headers = {}, redirect = 'follow' } = {}) {
  checkUrl(url)
  const fetcher = forSources ? srcSession().fetch.bind(srcSession()) : net.fetch
  const res = await fetcher(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', ...headers },
    redirect,
    signal: AbortSignal.timeout(timeout)
  })
  if (redirect === 'manual' && res.status >= 300 && res.status < 400) {
    return { redirect: res.headers.get('location'), status: res.status, finalUrl: url }
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await readLimited(res, maxBytes)
  return { body, status: res.status, finalUrl: res.url || url, type: res.headers.get('content-type') || '' }
}

export async function fetchText (url, opts) {
  const r = await request(url, opts)
  return { html: r.body.toString('utf8'), finalUrl: r.finalUrl }
}

export async function fetchJson (url, opts) {
  const r = await request(url, { forSources: false, ...opts, headers: { Accept: 'application/json', ...opts?.headers } })
  return JSON.parse(r.body.toString('utf8'))
}

// --- rendu dans une fenêtre cachée : une page à la fois ---

let queue = Promise.resolve()

export function renderPage (url, { timeout = 35000 } = {}) {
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

    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!win.isDestroyed()) win.destroy()
      err ? reject(err) : resolve(value)
    }
    const timer = setTimeout(() => finish(new Error('Délai dépassé')), timeout)

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) finish(new Error(desc || 'Chargement impossible'))
    })
    win.webContents.once('did-finish-load', async () => {
      try {
        // vérification anti-robot : on attend qu'elle laisse place à la vraie page
        for (let i = 0; i < 20 && !win.isDestroyed() && CHALLENGE_RE.test(win.webContents.getTitle()); i++) await sleep(1000)
        await sleep(1200) // laisse le JavaScript du site remplir la page
        if (win.isDestroyed()) return
        const html = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
        finish(null, { html, finalUrl: win.webContents.getURL() })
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

/** Page HTML, en direct ou via le navigateur caché */
export function fetchPage (url, { render = false } = {}) {
  return render ? renderPage(url) : fetchText(url)
}
