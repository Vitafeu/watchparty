/**
 * @file Every function the interface can call.
 *
 * Each input is validated here: the interface never passes a file path or an
 * arbitrary URL, only identifiers (info hashes, result ids, source ids).
 */

import { ipcMain, dialog, shell, app } from 'electron'
import fs from 'node:fs/promises'
import { releasesForMovie, releasesForQuery, releasesForEpisode, currentScreen } from './catalog.js'
import { cleanWant } from './services/library.js'
import { targetResolution } from './media/rank.js'
import { parseRelease } from './media/release.js'
import { openVisible } from './services/http.js'
import { normalizeUrl } from './sources/html/detect.js'
import { t } from './i18n.js'
import { DiscordPresence } from './services/discord.js'

const EDIT_CMDS = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
const HASH_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
const EXTERNAL_HOSTS = new Set(['www.themoviedb.org', 'themoviedb.org', 'github.com', 'wiki.servarr.com', 'prowlarr.com'])

/**
 * Keeps a value only if it is a string, truncated to a maximum length.
 *
 * @param {*} v Value from the interface.
 * @param {number} [max=500] Maximum length.
 * @returns {string} The string, or `''` for any other type.
 */
const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '')

/**
 * Checks that a value is a torrent info hash (v1 or v2, lowercase hex).
 *
 * @param {*} v Value from the interface.
 * @returns {string} The info hash.
 * @throws {Error} If the value is not a valid info hash.
 */
const hash = (v) => {
  if (typeof v !== 'string' || !HASH_RE.test(v)) throw new Error(t('err.invalidId'))
  return v
}

/**
 * Movie sent by the interface: only the useful fields are kept, with their types checked.
 *
 * @param {object} [m] Movie as displayed by the interface (TMDB data).
 * @returns {{ tmdbId: number|null, title: string, originalTitle: string, year: number|null, imdbId: string|null, overview: string, posterPath: string|null, backdropPath: string|null, rating: number|null }} Clean movie.
 */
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
    rating: typeof m.rating === 'number' ? m.rating : null,
    mediaType: m.mediaType === 'tv' ? 'tv' : 'movie',
    genres: Array.isArray(m.genres) ? m.genres.filter((g) => typeof g === 'string').slice(0, 8).map((g) => g.slice(0, 40)) : null,
    // Other titles (TMDB), to recognize the releases
    aliases: Array.isArray(m.aliases) ? m.aliases.filter((a) => typeof a === 'string').slice(0, 40).map((a) => a.slice(0, 200)) : []
  }
}

/**
 * Registers every IPC handler.
 *
 * Each handler answers `{ ok: true, data }` or `{ ok: false, error }` (readable message),
 * which the preload script turns back into a value or an exception.
 *
 * @param {object} ctx Services: `settings`, `library`, `downloads`, `sources`, `tmdb`, `party`, `player`, `history`, `solo`, `updates`, `updater`, `takeInvite()` and `getWin()`.
 */
export function registerIpc (ctx) {
  const { settings, library, downloads, sources, tmdb, party, player, history, solo, updates, updater, takeInvite, diagnostics, getWin } = ctx

  // Only the app page, in the main window, may call the main process
  const devUrl = process.env.ELECTRON_RENDERER_URL
  /**
   * @param {Electron.IpcMainInvokeEvent} e Incoming call.
   * @returns {boolean} True if the call comes from the main frame of the app window.
   */
  const trusted = (e) => {
    const w = getWin()
    if (!w || w.isDestroyed() || e.sender !== w.webContents) return false
    const main = w.webContents.mainFrame
    if (!e.senderFrame || e.senderFrame.routingId !== main.routingId || e.senderFrame.processId !== main.processId) return false
    const url = e.senderFrame?.url ?? ''
    return devUrl ? url.startsWith(devUrl) : url.startsWith('file://')
  }

  // Errors reach the interface as a readable message
  /**
   * Registers a handler wrapped with the sender check and error conversion.
   *
   * @param {string} channel IPC channel.
   * @param {(...args: any[]) => any} fn Implementation; may be async and may throw.
   */
  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (e, ...args) => {
      if (!trusted(e)) {
        console.log(`[ipc] ${channel}: call refused (unknown sender)`)
        return { ok: false, error: t('err.forbidden') }
      }
      try {
        return { ok: true, data: await fn(...args) }
      } catch (e) {
        console.log(`[ipc] ${channel}:`, e.message)
        return { ok: false, error: e.message }
      }
    })

  // --- App ---
  handle('app:info', () => {
    const scr = currentScreen(getWin())
    return {
      version: app.getVersion(),
      platform: process.platform,
      sandbox: !app.commandLine.hasSwitch('no-sandbox'),
      discord: DiscordPresence.available,
      screen: scr,
      target: targetResolution(scr, settings.get().prefs.maxResolution),
      tmdb: tmdb.enabled
    }
  })
  handle('app:diagnostics', () => diagnostics())
  handle('app:openExternal', (url) => {
    const u = new URL(str(url, 2000))
    // Known https sites, or the local Prowlarr interface
    const local = ['localhost', '127.0.0.1'].includes(u.hostname) && /^https?:$/.test(u.protocol)
    if (!local && (u.protocol !== 'https:' || !EXTERNAL_HOSTS.has(u.hostname))) throw new Error(t('err.linkNotAllowed'))
    return shell.openExternal(u.href)
  })

  // --- Settings ---
  handle('settings:get', () => settings.publicView())
  handle('settings:update', (patch) => {
    const out = settings.update(patch)
    if (patch?.tmdb) tmdb.clearCache()
    return out
  })
  handle('favorites:toggle', (m) => {
    const c = movieArg(m)
    return settings.toggleFavorite({ ...c, id: c.tmdbId })
  })
  handle('edit:run', (cmd) => {
    // Edit commands of the text fields' context menu, run on the app page itself
    if (!EDIT_CMDS.has(cmd)) return
    getWin()?.webContents[cmd]()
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

  // --- Sources ---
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
  // Visible window, so the user can pass an anti-bot check themselves
  handle('sources:openSite', (url) => openVisible(normalizeUrl(str(url, 2000)).href, getWin()))

  // --- Catalog (TMDB) ---
  handle('catalog:home', () => tmdb.home())
  handle('catalog:search', (q) => tmdb.search(str(q, 200)))
  handle('catalog:movie', (id) => {
    const n = Number(id)
    if (!Number.isInteger(n) || n <= 0) throw new Error(t('err.invalidId'))
    return tmdb.movie(n)
  })
  handle('catalog:show', (id) => {
    const n = Number(id)
    if (!Number.isInteger(n) || n <= 0) throw new Error(t('err.invalidId'))
    return tmdb.show(n)
  })
  handle('catalog:season', (id, season) => tmdb.season(Number(id), Number(season)))
  handle('catalog:testKey', (key) => tmdb.test(str(key, 400).trim()))

  // --- Releases ---
  handle('releases:forMovie', (movie) => releasesForMovie(ctx, movieArg(movie)))
  handle('releases:search', (q) => releasesForQuery(ctx, str(q, 200)))
  handle('releases:forEpisode', (show, want) => {
    const w = cleanWant(want)
    if (!w) throw new Error(t('err.invalidId'))
    return releasesForEpisode(ctx, movieArg(show), w)
  })

  // --- Downloads ---
  handle('downloads:start', async (resultId, movie, want) => {
    const r = sources.get(str(resultId, 64))
    if (!r) throw new Error(t('err.resultExpired'))
    const src = await sources.resolve(str(resultId, 64))
    // Without a TMDB page: title and year are taken from the release name
    const parsed = parseRelease(r.name)
    const meta = movie ? movieArg(movie) : { title: parsed.title || r.name, year: parsed.year }
    return downloads.start(src, {
      meta,
      release: { name: r.name, sourceName: r.sources?.join(', '), size: r.size, seeders: r.seeders },
      // Series: only the wanted episode, or the files of the wanted season
      want: meta.mediaType === 'tv' ? cleanWant(want) : null
    })
  })
  handle('downloads:pause', (ih) => downloads.pause(hash(ih)))
  handle('downloads:resume', (ih) => downloads.resume(hash(ih)))
  handle('downloads:remove', (ih, deleteFiles) => downloads.remove(hash(ih), !!deleteFiles))
  handle('downloads:snapshot', () => downloads.snapshot())

  // --- Library ---
  handle('library:list', () => library.list())
  handle('library:play', async (ih, episode, opts) => {
    hash(ih)
    if (party.active && party.infoHash !== ih) throw new Error(t('err.inPartyOtherMovie'))
    if (party.active) return party.watch({ resume: !opts?.fromStart })
    const ep = cleanWant(episode)
    return solo.play(ih, ep?.episode ? ep : null, { resume: !opts?.fromStart })
  })
  handle('library:reveal', (ih, episode) => {
    const ep = cleanWant(episode)
    const p = library.revealPath(hash(ih), ep?.episode ? ep : null)
    if (p) shell.showItemInFolder(p)
  })
  handle('library:verify', (ih) => {
    hash(ih)
    if (party.active && party.infoHash === ih) return null // Watch Together keeps the list up to date itself
    return downloads.verifyEpisodes(ih)
  })
  handle('library:remove', (ih, deleteFiles) => downloads.remove(hash(ih), !!deleteFiles))
  handle('library:cleanup', async (list) => {
    // Watched movies and episodes chosen by the user in the cleanup dialog
    if (!Array.isArray(list)) return 0
    let n = 0
    for (const x of list.slice(0, 500)) {
      const ih = hash(x?.infoHash)
      if (downloads.has(ih) || party.infoHash === ih) continue // in use
      if (Array.isArray(x.episodes)) {
        const eps = x.episodes.map(cleanWant).filter((e) => e?.episode)
        if (eps.length) n += await library.removeEpisodes(ih, eps)
      } else {
        await downloads.remove(ih, true)
        n++
      }
    }
    return n
  })
  handle('library:openFolder', () => shell.openPath(settings.get().downloadDir))
  handle('library:disk', () => library.diskUsage())

  // --- Watch Together ---
  /**
   * Validates where Watch Together movie comes from.
   *
   * @param {object|null} from `{ type: 'result'|'library'|'magnet', ... }` from the interface.
   * @returns {object|null} Clean description, or null for an empty room.
   * @throws {Error} If the type is unknown or a field is invalid.
   */
  const epNum = (n) => (Number.isInteger(n) && n > 0 && n < 5000 ? n : null)
  const partyFrom = (from) => {
    if (!from) return null
    if (from.type === 'result') return { type: 'result', resultId: str(from.resultId, 64), movie: from.movie ? movieArg(from.movie) : null, want: cleanWant(from.want), ep: epNum(from.ep) }
    if (from.type === 'library') return { type: 'library', infoHash: hash(from.infoHash), want: cleanWant(from.want), ep: epNum(from.ep) }
    if (from.type === 'magnet') return { type: 'magnet', magnet: str(from.magnet, 8000) }
    throw new Error(t('err.invalidSource'))
  }
  handle('party:state', () => party.snapshot())
  handle('party:invite', () => takeInvite())
  handle('party:create', (opts) => party.create({ name: str(opts?.name, 24), from: partyFrom(opts?.from) }))
  handle('party:join', (opts) => party.join({ code: str(opts?.code, 64), name: str(opts?.name, 24) }))
  handle('party:leave', () => party.leave())
  handle('party:share', (from) => party.shareFrom(partyFrom(from)))
  handle('party:episode', (ep) => party.setEpisode(epNum(ep)))
  handle('party:pickTorrent', async () => {
    const res = await dialog.showOpenDialog(getWin(), { properties: ['openFile'], filters: [{ name: 'Torrent', extensions: ['torrent'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    const buf = await fs.readFile(res.filePaths[0])
    if (buf.length > 5 * 1024 * 1024) throw new Error(t('err.torrentTooBig'))
    return party.shareFrom({ type: 'file', buffer: buf })
  })
  handle('party:options', (o) => party.setOptions({ guestControl: !!o?.guestControl, autoLaunch: !!o?.autoLaunch, autoClose: !!o?.autoClose }))
  handle('party:chat', (text) => party.chatSend(str(text, 500)))
  handle('party:watch', (opts) => party.watch({ resume: !!opts?.resume }))
  handle('party:react', (i) => party.react(Number.isInteger(i) ? i : -1))
  handle('party:hold', () => party.hold())
  handle('party:nextCancel', () => party.cancelNext())
  handle('party:queueAdd', (from) => party.queueAdd({ infoHash: hash(from?.infoHash), want: cleanWant(from?.want) }))
  handle('party:queueRemove', (id) => party.queueRemove(str(id, 40)))
  handle('party:queueMove', (id, dir) => party.queueMove(str(id, 40), dir < 0 ? -1 : 1))
  handle('party:queuePlay', (id) => party.queuePlay(str(id, 40)))

  // --- Updates of the app ---
  handle('update:state', () => updater.state)
  handle('update:check', () => updater.check())
  handle('update:download', () => updater.download())
  handle('update:install', () => updater.install())

  // --- New episodes of the series in My list ---
  handle('updates:list', () => updates.list())
  handle('updates:dismiss', (id) => updates.dismiss(Number.isInteger(id) ? id : -1))
  handle('updates:check', () => updates.check())

  // --- Watch history ---
  handle('history:list', () => history.list())
  handle('history:mark', (ih, episode, watched) => {
    const ep = cleanWant(episode)
    history.mark(hash(ih), ep?.episode ? ep : null, !!watched)
  })
  handle('party:voice', (v) => party.setVoice({ on: !!v?.on, muted: !!v?.muted }))
  // Voice packets: fire-and-forget (no reply, no queue), to keep the delay as low as possible
  ipcMain.on('voice:out', (e, data) => {
    if (!trusted(e) || !(data instanceof Uint8Array) || data.byteLength > 1200) return
    party.voiceSend(data)
  })

  // --- Player ---
  /**
   * Refuses playback commands when the host keeps control in Watch Together.
   *
   * @throws {Error} If the user is a guest and guests may not control playback.
   */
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
