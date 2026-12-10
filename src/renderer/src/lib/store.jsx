// État global de l'interface, alimenté par les événements du processus principal
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { translate } from '../../../shared/i18n/index.js'
import { setFormatLanguage } from './format.js'

const api = window.api
const StoreCtx = createContext(null)

export function StoreProvider ({ children }) {
  const [settings, setSettings] = useState(null)
  const [info, setInfo] = useState(null)
  const [library, setLibrary] = useState([])
  const [downloads, setDownloads] = useState({})
  const [party, setParty] = useState(null)
  const [player, setPlayer] = useState({ open: false })
  const [toasts, setToasts] = useState([])
  const toastId = useRef(0)

  // langue de l'interface (anglais tant que les réglages ne sont pas chargés)
  const lang = settings?.ui?.language ?? 'en'
  setFormatLanguage(lang)
  const t = useCallback((key, vars) => translate(lang, key, vars), [lang])
  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])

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
    const offs = [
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

  const value = useMemo(
    () => ({ api, t, lang, settings, setSettings, info, refreshInfo, library, downloads, party, player, toasts, toast }),
    [t, lang, settings, info, refreshInfo, library, downloads, party, player, toasts, toast]
  )
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>
}

export const useStore = () => useContext(StoreCtx)

/** Fonction de traduction de la langue courante */
export const useT = () => useContext(StoreCtx).t

/** Exécute une action asynchrone en affichant l'erreur éventuelle */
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
