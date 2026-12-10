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

/** Erreur réseau typée : code = 'CHALLENGE' | 'HTTP' | 'NETWORK' | 'TIMEOUT' */
export class FetchError extends Error {
  constructor (code, message, extra = {}) {
    super(message)
    this.code = code
    Object.assign(this, extra)
  }
}

const CHALLENGE_BODY_RE = /challenge-platform|cf-chl-|__cf_chl|turnstile|ddos-guard|captcha-delivery|px-captcha|hcaptcha|recaptcha/i

// erreurs Chromium les plus courantes, en clair
function netMessage (code, desc) {
  if (code === -105) return 'Nom de domaine introuvable (site fermé ou bloqué par ton DNS)'
  if (code === -202 || code === -200 || code === -201) return 'Certificat refusé : la connexion est interceptée (blocage du fournisseur, DNS filtrant ou antivirus)'
  if (code === -118 || code === -7) return 'Le site ne répond pas'
  if (code === -102 || code === -101 || code === -100) return 'Connexion refusée par le site'
  return desc || 'Chargement impossible'
}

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
  // Le fetch d'Electron annule les redirections en mode 'manual' (« Redirect was cancelled ») :
  // dans ce cas on passe par le fetch de Node, qui renvoie bien la réponse 3xx et son Location
  // (indispensable pour Prowlarr/Jackett, dont les liens redirigent vers un magnet).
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
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new FetchError('TIMEOUT', 'Le site ne répond pas (délai dépassé)')
    const m = /ERR_[A-Z_]+/.exec(e?.message ?? '')
    if (m?.[0] === 'ERR_CERT_AUTHORITY_INVALID' || m?.[0]?.startsWith('ERR_CERT')) throw new FetchError('NETWORK', netMessage(-202))
    if (m?.[0] === 'ERR_NAME_NOT_RESOLVED') throw new FetchError('NETWORK', netMessage(-105))
    throw new FetchError('NETWORK', e?.message ?? 'Erreur réseau')
  }
  if (redirect === 'manual' && res.status >= 300 && res.status < 400) {
    return { redirect: res.headers.get('location'), status: res.status, finalUrl: url }
  }
  if (!res.ok) {
    // 403 / 503 avec une page de vérification anti-robot (Cloudflare, DDoS-Guard...)
    if ([403, 429, 503].includes(res.status)) {
      const text = (await readLimited(res, 512 * 1024).catch(() => Buffer.alloc(0))).toString('utf8')
      if (res.headers.get('cf-mitigated') || CHALLENGE_BODY_RE.test(text) || CHALLENGE_RE.test(text.slice(0, 3000))) {
        throw new FetchError('CHALLENGE', 'Le site affiche une vérification anti-robot', { status: res.status })
      }
    }
    throw new FetchError('HTTP', `Le site a répondu HTTP ${res.status}`, { status: res.status })
  }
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
    // les scripts publicitaires tentent du WebRTC : inutile ici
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
        ? new FetchError('CHALLENGE', 'Le site affiche une vérification anti-robot')
        : new FetchError('TIMEOUT', 'Le site ne répond pas (délai dépassé)'))
    }, timeout)

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) finish(new FetchError('NETWORK', netMessage(code, desc)))
    })
    win.webContents.once('did-finish-load', async () => {
      try {
        // vérification anti-robot : on attend qu'elle laisse place à la vraie page
        for (let i = 0; i < 15 && !win.isDestroyed() && CHALLENGE_RE.test(win.webContents.getTitle()); i++) await sleep(1000)
        if (win.isDestroyed()) return
        if (CHALLENGE_RE.test(win.webContents.getTitle())) {
          // vérification interactive (case à cocher) : il faut un humain
          return finish(new FetchError('CHALLENGE', 'Le site affiche une vérification anti-robot'))
        }
        await sleep(1200) // laisse le JavaScript du site remplir la page
        if (win.isDestroyed()) return
        const html = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
        if (status >= 400 && CHALLENGE_BODY_RE.test(html)) return finish(new FetchError('CHALLENGE', 'Le site affiche une vérification anti-robot'))
        if (status >= 400) return finish(new FetchError('HTTP', `Le site a répondu HTTP ${status}`, { status }))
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
 * Ouvre le site dans une vraie fenêtre, avec la session des sources : l'utilisateur
 * peut passer lui-même une vérification anti-robot, les cookies obtenus servent
 * ensuite aux recherches. Se résout quand la fenêtre est fermée.
 */
export function openVisible (url, parent) {
  const u = checkUrl(url)
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      parent: parent ?? undefined,
      title: `Vérification — ${u.hostname}`,
      autoHideMenuBar: true,
      webPreferences: { session: srcSession(), sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    win.on('closed', () => resolve())
    win.loadURL(u.href, { userAgent: UA }).catch(() => {})
  })
}

/** Page HTML, en direct ou via le navigateur caché */
export function fetchPage (url, { render = false } = {}) {
  return render ? renderPage(url) : fetchText(url)
}
