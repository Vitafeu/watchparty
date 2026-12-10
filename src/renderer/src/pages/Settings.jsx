import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { RES_LABEL } from '../lib/format.js'
import SourceEditor from '../components/SourceEditor.jsx'
import { TmdbKeyField } from './Onboarding.jsx'
import { Field, Toggle } from '../components/ui.jsx'
import { IconFolder } from '../components/Icons.jsx'

export default function Settings () {
  const { api, settings, setSettings, info } = useStore()
  const [run] = useAction()
  const [nickname, setNickname] = useState(settings.party.nickname)
  const save = (patch) => run(async () => setSettings(await api.settings.update(patch)))
  const prefs = settings.prefs

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Options</h1>
          <p className="page-sub">Sources, stockage et préférences de qualité</p>
        </div>
      </div>

      <div className="settings-grid">
        <section className="card span2">
          <div className="card-title">Sources de films</div>
          <p className="muted" style={{ marginBottom: 14 }}>
            Le plus simple est de connecter Prowlarr : tous ses indexeurs deviennent une seule source. Tu peux aussi ajouter un site
            web ou un flux Torznab. Tu es responsable de la légalité des sources que tu utilises.
          </p>
          <SourceEditor />
        </section>

        <section className="card">
          <div className="card-title">Stockage</div>
          <Field label="Dossier des films" help="Les nouveaux films vont ici. Les films déjà téléchargés restent où ils sont.">
            <div className="row">
              <div className="input mono grow" style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={settings.downloadDir}>{settings.downloadDir}</div>
              <button className="btn" onClick={() => run(async () => setSettings(await api.settings.pickDownloadDir()))}><IconFolder />Changer</button>
            </div>
          </Field>
          <div style={{ marginTop: 12 }}>
            <Toggle
              title="Continuer à partager après le téléchargement"
              hint="Désactivé : la connexion au réseau torrent se ferme dès qu'un film est terminé"
              checked={prefs.seedAfterDownload}
              onChange={(v) => save({ prefs: { seedAfterDownload: v } })}
            />
          </div>
        </section>

        <section className="card">
          <div className="card-title">Choix de la meilleure version</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Field label="Langue audio préférée">
              <select className="input" value={prefs.audioLang} onChange={(e) => save({ prefs: { audioLang: e.target.value } })}>
                <option value="fr">Français (VF, MULTi)</option>
                <option value="en">Anglais</option>
                <option value="orig">Version originale (VO, VOSTFR)</option>
                <option value="any">Peu importe</option>
              </select>
            </Field>
            <Field label="Résolution maximale" help={info ? `Ton écran : ${info.screen.width}×${info.screen.height}, la version visée est ${RES_LABEL(info.target)}.` : null}>
              <select className="input" value={prefs.maxResolution} onChange={(e) => save({ prefs: { maxResolution: e.target.value } })}>
                <option value="auto">Automatique (selon l'écran)</option>
                <option value="2160">4K</option>
                <option value="1080">1080p</option>
                <option value="720">720p</option>
              </select>
            </Field>
            <Field label="Taille maximale d'un film" help="0 = pas de limite. Les versions plus lourdes sont déclassées, pas cachées.">
              <div className="row">
                <input className="input" type="number" min={0} max={500} step={1} value={prefs.maxSizeGB} onChange={(e) => save({ prefs: { maxSizeGB: Math.max(0, Number(e.target.value) || 0) } })} style={{ width: 120 }} />
                <span className="muted">Go</span>
              </div>
            </Field>
          </div>
        </section>

        <section className="card">
          <div className="card-title">Catalogue TMDB</div>
          <TmdbKeyField />
          <div style={{ marginTop: 14 }}>
            <Field label="Langue des titres et résumés">
              <select className="input" value={settings.tmdb.language} onChange={(e) => save({ tmdb: { language: e.target.value } })}>
                <option value="fr-FR">Français (France)</option>
                <option value="fr-CA">Français (Canada)</option>
                <option value="en-US">English (US)</option>
                <option value="en-GB">English (UK)</option>
                <option value="de-DE">Deutsch</option>
                <option value="it-IT">Italiano</option>
                <option value="es-ES">Español</option>
              </select>
            </Field>
          </div>
        </section>

        <section className="card">
          <div className="card-title">Watchparty</div>
          <Field label="Ton pseudo">
            <div className="row">
              <input className="input" maxLength={24} value={nickname} onChange={(e) => setNickname(e.target.value)} />
              <button className="btn" disabled={nickname === settings.party.nickname} onClick={() => save({ party: { nickname } })}>Enregistrer</button>
            </div>
          </Field>
          <p className="small faint" style={{ marginTop: 12 }}>
            En watchparty, les membres d'une room voient leurs adresses IP respectives (connexion directe, sans serveur).
          </p>
        </section>

        <section className="card span2">
          <div className="card-title">À propos</div>
          <p className="muted">
            WatchParty {info?.version} · Ne fournit aucun contenu : les films viennent uniquement des sources que tu ajoutes.
            Le lecteur est mpv, embarqué dans l'application.
          </p>
        </section>
      </div>
    </div>
  )
}
