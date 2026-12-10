// Toutes les fonctions accessibles depuis l'interface. Chaque entrée est validée ici :
// l'interface ne passe jamais de chemin de fichier ni d'URL arbitraire.

import { ipcMain, dialog, shell, app } from 'electron'
import fs from 'node:fs/promises'
import { releasesForMovie, releasesForQuery, currentScreen } from './catalog.js'
import { targetResolution } from './media/rank.js'
import { parseRelease } from './media/release.js'
import { openVisible } from './services/http.js'
import { normalizeUrl } from './sources/html/detect.js'
import { t } from './i18n.js'

const HASH_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
const EXTERNAL_HOSTS = new Set(['www.themoviedb.org', 'themoviedb.org', 'github.com', 'wiki.servarr.com', 'prowlarr.com'])

const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '')
const hash = (v) => {
  if (typeof v !== 'string' || !HASH_RE.test(v)) throw new Error(t('err.invalidId'))
  return v
}

/** Film venant de l'interface : on ne garde que les champs utiles */
function movieArg (m = {}) {
  return {
    tmdbId: Number.isInteger(m.id) ? m.id : Number.isInteger(m.tmdbId) ? m.tmdbId : null,
    title: str(m.title, 200),
    originalTitle: str(m.originalTitle, 200),
    year: Number.isInteger(m.year) ? m.year : null,
    imdbId: typeof m.imdbId === 'string' && /^tt\d+$/.test(m.imdbId) ? m.imdbId : null,
    overview: str(m.overview, 2000),
    posterPath: typeof m.posterPath === 'string' ? m.posterPath.slice(0, 100) : null,
    backdropPath: typeof m.backdropPath === 'string' ? m.backdropPath.slice(0, 100) : null,
    rating: typeof m.rating === 'number' ? m.rating : null
  }
}

export function registerIpc (ctx) {
  const { settings, library, downloads, sources, tmdb, party, player, getWin } = ctx

  // Seule la page de l'app, dans la fenêtre principale, peut appeler le processus principal
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const trusted = (e) => {
    const w = getWin()
    if (!w || w.isDestroyed() || e.sender !== w.webContents) return false
    const main = w.webContents.mainFrame
    if (!e.senderFrame || e.senderFrame.routingId !== main.routingId || e.senderFrame.processId !== main.processId) return false
    const url = e.senderFrame?.url ?? ''
    return devUrl ? url.startsWith(devUrl) : url.startsWith('file://')
  }

  // les erreurs remontent à l'interface avec un message lisible
  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (e, ...args) => {
      if (!trusted(e)) {
        console.log(`[ipc] ${channel}: appel refusé (expéditeur inconnu)`)
        return { ok: false, error: t('err.forbidden') }
      }
      try {
        return { ok: true, data: await fn(...args) }
      } catch (e) {
        console.log(`[ipc] ${channel}:`, e.message)
        return { ok: false, error: e.message }
      }
    })

  // --- app ---
  handle('app:info', () => {
    const scr = currentScreen(getWin())
    return {
      version: app.getVersion(),
      platform: process.platform,
      screen: scr,
      target: targetResolution(scr, settings.get().prefs.maxResolution),
      tmdb: tmdb.enabled
    }
  })
  handle('app:openExternal', (url) => {
    const u = new URL(str(url, 2000))
    // sites connus en https, ou l'interface locale de Prowlarr
    const local = ['localhost', '127.0.0.1'].includes(u.hostname) && /^https?:$/.test(u.protocol)
    if (!local && (u.protocol !== 'https:' || !EXTERNAL_HOSTS.has(u.hostname))) throw new Error(t('err.linkNotAllowed'))
    return shell.openExternal(u.href)
  })

  // --- réglages ---
  handle('settings:get', () => settings.publicView())
  handle('settings:update', (patch) => {
    const out = settings.update(patch)
    if (patch?.tmdb) tmdb.clearCache()
    return out
  })
  handle('settings:pickDownloadDir', async () => {
    const res = await dialog.showOpenDialog(getWin(), {
      title: t('dialog.moviesFolder'),
      defaultPath: settings.get().downloadDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return settings.publicView()
    settings.setDownloadDir(res.filePaths[0])
    await fs.mkdir(res.filePaths[0], { recursive: true }).catch(() => {})
    await library.scan(res.filePaths[0])
    return settings.publicView()
  })

  // --- sources ---
  handle('sources:detect', (input, apiKey) => sources.detect(str(input, 2000), { apiKey: str(apiKey, 200) }))
  handle('sources:add', (def) => {
    settings.addSource({
      type: def?.type,
      name: str(def?.name, 80),
      url: str(def?.url, 2000),
      searchUrl: str(def?.searchUrl, 2000),
      render: !!def?.render,
      strategy: str(def?.strategy, 10),
      apiKey: str(def?.apiKey, 200)
    })
    return settings.publicView()
  })
  handle('sources:update', (id, patch) => {
    settings.updateSource(str(id, 40), patch ?? {})
    return settings.publicView()
  })
  handle('sources:remove', (id) => {
    settings.removeSource(str(id, 40))
    return settings.publicView()
  })
  handle('sources:test', (id) => sources.test(str(id, 40)))
  handle('sources:prowlarrConnect', async (opts) => {
    const r = await sources.connectProwlarr({ url: str(opts?.url, 300), apiKey: str(opts?.apiKey, 100) })
    return { ...r, settings: settings.publicView() }
  })
  // fenêtre visible pour passer soi-même une vérification anti-robot
  handle('sources:openSite', (url) => openVisible(normalizeUrl(str(url, 2000)).href, getWin()))

  // --- catalogue (TMDB) ---
  handle('catalog:home', () => tmdb.home())
  handle('catalog:search', (q) => tmdb.search(str(q, 200)))
  handle('catalog:movie', (id) => {
    const n = Number(id)
    if (!Number.isInteger(n) || n <= 0) throw new Error(t('err.invalidId'))
    return tmdb.movie(n)
  })
  handle('catalog:testKey', (key) => tmdb.test(str(key, 400).trim()))

  // --- releases ---
  handle('releases:forMovie', (movie) => releasesForMovie(ctx, movieArg(movie)))
  handle('releases:search', (q) => releasesForQuery(ctx, str(q, 200)))

  // --- téléchargements ---
  handle('downloads:start', async (resultId, movie) => {
    const r = sources.get(str(resultId, 64))
    if (!r) throw new Error(t('err.resultExpired'))
    const src = await sources.resolve(str(resultId, 64))
    // sans fiche TMDB : titre et année tirés du nom de la release
    const parsed = parseRelease(r.name)
    const meta = movie ? movieArg(movie) : { title: parsed.title || r.name, year: parsed.year }
    return downloads.start(src, {
      meta,
      release: { name: r.name, sourceName: r.sources?.join(', '), size: r.size, seeders: r.seeders }
    })
  })
  handle('downloads:pause', (ih) => downloads.pause(hash(ih)))
  handle('downloads:resume', (ih) => downloads.resume(hash(ih)))
  handle('downloads:remove', (ih, deleteFiles) => downloads.remove(hash(ih), !!deleteFiles))
  handle('downloads:snapshot', () => downloads.snapshot())

  // --- librairie ---
  handle('library:list', () => library.list())
  handle('library:play', async (ih) => {
    hash(ih)
    if (party.active && party.infoHash !== ih) throw new Error(t('err.inPartyOtherMovie'))
    if (party.active) return party.watch()
    const p = library.videoPath(ih)
    if (!p) throw new Error(t('err.fileMissing'))
    await player.open(p, { title: library.get(ih)?.meta?.title })
    library.markPlayed(ih)
  })
  handle('library:reveal', (ih) => {
    const p = library.revealPath(hash(ih))
    if (p) shell.showItemInFolder(p)
  })
  handle('library:remove', (ih, deleteFiles) => downloads.remove(hash(ih), !!deleteFiles))
  handle('library:openFolder', () => shell.openPath(settings.get().downloadDir))
  handle('library:disk', () => library.diskUsage())

  // --- watchparty ---
  const partyFrom = (from) => {
    if (!from) return null
    if (from.type === 'result') return { type: 'result', resultId: str(from.resultId, 64), movie: from.movie ? movieArg(from.movie) : null }
    if (from.type === 'library') return { type: 'library', infoHash: hash(from.infoHash) }
    if (from.type === 'magnet') return { type: 'magnet', magnet: str(from.magnet, 8000) }
    throw new Error(t('err.invalidSource'))
  }
  handle('party:state', () => party.snapshot())
  handle('party:create', (opts) => party.create({ name: str(opts?.name, 24), from: partyFrom(opts?.from) }))
  handle('party:join', (opts) => party.join({ code: str(opts?.code, 64), name: str(opts?.name, 24) }))
  handle('party:leave', () => party.leave())
  handle('party:share', (from) => party.shareFrom(partyFrom(from)))
  handle('party:pickTorrent', async () => {
    const res = await dialog.showOpenDialog(getWin(), { properties: ['openFile'], filters: [{ name: 'Torrent', extensions: ['torrent'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    const buf = await fs.readFile(res.filePaths[0])
    if (buf.length > 5 * 1024 * 1024) throw new Error(t('err.torrentTooBig'))
    return party.shareFrom({ type: 'file', buffer: buf })
  })
  handle('party:options', (o) => party.setOptions({ guestControl: !!o?.guestControl, autoLaunch: !!o?.autoLaunch }))
  handle('party:chat', (text) => party.chatSend(str(text, 500)))
  handle('party:watch', () => party.watch())

  // --- lecteur ---
  const guard = () => {
    if (party.active && !party.canControl()) throw new Error(t('err.hostControl'))
  }
  handle('player:toggle', () => {
    guard()
    return player.setPause(!player.state.pause)
  })
  handle('player:seekRel', (delta) => {
    guard()
    const d = Number(delta)
    return player.seekRelative(Number.isFinite(d) ? Math.max(-600, Math.min(600, d)) : 0)
  })
  handle('player:stop', () => player.quit())
}
