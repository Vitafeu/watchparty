// Watchparty : accueil (créer / rejoindre) puis la room
import { useEffect, useRef, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtSpeed, colorFor } from '../lib/format.js'
import { Empty, Progress, Spinner, Toggle } from '../components/ui.jsx'
import { IconPlus, IconCopy, IconPlay, IconLink, IconLibrary, IconLock, IconFilm } from '../components/Icons.jsx'

const CONN = { connecting: 'Connexion au réseau…', searching: 'Recherche des autres membres…', ready: 'Connecté' }
const NET = {
  online: ['ok', 'Réseau torrent actif'],
  room: ['warn', 'Mode privé · room uniquement'],
  offline: ['', 'Réseau torrent coupé']
}

function Lobby () {
  const { api, settings } = useStore()
  const { navigate } = useRouter()
  const [code, setCode] = useState('')
  const [run, busy] = useAction()

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Watchparty</h1>
          <p className="page-sub">Regardez ensemble, chacun avec sa copie : qualité maximale, zéro lag, aucun serveur.</p>
        </div>
      </div>
      <div className="lobby-cards">
        <div className="card">
          <h3>Lancer une party</h3>
          <p className="muted">
            Le plus simple : ouvre la fiche d'un film ou un film de ta librairie et choisis « Watchparty ». Tu peux aussi créer
            une room vide et choisir le film ensuite.
          </p>
          <div className="row wrap">
            <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.party.create({}))}><IconPlus />Room vide</button>
            <button className="btn" onClick={() => navigate('library')}><IconLibrary />Depuis la librairie</button>
          </div>
        </div>
        <div className="card">
          <h3>Rejoindre</h3>
          <p className="muted">Entre le code envoyé par le host{settings.party.nickname ? `, tu apparaîtras comme ${settings.party.nickname}` : ''}.</p>
          <form className="row" onSubmit={(e) => { e.preventDefault(); code.trim() && run(() => api.party.join({ code })) }}>
            <input className="input mono" placeholder="Code de la room" value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} autoComplete="off" />
            <button className="btn btn-primary" disabled={!code.trim() || busy}>Rejoindre</button>
          </form>
        </div>
      </div>
    </div>
  )
}

function Members ({ party }) {
  return (
    <ul className="members">
      {party.members.map((m) => {
        const pct = m.phase === 'done' ? 100 : m.phase === 'downloading' ? Math.round(m.progress * 100) : 0
        const state = m.watching ? 'Regarde ▶' : { idle: 'En attente', metadata: 'Préparation…', downloading: `${pct} %`, done: 'Prêt ✓' }[m.phase]
        return (
          <li key={m.id} className="member">
            <div className="avatar" style={{ background: colorFor(m.name) }}>{(m.name[0] || '?').toUpperCase()}</div>
            <div style={{ minWidth: 0 }}>
              <div className="m-top">
                <span className="m-name">{m.name}</span>
                {m.host && <span className="tag" style={{ color: 'var(--warn)' }}>Host</span>}
                {m.me && <span className="tag">Toi</span>}
              </div>
              <Progress value={pct / 100} ok={m.phase === 'done'} />
            </div>
            <div className={'m-state' + (m.phase === 'done' ? ' ok' : '')}>{state}</div>
          </li>
        )
      })}
    </ul>
  )
}

function FilmChooser () {
  const { api, library } = useStore()
  const [magnet, setMagnet] = useState('')
  const [run, busy] = useAction()
  const ready = library.filter((it) => it.status === 'done' && it.available)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {ready.length > 0 && (
        <select className="input" defaultValue="" onChange={(e) => e.target.value && run(() => api.party.share({ type: 'library', infoHash: e.target.value }))}>
          <option value="" disabled>Choisir un film de ta librairie…</option>
          {ready.map((it) => <option key={it.infoHash} value={it.infoHash}>{it.meta.title}{it.meta.year ? ` (${it.meta.year})` : ''}</option>)}
        </select>
      )}
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api.party.share({ type: 'magnet', magnet })) }}>
        <input className="input" placeholder={ready.length ? '…ou coller un lien magnet' : 'Coller un lien magnet'} value={magnet} onChange={(e) => setMagnet(e.target.value)} spellCheck={false} />
        <button className="btn" disabled={!magnet.trim() || busy}><IconLink />Lancer</button>
      </form>
      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => api.party.pickTorrent())}>Fichier .torrent…</button>
    </div>
  )
}

function Room ({ party }) {
  const { api } = useStore()
  const [run, busy] = useAction()
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const log = useRef(null)
  const s = party.summary
  const t = party.torrent
  const net = NET[s.net]

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [party.chat.length])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(party.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }

  let hint
  if (!s.hasTorrent) hint = party.isHost ? 'Choisis le film : tout le monde le téléchargera de son côté.' : 'En attente du host : il va choisir le film.'
  else if (!s.allDone) hint = s.total > 1 ? `${s.done}/${s.total} ont terminé. Le film pourra être lancé quand tout le monde aura fini.` : 'Téléchargement en cours… invite tes amis avec le code.'
  else hint = 'Tout le monde est prêt. Bon film !'

  const waiting = party.members.filter((m) => m.phase !== 'done').map((m) => (m.me ? 'toi' : m.name))

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Watchparty</h1>
          <p className="page-sub">{hint}</p>
        </div>
        <div className="row">
          <button className="code-chip" onClick={copy} title="Copier le code">
            <span className="label">{copied ? 'Copié ✓' : 'Code'}</span>
            <b>{party.code}</b>
            <IconCopy width={14} height={14} />
          </button>
          <span className={'pill' + (party.status === 'ready' ? ' ok' : '')}>
            {party.status === 'ready' ? <span className="dot" /> : <Spinner />}
            {CONN[party.status]}
          </span>
          <button className="btn btn-ghost" onClick={() => run(() => api.party.leave())}>Quitter</button>
        </div>
      </div>

      {party.error && <div className="alert" style={{ marginBottom: 16 }}>{party.error}</div>}

      <div className="party-grid">
        <div className="party-col">
          <section className="card">
            <div className="card-title">
              Film
              {net && <span className={'pill ' + net[0]}>{s.net === 'offline' && <IconLock width={12} height={12} />}{net[1]}</span>}
            </div>
            {party.meta
              ? (
                <div className="film-card">
                  <div className="thumb">{party.meta.posterPath ? <img src={img(party.meta.posterPath, 'w185')} alt="" /> : null}</div>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ fontSize: 18 }}>{party.meta.title} {party.meta.year && <span className="muted" style={{ fontWeight: 500 }}>({party.meta.year})</span>}</h3>
                    <div style={{ margin: '12px 0 8px' }}>
                      <Progress large value={t?.progress ?? 0} ok={t?.phase === 'done'} indeterminate={!t || t.phase === 'metadata'} />
                    </div>
                    <div className="dl-stats">
                      {(!t || t.phase === 'metadata') && <span>Récupération des informations du torrent…</span>}
                      {t?.phase === 'downloading' && (
                        <>
                          <span><b>{(t.progress * 100).toFixed(1)} %</b></span>
                          <span>{fmtBytes(t.downloaded)} / {fmtBytes(t.length)}</span>
                          <span>{fmtSpeed(t.speed)}</span>
                          <span>{t.peers} pairs</span>
                        </>
                      )}
                      {t?.phase === 'done' && <span className="seed">Téléchargé ✓ {fmtBytes(t.length)}</span>}
                    </div>
                  </div>
                </div>
                )
              : party.isHost ? <FilmChooser /> : <Empty icon={IconFilm}>Le host n'a pas encore choisi de film.</Empty>}
            {party.meta && party.isHost && !s.allDone && (
              <details style={{ marginTop: 14 }}>
                <summary className="small muted" style={{ cursor: 'pointer' }}>Changer de film</summary>
                <div style={{ marginTop: 10 }}><FilmChooser /></div>
              </details>
            )}
          </section>

          <section className="card">
            <div className="card-title">
              Membres
              <span className={'pill' + (s.allDone ? ' ok' : '')}>{s.hasTorrent ? `${s.done}/${s.total} prêts` : `${party.members.length} connecté(s)`}</span>
            </div>
            <Members party={party} />
          </section>

          <section className="card">
            <div className="card-title">
              Options de la room
              {!party.isHost && <span className="pill">Réglées par le host</span>}
            </div>
            <Toggle
              title="Les invités contrôlent la lecture"
              hint="Play, pause et avance rapide pour tout le monde"
              checked={party.options.guestControl}
              disabled={!party.isHost}
              onChange={(v) => run(() => api.party.setOptions({ ...party.options, guestControl: v }))}
            />
            <Toggle
              title="Lancement automatique"
              hint="Le film s'ouvre chez tout le monde quand le host le lance"
              checked={party.options.autoLaunch}
              disabled={!party.isHost}
              onChange={(v) => run(() => api.party.setOptions({ ...party.options, autoLaunch: v }))}
            />
          </section>
        </div>

        <div className="party-col">
          <section className="card">
            <div className="card-title">Projection</div>
            <button className="btn btn-primary btn-lg btn-block" disabled={!s.canWatch || party.watching || busy} onClick={() => run(() => api.party.watch())}>
              <IconPlay />{party.watching ? 'Lecteur ouvert' : 'Regarder le film'}
            </button>
            <p className="muted small" style={{ marginTop: 10 }}>
              {!s.hasTorrent ? 'Aucun film pour le moment.'
                : !s.allDone ? `En attente de : ${waiting.slice(0, 3).join(', ')}${waiting.length > 3 ? '…' : ''}`
                  : party.canControl ? 'Pause, lecture et avance sont synchronisées pour tout le monde.' : 'Le host contrôle la lecture.'}
            </p>
            <p className="small faint" style={{ marginTop: 8 }}>
              Audio et sous-titres sont propres à chacun : dans le lecteur, <span className="tag">J</span> change les sous-titres et <span className="tag">#</span> la piste audio.
            </p>
          </section>

          <section className="card chat">
            <div className="card-title">Discussion</div>
            <div className="chat-log" ref={log}>
              {party.chat.length === 0 && <span className="faint small">Aucun message.</span>}
              {party.chat.map((m, i) => (
                <div key={i} className={'msg' + (m.from === '•' ? ' sys' : '')}>
                  {m.from === '•' ? `• ${m.text}` : <><b>{m.from}</b>{m.text}</>}
                </div>
              ))}
            </div>
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (msg.trim()) { api.party.chat(msg); setMsg('') } }}>
              <input className="input" placeholder="Écrire un message…" value={msg} onChange={(e) => setMsg(e.target.value)} />
              <button className="btn">Envoyer</button>
            </form>
          </section>
        </div>
      </div>
    </div>
  )
}

export default function Party () {
  const { party } = useStore()
  if (!party) return null
  return party.active ? <Room party={party} /> : <Lobby />
}

