/**
 * @file Bridge between the interface and the main process, exposed as `window.api`.
 *
 * Every call returns the data, or throws an Error carrying the main process's message.
 */

import { contextBridge, ipcRenderer } from 'electron'

/**
 * Calls an IPC handler of the main process.
 *
 * @param {string} channel IPC channel, e.g. `library:list`.
 * @param {...*} args Arguments (structured-cloneable values only).
 * @returns {Promise<*>} Data returned by the handler.
 * @throws {Error} With the main process's message if the handler failed.
 */
async function call (channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args)
  if (!res?.ok) throw new Error(res?.error || 'Unknown error')
  return res.data
}

// Events the interface may subscribe to
const EVENTS = new Set(['settings', 'library', 'downloads', 'party', 'player', 'toast', 'voice', 'history', 'reaction', 'updates', 'invite', 'update'])

contextBridge.exposeInMainWorld('api', {
  /** App version, screen, external links (known sites only). */
  app: {
    info: () => call('app:info'),
    openExternal: (url) => call('app:openExternal', url),
    /** Diagnostic report (version, system, last log lines), cleaned of private data. */
    diagnostics: () => call('app:diagnostics')
  },
  /** Settings (never with secrets) and choice of the movies folder. */
  settings: {
    get: () => call('settings:get'),
    update: (patch) => call('settings:update', patch),
    pickDownloadDir: () => call('settings:pickDownloadDir')
  },
  /** Favorite movies and series ("My list"). */
  favorites: {
    toggle: (movie) => call('favorites:toggle', movie)
  },
  /** Edit commands for text fields (cut, copy, paste...). */
  edit: (cmd) => call('edit:run', cmd),
  /** Torrent sources: detection, saved sources, Prowlarr. */
  sources: {
    detect: (input, apiKey) => call('sources:detect', input, apiKey),
    add: (def) => call('sources:add', def),
    update: (id, patch) => call('sources:update', id, patch),
    remove: (id) => call('sources:remove', id),
    test: (id) => call('sources:test', id),
    openSite: (url) => call('sources:openSite', url),
    prowlarrConnect: (opts) => call('sources:prowlarrConnect', opts)
  },
  /** TMDB catalog. */
  catalog: {
    home: () => call('catalog:home'),
    show: (id) => call('catalog:show', id),
    season: (id, season) => call('catalog:season', id, season),
    search: (q) => call('catalog:search', q),
    movie: (id) => call('catalog:movie', id),
    testKey: (key) => call('catalog:testKey', key)
  },
  /** Release search; results only carry opaque ids, never URLs. */
  releases: {
    forMovie: (movie) => call('releases:forMovie', movie),
    forEpisode: (show, want) => call('releases:forEpisode', show, want),
    search: (q) => call('releases:search', q)
  },
  /** Solo downloads, by info hash. */
  downloads: {
    start: (resultId, movie, want) => call('downloads:start', resultId, movie, want),
    pause: (ih) => call('downloads:pause', ih),
    resume: (ih) => call('downloads:resume', ih),
    remove: (ih, deleteFiles) => call('downloads:remove', ih, deleteFiles),
    snapshot: () => call('downloads:snapshot')
  },
  /** Downloaded movies. */
  library: {
    list: () => call('library:list'),
    play: (ih, episode, opts) => call('library:play', ih, episode, opts),
    reveal: (ih, episode) => call('library:reveal', ih, episode),
    verify: (ih) => call('library:verify', ih),
    cleanup: (list) => call('library:cleanup', list),
    remove: (ih, deleteFiles) => call('library:remove', ih, deleteFiles),
    openFolder: () => call('library:openFolder'),
    disk: () => call('library:disk')
  },
  /** Watch Together. */
  party: {
    state: () => call('party:state'),
    /** Room code of an invitation link that opened the app (once). */
    takeInvite: () => call('party:invite'),
    create: (opts) => call('party:create', opts),
    join: (opts) => call('party:join', opts),
    leave: () => call('party:leave'),
    share: (from) => call('party:share', from),
    episode: (ep) => call('party:episode', ep),
    pickTorrent: () => call('party:pickTorrent'),
    setOptions: (o) => call('party:options', o),
    chat: (text) => call('party:chat', text),
    watch: (opts) => call('party:watch', opts),
    react: (i) => call('party:react', i),
    hold: () => call('party:hold'),
    cancelNext: () => call('party:nextCancel'),
    queueAdd: (from) => call('party:queueAdd', from),
    queueRemove: (id) => call('party:queueRemove', id),
    queueMove: (id, dir) => call('party:queueMove', id, dir),
    queuePlay: (id) => call('party:queuePlay', id)
  },
  /** New versions of the app. */
  update: {
    state: () => call('update:state'),
    check: () => call('update:check'),
    download: () => call('update:download'),
    install: () => call('update:install')
  },
  /** New episodes of the series in My list. */
  updates: {
    list: () => call('updates:list'),
    dismiss: (id) => call('updates:dismiss', id),
    check: () => call('updates:check')
  },
  /** Where each movie or episode was left, and what was watched. */
  history: {
    list: () => call('history:list'),
    mark: (ih, episode, watched) => call('history:mark', ih, episode, watched)
  },
  /** Voice chat of the room. */
  voice: {
    set: (v) => call('party:voice', v),
    /** Sends an encoded audio packet (no reply: nothing waits for it). */
    send: (packet) => ipcRenderer.send('voice:out', packet)
  },
  /** mpv remote control. */
  player: {
    toggle: () => call('player:toggle'),
    seekRelative: (d) => call('player:seekRel', d),
    stop: () => call('player:stop')
  },
  /**
   * Subscribes to an event stream.
   *
   * @param {'settings'|'library'|'downloads'|'party'|'player'|'toast'|'voice'} event Event name.
   * @param {(data: *) => void} cb Listener.
   * @returns {() => void} Unsubscribe function.
   * @throws {Error} If the event is unknown.
   */
  on: (event, cb) => {
    if (!EVENTS.has(event)) throw new Error('Unknown event: ' + event)
    const listener = (_e, data) => cb(data)
    ipcRenderer.on(event, listener)
    return () => ipcRenderer.removeListener(event, listener)
  }
})
