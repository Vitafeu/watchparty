// Pont entre l'interface et le processus principal.
// Chaque appel renvoie la donnée ou lève une Error avec le message du main.

import { contextBridge, ipcRenderer } from 'electron'

async function call (channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args)
  if (!res?.ok) throw new Error(res?.error || 'Erreur inconnue')
  return res.data
}

const EVENTS = new Set(['settings', 'library', 'downloads', 'party', 'player', 'toast'])

contextBridge.exposeInMainWorld('api', {
  app: {
    info: () => call('app:info'),
    openExternal: (url) => call('app:openExternal', url)
  },
  settings: {
    get: () => call('settings:get'),
    update: (patch) => call('settings:update', patch),
    pickDownloadDir: () => call('settings:pickDownloadDir')
  },
  sources: {
    detect: (input, apiKey) => call('sources:detect', input, apiKey),
    add: (def) => call('sources:add', def),
    update: (id, patch) => call('sources:update', id, patch),
    remove: (id) => call('sources:remove', id),
    test: (id) => call('sources:test', id),
    openSite: (url) => call('sources:openSite', url),
    prowlarrConnect: (opts) => call('sources:prowlarrConnect', opts)
  },
  catalog: {
    home: () => call('catalog:home'),
    search: (q) => call('catalog:search', q),
    movie: (id) => call('catalog:movie', id),
    testKey: (key) => call('catalog:testKey', key)
  },
  releases: {
    forMovie: (movie) => call('releases:forMovie', movie),
    search: (q) => call('releases:search', q)
  },
  downloads: {
    start: (resultId, movie) => call('downloads:start', resultId, movie),
    pause: (ih) => call('downloads:pause', ih),
    resume: (ih) => call('downloads:resume', ih),
    remove: (ih, deleteFiles) => call('downloads:remove', ih, deleteFiles),
    snapshot: () => call('downloads:snapshot')
  },
  library: {
    list: () => call('library:list'),
    play: (ih) => call('library:play', ih),
    reveal: (ih) => call('library:reveal', ih),
    remove: (ih, deleteFiles) => call('library:remove', ih, deleteFiles),
    openFolder: () => call('library:openFolder'),
    disk: () => call('library:disk')
  },
  party: {
    state: () => call('party:state'),
    create: (opts) => call('party:create', opts),
    join: (opts) => call('party:join', opts),
    leave: () => call('party:leave'),
    share: (from) => call('party:share', from),
    pickTorrent: () => call('party:pickTorrent'),
    setOptions: (o) => call('party:options', o),
    chat: (text) => call('party:chat', text),
    watch: () => call('party:watch')
  },
  player: {
    toggle: () => call('player:toggle'),
    seekRelative: (d) => call('player:seekRel', d),
    stop: () => call('player:stop')
  },
  /** Abonnement à un flux d'événements ; renvoie la fonction de désabonnement */
  on: (event, cb) => {
    if (!EVENTS.has(event)) throw new Error('Événement inconnu : ' + event)
    const listener = (_e, data) => cb(data)
    ipcRenderer.on(event, listener)
    return () => ipcRenderer.removeListener(event, listener)
  }
})
