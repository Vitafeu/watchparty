/**
 * @file Global state of the interface, fed by the events of the main process.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { translate } from '../../../shared/i18n/index.js'
import { setFormatLanguage } from './format.js'
import { voice } from './voice.js'

const api = window.api
const StoreCtx = createContext(null)

/**
 * Loads the settings, library, downloads and party state, keeps them up to date, and
 * provides them with the translation function and notifications.
 *
 * @param {{ children: import('react').ReactNode }} props
 */
export function StoreProvider ({ children }) {
  const [settings, setSettings] = useState(null)
  const [info, setInfo] = useState(null)
  const [library, setLibrary] = useState([])
  const [downloads, setDownloads] = useState({})
  const [party, setParty] = useState(null)
  const [player, setPlayer] = useState({ open: false })
  const [toasts, setToasts] = useState([])
  const [history, setHistory] = useState([])
  const [updates, setUpdates] = useState([])
  const [invite, setInvite] = useState(null)
  const [update, setUpdate] = useState(null)
  // The user accepted the update: it installs (restart) as soon as it is downloaded
  const [updateAccepted, setUpdateAccepted] = useState(false)
  const toastId = useRef(0)

  // Interface language (English until the settings are loaded)
  const lang = settings?.ui?.language ?? 'en'
  setFormatLanguage(lang)
  const t = useCallback((key, vars) => translate(lang, key, vars), [lang])
  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])

  // Shows a notification ('ok' or 'error'; errors stay longer)
  const toast = useCallback((kind, text) => {
    const id = ++toastId.current
    setToasts((t) => [...t.slice(-3), { id, kind, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 4000)
  }, [])

  const refreshInfo = useCallback(() => api.app.info().then(setInfo).catch(() => {}), [])

  useEffect(() => {
    api.settings.get().then(setSettings)
    refreshInfo()
    api.library.list().then(setLibrary)
    api.downloads.snapshot().then(setDownloads)
    api.party.state().then(setParty)
    api.history.list().then(setHistory)
    api.updates.list().then(setUpdates)
    api.update.state().then(setUpdate).catch(() => {})
    api.party.takeInvite().then((c) => c && setInvite({ code: c, at: Date.now() })).catch(() => {})
    const offs = [
      api.on('history', setHistory),
      api.on('updates', setUpdates),
      api.on('update', setUpdate),
      api.on('invite', (c) => setInvite({ code: c, at: Date.now() })),
      api.on('settings', (s) => {
        setSettings(s)
        refreshInfo()
      }),
      api.on('library', setLibrary),
      api.on('downloads', setDownloads),
      api.on('party', setParty),
      api.on('player', setPlayer),
      api.on('toast', (t) => toast(t.kind, t.text))
    ]
    return () => offs.forEach((off) => off())
  }, [toast, refreshInfo])

  // Leaving the room also leaves the voice chat and releases the microphone
  useEffect(() => {
    if (!party?.active) voice.stop()
  }, [party?.active])

  const value = useMemo(
    () => ({ api, t, lang, settings, setSettings, info, refreshInfo, library, downloads, party, player, toasts, toast, history, updates, invite, setInvite, update, updateAccepted, setUpdateAccepted }),
    [t, lang, settings, info, refreshInfo, library, downloads, party, player, toasts, toast, history, updates, invite, update, updateAccepted]
  )
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>
}

/** @returns {object} Global state: `api`, `t`, `lang`, `settings`, `library`, `downloads`, `party`, `player`, `toast`, `history`, `updates`, `invite`... */
export const useStore = () => useContext(StoreCtx)

/** @returns {(key: string, vars?: object) => string} Translation function of the current language. */
export const useT = () => useContext(StoreCtx).t

/**
 * Runs an async action, showing its error (or a success text) as a notification.
 *
 * @returns {[(fn: () => Promise<*>, okText?: string) => Promise<*>, boolean]} `run` and the busy state.
 */
export function useAction () {
  const { toast } = useStore()
  const [busy, setBusy] = useState(false)
  const run = useCallback(async (fn, okText) => {
    setBusy(true)
    try {
      const r = await fn()
      if (okText) toast('ok', okText)
      return r
    } catch (e) {
      toast('error', e.message)
      return undefined
    } finally {
      setBusy(false)
    }
  }, [toast])
  return [run, busy]
}
