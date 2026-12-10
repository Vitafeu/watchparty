/**
 * @file Adding sources (with automatic detection) and managing them.
 */

import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { Spinner } from './ui.jsx'
import { IconGlobe, IconLink, IconPlus, IconTrash, IconCheck, IconRefresh, IconSearch } from './Icons.jsx'

// Detection failures that have a dedicated tip
const TIP_REASONS = ['challenge', 'network', 'blocked', 'noresults']

/**
 * Explains why a detection failed, with the attempts made and a tip.
 *
 * @param {object} props
 * @param {object} props.error Detection result with `ok: false` (`reason`, `message`, `tried`).
 * @param {() => void} props.onOpenSite Opens the site so the user can pass an anti-bot check.
 */
function DetectError ({ error, onOpenSite }) {
  const { t } = useStore()
  return (
    <div className="alert warn" style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <b>{error.message || t('sources.detect.notFound')}</b>
      {TIP_REASONS.includes(error.reason) && <span>{t('sources.tip.' + error.reason)}</span>}
      {(error.reason === 'challenge' || error.reason === 'noresults') && (
        <button className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={onOpenSite}>
          <IconGlobe />{t('sources.openAndRetry')}
        </button>
      )}
      {error.tried?.length > 0 && (
        <details>
          <summary className="small" style={{ cursor: 'pointer' }}>{t('sources.details', { count: error.tried.length })}</summary>
          <ul className="detect-log mono" style={{ margin: '8px 0 0', paddingLeft: 16 }}>
            {error.tried.map((x, i) => (
              <li key={i}>
                {t('sources.step.' + x.step)}{x.render ? ` [${t('sources.browserMode')}]` : ''} — {x.url}
                {' → '}{x.error ?? `${t('sources.results', { count: x.count ?? 0 })}${x.strategy ? ` (${x.strategy})` : ''}`}
                {x.title ? ` “${x.title}”` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/**
 * Form to add a site or a Torznab endpoint: detection, preview, then saving.
 *
 * @param {object} props
 * @param {() => void} [props.onAdded] Called once the source is saved.
 */
function AddSource ({ onAdded }) {
  const { api, setSettings, t } = useStore()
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

  // The user passes the check in a real window, then detection runs again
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
    }, t('sources.added'))

  const kind = result?.type === 'torznab' ? 'Torznab' : result?.render ? t('sources.kind.browserSite') : t('sources.kind.site')

  return (
    <div className="card" style={{ background: 'var(--bg-2)' }}>
      <div className="row">
        <div className="grow">
          <input
            className="input"
            placeholder={t('sources.addPlaceholder')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && input.trim() && !detecting && detect()}
            spellCheck={false}
          />
        </div>
        <button className="btn btn-primary" disabled={!input.trim() || detecting} onClick={detect}>
          {detecting ? <Spinner /> : <IconGlobe />}
          {detecting ? t('sources.analyzing') : t('sources.analyze')}
        </button>
      </div>

      <button className="btn btn-sm btn-ghost" style={{ marginTop: 10 }} onClick={() => setShowKey((v) => !v)}>
        {showKey ? t('common.hide') : t('sources.torznabKeyToggle')}
      </button>
      {showKey && (
        <div style={{ marginTop: 10 }}>
          <input className="input" type="password" placeholder={t('sources.torznabKeyPlaceholder')} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          <div className="small faint" style={{ marginTop: 6 }}>{t('sources.torznabKeyHelp')}</div>
        </div>
      )}

      {detecting && <div className="alert info" style={{ marginTop: 12 }}>{t('sources.detecting')}</div>}
      {error && <DetectError error={error} onOpenSite={openSite} />}

      {result && (
        <div className="alert info" style={{ marginTop: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <b>✓ {result.name}</b> · {kind}
              {result.searchUrl && <div className="small mono" style={{ marginTop: 4, opacity: 0.8, wordBreak: 'break-all' }}>{result.searchUrl}</div>}
              {result.sample?.length > 0 && (
                <ul className="sample">{result.sample.map((s) => <li key={s}>{s}</li>)}</ul>
              )}
            </div>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={add}><IconPlus />{t('common.add')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Prowlarr connection: automatic if Prowlarr is installed on this computer, manual otherwise. */
function ProwlarrCard () {
  const { api, settings, setSettings, toast, t } = useStore()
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
      toast('ok', r.indexers.length ? t('prowlarr.connected', { count: r.indexers.length }) : t('prowlarr.connectedEmpty'))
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
            ? (
              <span className={'pill ' + (existing.indexerCount ? 'ok' : 'warn')} style={{ marginLeft: 10 }}>
                <span className="dot" />{existing.indexerCount ? t('prowlarr.indexers', { count: existing.indexerCount }) : t('prowlarr.noIndexer')}
              </span>
              )
            : <span className="pill" style={{ marginLeft: 10 }}>{t('common.recommended')}</span>}
          <p className="muted small" style={{ marginTop: 6, maxWidth: 560 }}>
            {existing ? t('prowlarr.connectedHelp') : t('prowlarr.help')}
          </p>
        </div>
        <div className="row">
          {existing && <button className="btn btn-sm" onClick={openIndexers}><IconSearch />{t('prowlarr.manage')}</button>}
          <button className={'btn btn-sm' + (existing ? '' : ' btn-primary')} disabled={busy} onClick={() => connect()}>
            {busy ? <Spinner /> : <IconLink />}{existing ? t('prowlarr.reconnect') : t('prowlarr.connect')}
          </button>
        </div>
      </div>

      {error && <div className="alert warn" style={{ marginTop: 12 }}>{error}</div>}

      {manual && (
        <div className="row" style={{ marginTop: 12 }}>
          <input className="input" style={{ maxWidth: 260 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:9696" spellCheck={false} />
          <input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={t('prowlarr.keyPlaceholder')} />
          <button className="btn btn-primary" disabled={busy || !apiKey.trim()} onClick={() => connect({ url, apiKey })}>{t('prowlarr.connectShort')}</button>
        </div>
      )}
      {existing && !existing.indexerCount && <div className="alert info" style={{ marginTop: 12 }}>{t('prowlarr.addIndexersHint')}</div>}
    </div>
  )
}

/** Prowlarr card, saved sources (test, enable, remove) and the form to add one. */
export default function SourceEditor () {
  const { api, settings, setSettings, toast, t } = useStore()
  const [testing, setTesting] = useState(null)
  const [run] = useAction()
  const sources = settings?.sources ?? []

  const test = async (s) => {
    setTesting(s.id)
    try {
      const r = await api.sources.test(s.id)
      if (r.indexers === 0) toast('error', t('prowlarr.noIndexerConfigured'))
      else if (r.count) toast('ok', t('sources.testOk', { name: s.name, count: r.count }))
      else toast('error', t('sources.testEmpty', { name: s.name }))
    } catch (e) {
      toast('error', `${s.name}: ${e.message}`)
    } finally {
      setTesting(null)
    }
  }

  const kindLabel = (s) => (s.type === 'prowlarr' ? 'Prowlarr' : s.type === 'torznab' ? 'Torznab' : s.render ? t('sources.kind.browser') : t('sources.kind.web'))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <ProwlarrCard />
      <details>
        <summary className="small muted" style={{ cursor: 'pointer', marginBottom: 10 }}>{t('sources.addOther')}</summary>
        <AddSource />
      </details>
      {sources.length > 0 && (
        <div className="src-list">
          {sources.map((s) => (
            <div key={s.id} className="src">
              <span className={'pill' + (s.type === 'prowlarr' ? ' accent' : '')}>
                {s.type === 'html' ? <IconGlobe width={13} height={13} /> : <IconLink width={13} height={13} />}
                {kindLabel(s)}
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="src-name">{s.name}</div>
                <div className="src-url">{s.searchUrl ?? s.url}</div>
              </div>
              <div className="row">
                <button className="btn btn-sm btn-icon" title={t('sources.test')} disabled={testing === s.id} onClick={() => test(s)}>
                  {testing === s.id ? <Spinner /> : <IconRefresh />}
                </button>
                <span className="switch" title={s.enabled ? t('sources.enabled') : t('sources.disabled')}>
                  <input type="checkbox" checked={s.enabled} onChange={(e) => run(async () => setSettings(await api.sources.update(s.id, { enabled: e.target.checked })))} />
                  <i />
                </span>
                <button className="btn btn-sm btn-icon btn-danger" title={t('common.delete')} onClick={() => run(async () => setSettings(await api.sources.remove(s.id)))}>
                  <IconTrash />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {!sources.length && (
        <div className="small muted"><IconCheck width={13} height={13} style={{ verticalAlign: -2 }} /> {t('sources.none')}</div>
      )}
    </div>
  )
}
