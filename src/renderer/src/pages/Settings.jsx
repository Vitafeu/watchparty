/**
 * @file Settings page: language, Watch Together, sources, storage, quality, TMDB and about.
 */

import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { RES_LABEL } from '../lib/format.js'
import SourceEditor from '../components/SourceEditor.jsx'
import { TmdbKeyField, LanguageSelect, AudioLangSelect } from './Onboarding.jsx'
import { Field, Toggle } from '../components/ui.jsx'
import { IconFolder, IconCopy } from '../components/Icons.jsx'

// Languages offered for the TMDB pages
const TMDB_LANGS = [
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['fr-FR', 'Français (France)'],
  ['fr-CA', 'Français (Canada)'],
  ['de-DE', 'Deutsch'],
  ['es-ES', 'Español'],
  ['it-IT', 'Italiano']
]

/** Copies the diagnostic report, to send it to whoever helps when something goes wrong. */
function DiagnosticsRow () {
  const { api, toast, t } = useStore()
  const [text, setText] = useState(null)
  const copy = async () => {
    try {
      const report = await api.app.diagnostics()
      await navigator.clipboard.writeText(report)
      setText(report)
      toast('ok', t('diag.copied'))
    } catch (e) {
      toast('error', e.message)
    }
  }
  return (
    <div style={{ marginTop: 12 }}>
      <div className="row wrap">
        <button className="btn btn-sm" onClick={copy}><IconCopy />{t('diag.copy')}</button>
        <span className="small faint">{t('diag.hint')}</span>
      </div>
      {text && (
        <details style={{ marginTop: 8 }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>{t('diag.show')}</summary>
          <pre className="update-notes" style={{ maxHeight: '40vh', marginTop: 8, fontFamily: 'ui-monospace, monospace', fontSize: 11.5 }}>{text}</pre>
        </details>
      )}
    </div>
  )
}

/** Version of the app and its updates (installed app only). */
function UpdateRow () {
  const { api, update, setUpdateAccepted, toast, t } = useStore()
  const [checking, setChecking] = useState(false)
  if (!update) return null
  if (update.status === 'unsupported') return <p className="small faint" style={{ marginTop: 10 }}>{t('update.unsupported')}</p>
  const text = {
    idle: '',
    checking: t('update.checking'),
    latest: t('update.latest'),
    available: t('update.availableShort', { version: update.version }),
    downloading: t('update.downloading', { version: update.version ?? '' }) + ` (${Math.round((update.progress ?? 0) * 100)} %)`,
    ready: t('update.ready', { version: update.version }),
    error: t('update.error', { error: update.error ?? '' })
  }[update.status]
  const check = async () => {
    setChecking(true)
    try { await api.update.check() } catch (e) { toast('error', e.message) } finally { setChecking(false) }
  }
  return (
    <div className="row wrap" style={{ marginTop: 12 }}>
      {update.status === 'ready'
        ? <button className="btn btn-primary btn-sm" onClick={() => api.update.install()}>{t('update.restart')}</button>
        : update.status === 'available'
          ? <button className="btn btn-primary btn-sm" onClick={() => { setUpdateAccepted(true); api.update.download().catch((e) => toast('error', e.message)) }}>{t('update.now')}</button>
          : <button className="btn btn-sm" disabled={checking || update.status === 'checking' || update.status === 'downloading'} onClick={check}>{t('update.check')}</button>}
      {text && <span className="small muted">{text}</span>}
    </div>
  )
}

/** Settings page. */
export default function Settings () {
  const { api, settings, setSettings, info, t } = useStore()
  const [run] = useAction()
  const [nickname, setNickname] = useState(settings.party.nickname)
  const save = (patch) => run(async () => setSettings(await api.settings.update(patch)))
  const prefs = settings.prefs

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('settings.title')}</h1>
          <p className="page-sub">{t('settings.sub')}</p>
        </div>
      </div>

      <div className="settings-grid">
        <section className="card">
          <div className="card-title">{t('settings.general')}</div>
          <Field label={t('settings.language')}>
            <LanguageSelect />
          </Field>
          <p className="small faint" style={{ marginTop: 10 }}>{t('settings.languageHelp')}</p>
          <div style={{ marginTop: 12 }}>
            <Toggle
              title={t('settings.fullscreen')}
              hint={t('settings.fullscreenHint')}
              checked={prefs.fullscreen !== false}
              onChange={(v) => save({ prefs: { fullscreen: v } })}
            />
            {info?.discord && (
              <>
                <Toggle
                  title={t('settings.discord')}
                  hint={t('settings.discordHint')}
                  checked={prefs.discord === true}
                  onChange={(v) => save({ prefs: { discord: v } })}
                />
                {prefs.discord && (
                  <Toggle
                    title={t('settings.discordTitle')}
                    hint={t('settings.discordTitleHint')}
                    checked={prefs.discordTitle !== false}
                    onChange={(v) => save({ prefs: { discordTitle: v } })}
                  />
                )}
              </>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-title">{t('settings.party')}</div>
          <Field label={t('settings.nickname')}>
            <div className="row">
              <input className="input" maxLength={24} value={nickname} onChange={(e) => setNickname(e.target.value)} />
              <button className="btn" disabled={nickname === settings.party.nickname} onClick={() => save({ party: { nickname } })}>{t('common.save')}</button>
            </div>
          </Field>
          <p className="small faint" style={{ marginTop: 12 }}>{t('settings.partyIpNote')}</p>
        </section>

        <section className="card span2">
          <div className="card-title">{t('settings.sources')}</div>
          <p className="muted" style={{ marginBottom: 14 }}>{t('settings.sourcesHelp')}</p>
          <SourceEditor />
        </section>

        <section className="card">
          <div className="card-title">{t('settings.storage')}</div>
          <Field label={t('settings.folder')} help={t('settings.folderHelp')}>
            <div className="row">
              <div className="input mono grow" style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={settings.downloadDir}>{settings.downloadDir}</div>
              <button className="btn" onClick={() => run(async () => setSettings(await api.settings.pickDownloadDir()))}><IconFolder />{t('common.change')}</button>
            </div>
          </Field>
          <div style={{ marginTop: 12 }}>
            <Toggle
              title={t('settings.seed')}
              hint={t('settings.seedHint')}
              checked={prefs.seedAfterDownload}
              onChange={(v) => save({ prefs: { seedAfterDownload: v } })}
            />
          </div>
        </section>

        <section className="card">
          <div className="card-title">{t('settings.quality')}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Field label={t('prefs.audioLang')}>
              <AudioLangSelect value={prefs.audioLang} onChange={(v) => save({ prefs: { audioLang: v } })} />
            </Field>
            <Field
              label={t('settings.maxRes')}
              help={info ? t('settings.maxResHelp', { w: info.screen.width, h: info.screen.height, res: RES_LABEL(info.target) }) : null}
            >
              <select className="input" value={prefs.maxResolution} onChange={(e) => save({ prefs: { maxResolution: e.target.value } })}>
                <option value="auto">{t('settings.maxResAuto')}</option>
                <option value="2160">4K</option>
                <option value="1080">1080p</option>
                <option value="720">720p</option>
              </select>
            </Field>
            <Field label={t('settings.maxSize')} help={t('settings.maxSizeHelp')}>
              <div className="row">
                <input className="input" type="number" min={0} max={500} step={1} value={prefs.maxSizeGB} onChange={(e) => save({ prefs: { maxSizeGB: Math.max(0, Number(e.target.value) || 0) } })} style={{ width: 120 }} />
                <span className="muted">{t('unit.gb')}</span>
              </div>
            </Field>
          </div>
        </section>

        <section className="card">
          <div className="card-title">{t('settings.tmdb')}</div>
          <TmdbKeyField />
          <div style={{ marginTop: 14 }}>
            <Field label={t('settings.tmdbLanguage')}>
              <select className="input" value={settings.tmdb.language} onChange={(e) => save({ tmdb: { language: e.target.value } })}>
                {TMDB_LANGS.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </Field>
          </div>
        </section>

        <section className="card">
          <div className="card-title">{t('settings.about')}</div>
          <p className="muted">{t('settings.aboutText', { version: info?.version ?? '' })}</p>
          <UpdateRow />
          <DiagnosticsRow />
          {info && (
            <p className={'small' + (info.sandbox ? ' faint' : '')} style={{ marginTop: 10, color: info.sandbox ? undefined : 'var(--alarm)' }}>
              {info.sandbox ? t('settings.sandboxOn') : t('settings.sandboxOff')}
            </p>
          )}
        </section>
      </div>
    </div>
  )
}
