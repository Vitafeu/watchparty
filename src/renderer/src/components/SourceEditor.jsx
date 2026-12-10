// Ajout (avec détection automatique) et gestion des sources de films
import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { Spinner } from './ui.jsx'
import { IconGlobe, IconLink, IconPlus, IconTrash, IconCheck, IconRefresh, IconSearch } from './Icons.jsx'

const TIPS = {
  challenge: "Ce site affiche une vérification anti-robot que l'app ne peut pas passer seule. Ouvre-le, passe la vérification (case à cocher), puis ferme la fenêtre : l'analyse reprend avec ta session.",
  network: "Vérifie que le site s'ouvre dans ton navigateur habituel. S'il est bloqué par ton fournisseur, ton DNS ou ton antivirus, l'app ne pourra pas y accéder non plus.",
  blocked: "Le site refuse les connexions de l'app. Passe plutôt par Prowlarr, qui gère ses indexeurs lui-même.",
  noresults: "Le site répond, mais je ne reconnais pas ses pages de résultats. Fais une recherche dans ton navigateur, copie l'adresse de la page de résultats et remplace le mot cherché par {q}. Sinon, passe par Prowlarr ou Jackett (Torznab).",
  error: ''
}

function DetectError ({ error, onOpenSite }) {
  return (
    <div className="alert warn" style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <b>{error.message || "Je n'ai pas trouvé comment chercher sur ce site."}</b>
      {TIPS[error.reason] && <span>{TIPS[error.reason]}</span>}
      {(error.reason === 'challenge' || error.reason === 'noresults') && (
        <button className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={onOpenSite}>
          <IconGlobe />Ouvrir le site et réessayer
        </button>
      )}
      {error.tried?.length > 0 && (
        <details>
          <summary className="small" style={{ cursor: 'pointer' }}>Détails de l'analyse ({error.tried.length} essais)</summary>
          <ul className="detect-log mono" style={{ margin: '8px 0 0', paddingLeft: 16 }}>
            {error.tried.map((t, i) => (
              <li key={i}>
                {t.step}{t.render ? ' [navigateur]' : ''} — {t.url}
                {' → '}{t.error ?? `${t.count ?? 0} résultat(s)${t.strategy ? ` (${t.strategy})` : ''}`}
                {t.title ? ` « ${t.title} »` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function AddSource ({ onAdded }) {
  const { api, setSettings } = useStore()
  const [input, setInput] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [run, busy] = useAction()

  const detect = async () => {
    setError(null)
    setResult(null)
    setDetecting(true)
    try {
      const r = await api.sources.detect(input, apiKey)
      if (r.ok) setResult(r)
      else setError(r)
    } catch (e) {
      setError({ reason: 'error', message: e.message, tried: [] })
    } finally {
      setDetecting(false)
    }
  }

  // l'utilisateur passe la vérification dans une vraie fenêtre, puis on relance
  const openSite = async () => {
    try {
      await api.sources.openSite(input)
      detect()
    } catch (e) {
      setError({ reason: 'error', message: e.message, tried: [] })
    }
  }

  const add = () =>
    run(async () => {
      const s = await api.sources.add({ ...result, apiKey })
      setSettings(s)
      setInput('')
      setApiKey('')
      setResult(null)
      onAdded?.()
    }, 'Source ajoutée')

  return (
    <div className="card" style={{ background: 'var(--bg-2)' }}>
      <div className="row">
        <div className="grow">
          <input
            className="input"
            placeholder="Adresse du site, ex. exemple.org (ou URL avec {q})"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && input.trim() && !detecting && detect()}
            spellCheck={false}
          />
        </div>
        <button className="btn btn-primary" disabled={!input.trim() || detecting} onClick={detect}>
          {detecting ? <Spinner /> : <IconGlobe />}
          {detecting ? 'Analyse…' : 'Analyser'}
        </button>
      </div>

      <button className="btn btn-sm btn-ghost" style={{ marginTop: 10 }} onClick={() => setShowKey((v) => !v)}>
        {showKey ? 'Masquer' : 'Prowlarr / Jackett (Torznab) : clé API'}
      </button>
      {showKey && (
        <div style={{ marginTop: 10 }}>
          <input className="input" type="password" placeholder="Clé API Torznab (laisser vide pour un site web)" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          <div className="small faint" style={{ marginTop: 6 }}>
            Pour Prowlarr, colle l'adresse du flux Torznab d'un indexeur (bouton « Copy Torznab Feed ») ou de toute l'instance, et sa clé API.
          </div>
        </div>
      )}

      {detecting && (
        <div className="alert info" style={{ marginTop: 12 }}>
          J'essaie de comprendre comment fonctionne la recherche sur ce site. Ça peut prendre jusqu'à une minute si le site est protégé.
        </div>
      )}
      {error && <DetectError error={error} onOpenSite={openSite} />}

      {result && (
        <div className="alert info" style={{ marginTop: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <b>✓ {result.name}</b> · {result.type === 'torznab' ? 'Torznab' : result.render ? 'site (mode navigateur)' : 'site web'}
              {result.searchUrl && <div className="small mono" style={{ marginTop: 4, opacity: 0.8, wordBreak: 'break-all' }}>{result.searchUrl}</div>}
              {result.sample?.length > 0 && (
                <ul className="sample">{result.sample.map((s) => <li key={s}>{s}</li>)}</ul>
              )}
            </div>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={add}><IconPlus />Ajouter</button>
          </div>
        </div>
      )}
    </div>
  )
}

// Connexion à Prowlarr : automatique si Prowlarr est installé sur ce PC
function ProwlarrCard () {
  const { api, settings, setSettings, toast } = useStore()
  const existing = settings.sources.find((s) => s.type === 'prowlarr')
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState(false)
  const [url, setUrl] = useState('http://localhost:9696')
  const [apiKey, setApiKey] = useState('')
  const [error, setError] = useState(null)

  const connect = async (opts = {}) => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.sources.prowlarrConnect(opts)
      setSettings(r.settings)
      setManual(false)
      setApiKey('')
      toast('ok', r.indexers.length
        ? `Prowlarr connecté : ${r.indexers.length} indexeur(s)`
        : 'Prowlarr connecté, mais aucun indexeur n\'y est encore configuré')
    } catch (e) {
      setError(e.message)
      setManual(true)
    } finally {
      setBusy(false)
    }
  }

  const openIndexers = () => api.app.openExternal((existing?.url ?? url) + '/indexers').catch((e) => toast('error', e.message))

  return (
    <div className="card" style={{ background: 'linear-gradient(135deg, rgba(139,123,255,.12), rgba(60,200,244,.05)), var(--bg-2)', borderColor: 'rgba(139,123,255,.3)' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <b style={{ fontSize: 15 }}>Prowlarr</b>
          {existing
            ? <span className={'pill ' + (existing.indexerCount ? 'ok' : 'warn')} style={{ marginLeft: 10 }}>
                <span className="dot" />{existing.indexerCount ? `${existing.indexerCount} indexeur(s)` : 'Aucun indexeur'}
              </span>
            : <span className="pill" style={{ marginLeft: 10 }}>Recommandé</span>}
          <p className="muted small" style={{ marginTop: 6, maxWidth: 560 }}>
            {existing
              ? 'Tous les indexeurs que tu ajoutes dans Prowlarr sont utilisés automatiquement par WatchParty.'
              : 'Si Prowlarr est installé sur ce PC, WatchParty le trouve tout seul et cherche sur tous ses indexeurs à la fois.'}
          </p>
        </div>
        <div className="row">
          {existing && <button className="btn btn-sm" onClick={openIndexers}><IconSearch />Gérer les indexeurs</button>}
          <button className={'btn btn-sm' + (existing ? '' : ' btn-primary')} disabled={busy} onClick={() => connect()}>
            {busy ? <Spinner /> : <IconLink />}{existing ? 'Reconnecter' : 'Connecter Prowlarr'}
          </button>
        </div>
      </div>

      {error && <div className="alert warn" style={{ marginTop: 12 }}>{error}</div>}

      {manual && (
        <div className="row" style={{ marginTop: 12 }}>
          <input className="input" style={{ maxWidth: 260 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:9696" spellCheck={false} />
          <input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Clé API (Settings → General)" />
          <button className="btn btn-primary" disabled={busy || !apiKey.trim()} onClick={() => connect({ url, apiKey })}>Connecter</button>
        </div>
      )}
      {existing && !existing.indexerCount && (
        <div className="alert info" style={{ marginTop: 12 }}>
          Ajoute des indexeurs dans Prowlarr (bouton « Gérer les indexeurs »), puis clique sur « Reconnecter ».
        </div>
      )}
    </div>
  )
}

export default function SourceEditor () {
  const { api, settings, setSettings, toast } = useStore()
  const [testing, setTesting] = useState(null)
  const [run] = useAction()
  const sources = settings?.sources ?? []

  const test = async (s) => {
    setTesting(s.id)
    try {
      const r = await api.sources.test(s.id)
      if (r.indexers === 0) toast('error', 'Aucun indexeur configuré dans Prowlarr')
      else toast(r.count ? 'ok' : 'error', r.count ? `${s.name} : ${r.count} résultats pour « matrix »` : `${s.name} : aucun résultat`)
    } catch (e) {
      toast('error', `${s.name} : ${e.message}`)
    } finally {
      setTesting(null)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <ProwlarrCard />
      <details>
        <summary className="small muted" style={{ cursor: 'pointer', marginBottom: 10 }}>Ajouter un site web ou un flux Torznab</summary>
        <AddSource />
      </details>
      {sources.length > 0 && (
        <div className="src-list">
          {sources.map((s) => (
            <div key={s.id} className="src">
              <span className={'pill' + (s.type === 'prowlarr' ? ' accent' : '')}>
                {s.type === 'html' ? <IconGlobe width={13} height={13} /> : <IconLink width={13} height={13} />}
                {s.type === 'prowlarr' ? 'Prowlarr' : s.type === 'torznab' ? 'Torznab' : s.render ? 'Navigateur' : 'Web'}
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="src-name">{s.name}</div>
                <div className="src-url">{s.searchUrl ?? s.url}</div>
              </div>
              <div className="row">
                <button className="btn btn-sm btn-icon" title="Tester" disabled={testing === s.id} onClick={() => test(s)}>
                  {testing === s.id ? <Spinner /> : <IconRefresh />}
                </button>
                <span className="switch" title={s.enabled ? 'Active' : 'Désactivée'}>
                  <input type="checkbox" checked={s.enabled} onChange={(e) => run(async () => setSettings(await api.sources.update(s.id, { enabled: e.target.checked })))} />
                  <i />
                </span>
                <button className="btn btn-sm btn-icon btn-danger" title="Supprimer" onClick={() => run(async () => setSettings(await api.sources.remove(s.id)))}>
                  <IconTrash />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {!sources.length && (
        <div className="small muted"><IconCheck width={13} height={13} style={{ verticalAlign: -2 }} /> Aucune source pour l'instant. Tu pourras en ajouter à tout moment dans les options.</div>
      )}
    </div>
  )
}

