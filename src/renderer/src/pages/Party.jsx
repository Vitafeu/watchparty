/**
 * @file Watch party page: lobby (create / join), then the room.
 */

import { useEffect, useRef, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtSpeed, fmtPercent, colorFor, epLabel } from '../lib/format.js'
import { Empty, Progress, Spinner, Toggle } from '../components/ui.jsx'
import { IconPlus, IconCopy, IconPlay, IconLink, IconLibrary, IconLock, IconFilm } from '../components/Icons.jsx'

const NET_KIND = { online: 'ok', room: 'warn', offline: '' }

/** Create a room or join one with a code. */
function Lobby () {
  const { api, settings, t } = useStore()
  const { navigate } = useRouter()
  const [code, setCode] = useState('')
  const [run, busy] = useAction()

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('nav.party')}</h1>
          <p className="page-sub">{t('party.lobby.sub')}</p>
        </div>
      </div>
      <div className="lobby-cards">
        <div className="card">
          <h3>{t('party.lobby.startTitle')}</h3>
          <p className="muted">{t('party.lobby.startText')}</p>
          <div className="row wrap">
            <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.party.create({}))}><IconPlus />{t('party.lobby.emptyRoom')}</button>
            <button className="btn" onClick={() => navigate('library')}><IconLibrary />{t('party.lobby.fromLibrary')}</button>
          </div>
        </div>
        <div className="card">
          <h3>{t('party.lobby.joinTitle')}</h3>
          <p className="muted">
            {settings.party.nickname ? t('party.lobby.joinTextAs', { name: settings.party.nickname }) : t('party.lobby.joinText')}
          </p>
          <form className="row" onSubmit={(e) => { e.preventDefault(); code.trim() && run(() => api.party.join({ code })) }}>
            <input className="input mono" placeholder={t('party.lobby.codePlaceholder')} value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} autoComplete="off" />
            <button className="btn btn-primary" disabled={!code.trim() || busy}>{t('party.lobby.join')}</button>
          </form>
        </div>
      </div>
    </div>
  )
}

/**
 * Room members with their download progress.
 *
 * @param {{ party: object }} props Party state.
 */
function Members ({ party }) {
  const { t } = useStore()
  return (
    <ul className="members">
      {party.members.map((m) => {
        const pct = m.phase === 'done' ? 1 : m.phase === 'downloading' ? m.progress : 0
        const state = m.watching ? t('party.member.watching')
          : m.phase === 'downloading' ? fmtPercent(pct)
            : t('party.member.' + m.phase)
        return (
          <li key={m.id} className="member">
            <div className="avatar" style={{ background: colorFor(m.name) }}>{(m.name[0] || '?').toUpperCase()}</div>
            <div style={{ minWidth: 0 }}>
              <div className="m-top">
                <span className="m-name">{m.name}</span>
                {m.host && <span className="tag" style={{ color: 'var(--warn)' }}>{t('party.host')}</span>}
                {m.me && <span className="tag">{t('party.you')}</span>}
              </div>
              <Progress value={pct} ok={m.phase === 'done'} />
            </div>
            <div className={'m-state' + (m.phase === 'done' ? ' ok' : '')}>{state}</div>
          </li>
        )
      })}
    </ul>
  )
}

/** Host only: choose the movie (library, magnet link or .torrent file). */
function FilmChooser () {
  const { api, library, t } = useStore()
  const [magnet, setMagnet] = useState('')
  const [run, busy] = useAction()
  // Movies, and each available episode of the series (a season pack gives several choices)
  const ready = library.filter((it) => it.status === 'done' && it.available).flatMap((it) => {
    if (it.meta.mediaType !== 'tv') return [{ value: it.infoHash, label: it.meta.title + (it.meta.year ? ` (${it.meta.year})` : '') }]
    return it.episodes.filter((e) => e.available && e.episode).map((e) => ({
      value: `${it.infoHash}:${e.season}:${e.episode}`,
      label: `${it.meta.title} ${epLabel(e.season, e.episode)}`
    }))
  })
  const share = (value) => {
    const [infoHash, season, episode] = value.split(':')
    return api.party.share({ type: 'library', infoHash, want: season ? { season: Number(season), episode: Number(episode) } : null })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {ready.length > 0 && (
        <select className="input" defaultValue="" onChange={(e) => e.target.value && run(() => share(e.target.value))}>
          <option value="" disabled>{t('party.chooser.fromLibrary')}</option>
          {ready.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api.party.share({ type: 'magnet', magnet })) }}>
        <input className="input" placeholder={ready.length ? t('party.chooser.orMagnet') : t('party.chooser.magnet')} value={magnet} onChange={(e) => setMagnet(e.target.value)} spellCheck={false} />
        <button className="btn" disabled={!magnet.trim() || busy}><IconLink />{t('party.chooser.start')}</button>
      </form>
      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => api.party.pickTorrent())}>{t('party.chooser.torrentFile')}</button>
    </div>
  )
}

/**
 * The room: code, movie, members, options, viewing and chat.
 *
 * @param {{ party: object }} props Party state.
 */
function Room ({ party }) {
  const { api, t } = useStore()
  const [run, busy] = useAction()
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const log = useRef(null)
  const s = party.summary
  const tor = party.torrent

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
  if (!s.hasTorrent) hint = party.isHost ? t('party.hint.chooseFilm') : t('party.hint.waitHost')
  else if (!s.allDone) hint = s.total > 1 ? t('party.hint.progress', { done: s.done, total: s.total }) : t('party.hint.alone')
  else hint = t('party.hint.ready')

  const waiting = party.members.filter((m) => m.phase !== 'done').map((m) => (m.me ? t('party.youLower') : m.name))

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('nav.party')}</h1>
          <p className="page-sub">{hint}</p>
        </div>
        <div className="row">
          <button className={'code-chip' + (copied ? ' punched' : '')} onClick={copy} title={t('party.copyCode')}>
            <span className="label">{copied ? t('party.copied') : t('party.code')}</span>
            <b>{party.code}</b>
            <IconCopy width={14} height={14} />
          </button>
          <span className={'pill' + (party.status === 'ready' ? ' ok' : '')}>
            {party.status === 'ready' ? <span className="dot" /> : <Spinner />}
            {t('party.conn.' + party.status)}
          </span>
          <button className="btn btn-ghost" onClick={() => run(() => api.party.leave())}>{t('party.leave')}</button>
        </div>
      </div>

      {party.error && <div className="alert" style={{ marginBottom: 16 }}>{party.error}</div>}

      <div className="party-grid">
        <div className="party-col">
          <section className="card">
            <div className="card-title">
              {t('party.film')}
              {s.net in NET_KIND && (
                <span className={'pill ' + NET_KIND[s.net]}>{s.net === 'offline' && <IconLock width={12} height={12} />}{t('party.net.' + s.net)}</span>
              )}
            </div>
            {party.meta
              ? (
                <div className="film-card">
                  <div className="thumb">{party.meta.posterPath ? <img src={img(party.meta.posterPath, 'w185')} alt="" /> : null}</div>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ fontSize: 18 }}>
                      {party.meta.title}{' '}
                      {party.want?.episode
                        ? <span className="muted" style={{ fontWeight: 500 }}>{epLabel(party.want.season, party.want.episode)}</span>
                        : party.meta.year && <span className="muted" style={{ fontWeight: 500 }}>({party.meta.year})</span>}
                    </h3>
                    <div style={{ margin: '12px 0 8px' }}>
                      <Progress large value={tor?.progress ?? 0} ok={tor?.phase === 'done'} indeterminate={!tor || tor.phase === 'metadata'} />
                    </div>
                    <div className="dl-stats">
                      {(!tor || tor.phase === 'metadata') && <span>{t('party.fetchingInfo')}</span>}
                      {tor?.phase === 'downloading' && (
                        <>
                          <span><b>{fmtPercent(tor.progress, 1)}</b></span>
                          <span>{fmtBytes(tor.downloaded)} / {fmtBytes(tor.length)}</span>
                          <span>{fmtSpeed(tor.speed)}</span>
                          <span>{t('downloads.peers', { count: tor.peers })}</span>
                        </>
                      )}
                      {tor?.phase === 'done' && <span className="seed">{t('party.downloaded', { size: fmtBytes(tor.length) })}</span>}
                    </div>
                  </div>
                </div>
                )
              : party.isHost ? <FilmChooser /> : <Empty icon={IconFilm}>{t('party.noFilmYet')}</Empty>}
            {party.meta && party.isHost && !s.allDone && (
              <details style={{ marginTop: 14 }}>
                <summary className="small muted" style={{ cursor: 'pointer' }}>{t('party.changeFilm')}</summary>
                <div style={{ marginTop: 10 }}><FilmChooser /></div>
              </details>
            )}
          </section>

          <section className="card">
            <div className="card-title">
              {t('party.members')}
              <span className={'pill' + (s.allDone ? ' ok' : '')}>
                {s.hasTorrent ? t('party.readyCount', { done: s.done, total: s.total }) : t('party.connected', { count: party.members.length })}
              </span>
            </div>
            <Members party={party} />
          </section>

          <section className="card">
            <div className="card-title">
              {t('party.options')}
              {!party.isHost && <span className="pill">{t('party.optionsByHost')}</span>}
            </div>
            <Toggle
              title={t('party.opt.guestControl')}
              hint={t('party.opt.guestControlHint')}
              checked={party.options.guestControl}
              disabled={!party.isHost}
              onChange={(v) => run(() => api.party.setOptions({ ...party.options, guestControl: v }))}
            />
            <Toggle
              title={t('party.opt.autoLaunch')}
              hint={t('party.opt.autoLaunchHint')}
              checked={party.options.autoLaunch}
              disabled={!party.isHost}
              onChange={(v) => run(() => api.party.setOptions({ ...party.options, autoLaunch: v }))}
            />
          </section>
        </div>

        <div className="party-col">
          <section className="card">
            <div className="card-title">{t('party.screening')}</div>
            <button className="btn btn-primary btn-lg btn-block" disabled={!s.canWatch || party.watching || busy} onClick={() => run(() => api.party.watch())}>
              <IconPlay />{party.watching ? t('party.playerOpen') : t('party.watchFilm')}
            </button>
            <p className="muted small" style={{ marginTop: 10 }}>
              {!s.hasTorrent ? t('party.noFilm')
                : !s.allDone ? t('party.waitingFor', { names: waiting.slice(0, 3).join(', ') + (waiting.length > 3 ? '…' : '') })
                  : party.canControl ? t('party.synced') : t('party.hostControls')}
            </p>
            <p className="small faint" style={{ marginTop: 8 }}>
              {t('party.tracksHint.before')} <span className="tag">J</span> {t('party.tracksHint.subs')} <span className="tag">#</span> {t('party.tracksHint.audio')}
            </p>
          </section>

          <section className="card chat">
            <div className="card-title">{t('party.chat')}</div>
            <div className="chat-log" ref={log}>
              {party.chat.length === 0 && <span className="faint small">{t('party.noMessages')}</span>}
              {party.chat.map((m, i) => (
                <div key={i} className={'msg' + (m.from === '•' ? ' sys' : '')}>
                  {m.from === '•' ? `• ${m.text}` : <><b>{m.from}</b>{m.text}</>}
                </div>
              ))}
            </div>
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (msg.trim()) { api.party.chat(msg); setMsg('') } }}>
              <input className="input" placeholder={t('party.messagePlaceholder')} value={msg} onChange={(e) => setMsg(e.target.value)} />
              <button className="btn">{t('common.send')}</button>
            </form>
          </section>
        </div>
      </div>
    </div>
  )
}

/** Watch party page. */
export default function Party () {
  const { party } = useStore()
  if (!party) return null
  return party.active ? <Room party={party} /> : <Lobby />
}
