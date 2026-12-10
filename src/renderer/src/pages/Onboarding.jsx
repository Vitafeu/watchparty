/**
 * @file First launch: language and notice, folder, sources, TMDB, preferences.
 */

import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { LANGUAGES } from '../../../shared/i18n/index.js'
import SourceEditor from '../components/SourceEditor.jsx'
import { Field, Spinner } from '../components/ui.jsx'
import { IconFolder, IconCheck, IconGlobe } from '../components/Icons.jsx'

const STEPS = 5

/** Language picker of the app (saved at once). */
export function LanguageSelect () {
  const { api, settings, setSettings, t } = useStore()
  const [run] = useAction()
  return (
    <label className="row" style={{ gap: 10 }}>
      <IconGlobe width={18} height={18} style={{ color: 'var(--muted)', flex: 'none' }} />
      <select
        className="input"
        aria-label={t('settings.language')}
        value={settings.ui.language}
        onChange={(e) => run(async () => setSettings(await api.settings.update({ ui: { language: e.target.value } })))}
      >
        {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
      </select>
    </label>
  )
}

/**
 * TMDB key field, tested before being saved.
 *
 * @param {{ compact?: boolean }} props Shorter version for the settings page.
 */
export function TmdbKeyField ({ compact = false }) {
  const { api, settings, setSettings, toast, t } = useStore()
  const [key, setKey] = useState('')
  const [checking, setChecking] = useState(false)

  const save = async () => {
    setChecking(true)
    try {
      await api.catalog.testKey(key)
      setSettings(await api.settings.update({ tmdb: { apiKey: key } }))
      setKey('')
      toast('ok', t('tmdb.saved'))
    } catch (e) {
      toast('error', e.message)
    } finally {
      setChecking(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {settings.tmdb.hasKey && <span className="pill ok" style={{ alignSelf: 'flex-start' }}><IconCheck width={12} height={12} />{t('tmdb.configured')}</span>}
      <div className="row">
        <input
          className="input"
          type="password"
          placeholder={settings.tmdb.hasKey ? t('tmdb.replacePlaceholder') : t('tmdb.keyPlaceholder')}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          spellCheck={false}
        />
        <button className="btn btn-primary" disabled={!key.trim() || checking} onClick={save}>
          {checking ? <Spinner /> : null}{t('common.verify')}
        </button>
      </div>
      {!compact && (
        <div className="small muted">
          {t('tmdb.howTo')}{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); api.app.openExternal('https://www.themoviedb.org/settings/api') }}>{t('tmdb.openPage')}</a>
        </div>
      )}
    </div>
  )
}

/** First-launch wizard. */
export default function Onboarding () {
  const { api, settings, setSettings, t } = useStore()
  const [step, setStep] = useState(0)
  const [agreed, setAgreed] = useState(false)
  const [nickname, setNickname] = useState(settings.party.nickname)
  const [audio, setAudio] = useState(null) // null = value from the settings (follows the chosen language)
  const [run, busy] = useAction()
  const audioLang = audio ?? settings.prefs.audioLang

  const finish = () =>
    run(async () => {
      setSettings(await api.settings.update({ onboarded: true, party: { nickname }, prefs: { audioLang } }))
    })

  const pages = [
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="brand brand-lg" aria-label="WatchParty"><span>Watch</span><span>Party</span></div>
        <div style={{ width: 200 }}><LanguageSelect /></div>
      </div>
      <h2>{t('onb.welcome.title')}</h2>
      <p className="muted">{t('onb.welcome.text')}</p>
      <div className="legal">{t('onb.welcome.legal')}</div>
      <label className="row" style={{ cursor: 'pointer' }}>
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>{t('onb.welcome.agree')}</span>
      </label>
    </>,
    <>
      <h2>{t('onb.folder.title')}</h2>
      <p className="muted">{t('onb.folder.text')}</p>
      <div className="row">
        <div className="input mono grow" style={{ fontSize: 13 }}>{settings.downloadDir}</div>
        <button className="btn" onClick={() => run(async () => setSettings(await api.settings.pickDownloadDir()))}>
          <IconFolder />{t('common.change')}
        </button>
      </div>
    </>,
    <>
      <h2>{t('onb.sources.title')}</h2>
      <p className="muted">{t('onb.sources.text')}</p>
      <SourceEditor />
    </>,
    <>
      <h2>{t('onb.tmdb.title')}</h2>
      <p className="muted">{t('onb.tmdb.text')}</p>
      <TmdbKeyField />
    </>,
    <>
      <h2>{t('onb.prefs.title')}</h2>
      <Field label={t('onb.prefs.nickname')}>
        <input className="input" maxLength={24} value={nickname} placeholder={t('onb.prefs.nicknamePlaceholder')} onChange={(e) => setNickname(e.target.value)} />
      </Field>
      <Field label={t('prefs.audioLang')} help={t('prefs.audioLangHelp')}>
        <AudioLangSelect value={audioLang} onChange={setAudio} />
      </Field>
    </>
  ]

  const nextLabel =
    step === 2 && !settings.sources.length ? t('common.later')
      : step === 3 && !settings.tmdb.hasKey ? t('common.skip')
        : t('common.continue')

  return (
    <div className="onb">
      <div className="onb-card">
        <div className="onb-steps">{Array.from({ length: STEPS }, (_, i) => <i key={i} className={i <= step ? 'on' : ''} />)}</div>
        {pages[step]}
        <div className="onb-foot">
          <button className="btn btn-ghost" onClick={() => setStep((s) => s - 1)} style={{ visibility: step ? 'visible' : 'hidden' }}>{t('common.back')}</button>
          {step < STEPS - 1
            ? <button className="btn btn-primary" disabled={step === 0 && !agreed} onClick={() => setStep((s) => s + 1)}>{nextLabel}</button>
            : <button className="btn btn-primary" disabled={busy} onClick={finish}>{t('onb.finish')}</button>}
        </div>
      </div>
    </div>
  )
}

/**
 * Preferred audio language.
 *
 * @param {object} props
 * @param {string} props.value `en`, `fr`, `orig` or `any`.
 * @param {(value: string) => void} props.onChange Called with the new value.
 */
export function AudioLangSelect ({ value, onChange }) {
  const { t } = useStore()
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {['en', 'fr', 'orig', 'any'].map((c) => <option key={c} value={c}>{t('prefs.audio.' + c)}</option>)}
    </select>
  )
}
