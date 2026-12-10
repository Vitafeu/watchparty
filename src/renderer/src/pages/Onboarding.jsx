// Premier lancement : avertissement, dossier, sources, TMDB, préférences
import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import SourceEditor from '../components/SourceEditor.jsx'
import { Field, Spinner } from '../components/ui.jsx'
import { IconFolder, IconCheck } from '../components/Icons.jsx'

const STEPS = 5

export function TmdbKeyField ({ compact = false }) {
  const { api, settings, setSettings, toast } = useStore()
  const [key, setKey] = useState('')
  const [checking, setChecking] = useState(false)

  const save = async () => {
    setChecking(true)
    try {
      await api.catalog.testKey(key)
      setSettings(await api.settings.update({ tmdb: { apiKey: key } }))
      setKey('')
      toast('ok', 'Clé TMDB enregistrée')
    } catch (e) {
      toast('error', e.message)
    } finally {
      setChecking(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {settings.tmdb.hasKey && <span className="pill ok" style={{ alignSelf: 'flex-start' }}><IconCheck width={12} height={12} />Clé configurée</span>}
      <div className="row">
        <input
          className="input"
          type="password"
          placeholder={settings.tmdb.hasKey ? 'Remplacer la clé…' : 'Clé API (v3) ou jeton de lecture (v4)'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          spellCheck={false}
        />
        <button className="btn btn-primary" disabled={!key.trim() || checking} onClick={save}>
          {checking ? <Spinner /> : null}Vérifier
        </button>
      </div>
      {!compact && (
        <div className="small muted">
          Gratuit : crée un compte sur TMDB, puis Paramètres → API.{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); api.app.openExternal('https://www.themoviedb.org/settings/api') }}>Ouvrir la page TMDB</a>
        </div>
      )}
    </div>
  )
}

export default function Onboarding () {
  const { api, settings, setSettings } = useStore()
  const [step, setStep] = useState(0)
  const [agreed, setAgreed] = useState(false)
  const [nickname, setNickname] = useState(settings.party.nickname)
  const [lang, setLang] = useState(settings.prefs.audioLang)
  const [run, busy] = useAction()

  const finish = () =>
    run(async () => {
      setSettings(await api.settings.update({ onboarded: true, party: { nickname }, prefs: { audioLang: lang } }))
    })

  const pages = [
    <>
      <div className="logo" style={{ width: 52, height: 52, fontSize: 20, borderRadius: 15 }}>▶</div>
      <h2>Bienvenue dans WatchParty</h2>
      <p className="muted">
        Cherche des films, télécharge-les dans la meilleure qualité pour ton écran, et regarde-les seul ou à plusieurs,
        parfaitement synchronisés, chacun avec sa propre copie.
      </p>
      <div className="legal">
        WatchParty ne fournit aucun film et n'est lié à aucun site. C'est toi qui choisis les sources où chercher.
        Tu es responsable de leur légalité et du respect du droit d'auteur dans ton pays : utilise des sources
        dont le contenu est libre de droits ou que tu as le droit de télécharger.
      </div>
      <label className="row" style={{ cursor: 'pointer' }}>
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>J'ai compris</span>
      </label>
    </>,
    <>
      <h2>Où ranger les films ?</h2>
      <p className="muted">Les films téléchargés et leurs informations (affiche, titre, source) iront dans ce dossier.</p>
      <div className="row">
        <div className="input mono grow" style={{ fontSize: 13 }}>{settings.downloadDir}</div>
        <button className="btn" onClick={() => run(async () => setSettings(await api.settings.pickDownloadDir()))}>
          <IconFolder />Changer
        </button>
      </div>
    </>,
    <>
      <h2>Tes sources</h2>
      <p className="muted">
        Le plus simple : installe Prowlarr, ajoute-y tes indexeurs, puis clique sur « Connecter Prowlarr ». WatchParty le
        trouve tout seul. Tu peux aussi ajouter un site web ou un flux Torznab.
      </p>
      <SourceEditor />
    </>,
    <>
      <h2>Affiches et films populaires</h2>
      <p className="muted">
        Les affiches, résumés et listes de films populaires viennent de TMDB, une base de films publique. Il faut une clé
        gratuite. Sans clé, tu pourras quand même chercher directement sur tes sources.
      </p>
      <TmdbKeyField />
    </>,
    <>
      <h2>Dernières préférences</h2>
      <Field label="Ton pseudo dans les watchparties">
        <input className="input" maxLength={24} value={nickname} placeholder="Comment on t'appelle ?" onChange={(e) => setNickname(e.target.value)} />
      </Field>
      <Field label="Langue audio préférée" help="Sert à choisir la meilleure version d'un film. Tu choisis quand même tes pistes audio et sous-titres dans le lecteur.">
        <select className="input" value={lang} onChange={(e) => setLang(e.target.value)}>
          <option value="fr">Français (VF, MULTi)</option>
          <option value="en">Anglais</option>
          <option value="orig">Version originale (VO, VOSTFR)</option>
          <option value="any">Peu importe</option>
        </select>
      </Field>
    </>
  ]

  return (
    <div className="onb">
      <div className="onb-card">
        <div className="onb-steps">{Array.from({ length: STEPS }, (_, i) => <i key={i} className={i <= step ? 'on' : ''} />)}</div>
        {pages[step]}
        <div className="onb-foot">
          <button className="btn btn-ghost" onClick={() => setStep((s) => s - 1)} style={{ visibility: step ? 'visible' : 'hidden' }}>Retour</button>
          {step < STEPS - 1
            ? (
              <button className="btn btn-primary" disabled={step === 0 && !agreed} onClick={() => setStep((s) => s + 1)}>
                {step === 2 && !settings.sources.length ? 'Plus tard' : step === 3 && !settings.tmdb.hasKey ? 'Passer' : 'Continuer'}
              </button>
              )
            : (
              <button className="btn btn-primary" disabled={busy} onClick={finish}>C'est parti</button>
              )}
        </div>
      </div>
    </div>
  )
}
