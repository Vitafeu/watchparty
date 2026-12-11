/**
 * @file Watch party page: lobby (create / join), then the room.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtSpeed, fmtPercent, colorFor, epLabel } from '../lib/format.js'
import { Empty, Progress, Spinner, Toggle } from '../components/ui.jsx'
import { IconPlus, IconCopy, IconPlay, IconLink, IconLibrary, IconLock, IconFilm, IconMic, IconMicOff, IconHeadphones, IconVolume, IconVolumeOff, IconCheck } from '../components/Icons.jsx'
import { voice, SPEAKING } from '../lib/voice.js'
import { openMenu } from '../components/ContextMenu.jsx'
import { copyText } from '../lib/menus.jsx'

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

/** @returns {object} State of the voice engine, kept up to date. */
const useVoice = () => useSyncExternalStore((fn) => voice.subscribe(fn), () => voice.getState())

// ---------- Volume of each member (remembered by nickname, on this computer only) ----------

/**
 * @param {string} name Nickname.
 * @param {string} [kind='vol'] `vol` (current volume) or `prev` (volume before a local mute).
 * @returns {number|null} Saved volume, or null.
 */
function savedVolume (name, kind = 'vol') {
  try {
    const v = parseFloat(localStorage.getItem(`wp.${kind}.${name}`))
    return Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : null
  } catch {
    return null
  }
}

/**
 * Changes the volume of one member, and remembers it.
 *
 * @param {{ id: string, name: string }} m Member.
 * @param {number} v Volume, from 0 to 2.
 */
function setMemberVolume (m, v) {
  voice.setPeerVolume(m.id, v)
  try {
    if (v === 1) localStorage.removeItem(`wp.vol.${m.name}`)
    else localStorage.setItem(`wp.vol.${m.name}`, String(v))
  } catch {}
}

/**
 * Mutes a member on this computer only, or gives back its previous volume.
 *
 * @param {{ id: string, name: string }} m Member.
 */
function toggleMemberMute (m) {
  const v = voice.peerVolume(m.id)
  if (v > 0) {
    try { localStorage.setItem(`wp.prev.${m.name}`, String(v)) } catch {}
    setMemberVolume(m, 0)
  } else {
    setMemberVolume(m, savedVolume(m.name, 'prev') || 1)
  }
}

/**
 * Volume slider of one member, inside its context menu.
 *
 * @param {{ m: object }} props Member.
 */
function MemberVolume ({ m }) {
  const { t } = useStore()
  const vs = useVoice()
  const v = vs.volumes?.[m.id] ?? 1
  return (
    <label className="ctx-volume">
      <span className="ctx-volume-head">
        {v === 0 ? <IconVolumeOff width={15} height={15} /> : <IconVolume width={15} height={15} />}
        <span>{t('voice.memberVolume')}</span>
        <b>{Math.round(v * 100)} %</b>
      </span>
      <input
        type="range"
        min="0"
        max="2"
        step="0.05"
        value={v}
        onChange={(e) => setMemberVolume(m, Number(e.target.value))}
        onDoubleClick={() => setMemberVolume(m, 1)}
        aria-label={t('voice.memberVolumeOf', { name: m.name })}
      />
    </label>
  )
}

/**
 * @param {object} m Member.
 * @param {object} vs Voice engine state.
 * @returns {boolean} True if the member is talking right now.
 */
function speaking (m, vs) {
  if (!m.voice?.on || m.voice.muted || !vs.running) return false
  return m.me ? vs.me.open : (vs.peers[m.id]?.level ?? 0) > SPEAKING
}

/**
 * Voice chat of the room: join, mute, choose the microphone, volume.
 * The audio goes directly from member to member, in 10 ms packets.
 */
function VoicePanel () {
  const { api, toast, t } = useStore()
  const vs = useVoice()
  const [busy, setBusy] = useState(false)
  const [mics, setMics] = useState([])
  const [mic, setMic] = useState(() => { try { return localStorage.getItem('wp.mic') || '' } catch { return '' } })
  const [volume, setVolume] = useState(1)

  useEffect(() => {
    if (!vs.running) return
    navigator.mediaDevices.enumerateDevices().then((d) => setMics(d.filter((x) => x.kind === 'audioinput'))).catch(() => {})
  }, [vs.running])

  const explain = (e) =>
    toast('error', e?.name === 'NotAllowedError' ? t('voice.denied')
      : e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError' ? t('voice.noMic')
        : e?.message === 'unsupported' ? t('voice.unsupported') : e?.message ?? String(e))

  const join = async (deviceId = mic) => {
    setBusy(true)
    try {
      await voice.start(deviceId || undefined)
      voice.setVolume(volume)
      voice.setMuted(false)
      await api.voice.set({ on: true, muted: false })
    } catch (e) {
      await voice.stop()
      explain(e)
    } finally {
      setBusy(false)
    }
  }
  const leave = async () => {
    await api.voice.set({ on: false, muted: false }).catch(() => {})
    await voice.stop()
  }
  const mute = async () => {
    const m = !vs.muted
    voice.setMuted(m)
    await api.voice.set({ on: true, muted: m }).catch(() => {})
  }
  const changeMic = async (id) => {
    setMic(id)
    try { localStorage.setItem('wp.mic', id) } catch {}
    if (vs.running) await join(id)
  }

  if (!vs.running) {
    return (
      <section className="card voice">
        <div className="card-title">{t('voice.title')}</div>
        <p className="muted small">{t('voice.intro')}</p>
        <button className="btn btn-primary" disabled={busy} onClick={() => join()}><IconMic />{t('voice.join')}</button>
      </section>
    )
  }

  return (
    <section className="card voice on">
      <div className="card-title">
        {t('voice.title')}
        <span className="on-air" aria-hidden="true">{t('voice.onAir')}</span>
      </div>
      <div className="row">
        <button className={'btn ' + (vs.muted ? 'btn-danger' : 'btn-ghost')} onClick={mute} aria-pressed={vs.muted}>
          {vs.muted ? <IconMicOff /> : <IconMic />}{vs.muted ? t('voice.unmute') : t('voice.mute')}
        </button>
        <div className="mic-meter grow" aria-hidden="true"><i style={{ width: `${Math.min(100, (vs.me.level ?? 0) * 900)}%` }} className={vs.me.open ? 'open' : ''} /></div>
        <button className="btn btn-ghost" onClick={leave}>{t('voice.leave')}</button>
      </div>
      <div className="row">
        <select className="input grow" value={mic} onChange={(e) => changeMic(e.target.value)} aria-label={t('voice.mic')}>
          <option value="">{t('voice.defaultMic')}</option>
          {mics.filter((d) => d.deviceId && d.deviceId !== 'default').map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId.slice(0, 8)}</option>)}
        </select>
        <label className="row volume" title={t('voice.volume')}>
          <IconHeadphones />
          <input type="range" min="0" max="2" step="0.05" value={volume} onChange={(e) => { const v = Number(e.target.value); setVolume(v); voice.setVolume(v) }} aria-label={t('voice.volume')} />
        </label>
      </div>
      <p className="faint small">{t('voice.hint')}</p>
    </section>
  )
}

/**
 * Room members with their download progress.
 *
 * @param {{ party: object }} props Party state.
 */
function Members ({ party }) {
  const { t } = useStore()
  const vs = useVoice()

  // Volumes chosen in an earlier session follow the nickname
  const ids = party.members.map((m) => m.id + m.name).join()
  useEffect(() => {
    for (const m of party.members) {
      if (m.me) continue
      const v = savedVolume(m.name)
      if (v !== null) voice.setPeerVolume(m.id, v)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])

  // Right click on a member: its volume, a local mute, copy its nickname
  const menu = (m) => (e) => {
    e.preventDefault()
    const v = voice.peerVolume(m.id)
    openMenu(e, [
      { title: m.name },
      !m.me && { render: () => <MemberVolume m={m} /> },
      !m.me && { label: t(v === 0 ? 'voice.unmuteFor' : 'voice.muteFor'), icon: v === 0 ? IconVolume : IconVolumeOff, onSelect: () => toggleMemberMute(m) },
      !m.me && v !== 1 && { label: t('voice.resetVolume'), onSelect: () => setMemberVolume(m, 1) },
      '-',
      { label: t('menu.copyNickname'), icon: IconCopy, onSelect: () => copyText(m.name) }
    ])
  }

  return (
    <ul className="members">
      {party.members.map((m) => {
        const pct = m.phase === 'done' ? 1 : m.phase === 'downloading' ? m.progress : 0
        const state = m.watching ? t('party.member.watching')
          : m.phase === 'downloading' ? fmtPercent(pct)
            : t('party.member.' + m.phase)
        return (
          <li key={m.id} className="member" onContextMenu={menu(m)}>
            <div
              className={'avatar' + (speaking(m, vs) ? ' speaking' : '')}
              style={{ background: colorFor(m.name) }}
            >
              {(m.name[0] || '?').toUpperCase()}
              {m.voice?.on && <span className={'mic' + (m.voice.muted ? ' off' : '')} title={m.voice.muted ? t('voice.muted') : t('voice.inVoice')}>{m.voice.muted ? <IconMicOff /> : <IconMic />}</span>}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="m-top">
                <span className="m-name">{m.name}</span>
                {m.host && <span className="tag" style={{ color: 'var(--warn)' }}>{t('party.host')}</span>}
                {m.me && <span className="tag">{t('party.you')}</span>}
                {!m.me && vs.volumes?.[m.id] === 0 && <span className="tag" title={t('voice.mutedForYou')}><IconVolumeOff width={12} height={12} /></span>}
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
  // Movies, then for the series each whole season (two episodes or more) and each episode
  const ready = library.filter((it) => (it.status === 'done' && it.available) || it.episodes?.some((e) => e.available)).flatMap((it) => {
    if (it.meta.mediaType !== 'tv') return [{ value: it.infoHash, label: it.meta.title + (it.meta.year ? ` (${it.meta.year})` : '') }]
    const eps = it.episodes.filter((e) => e.available && e.episode)
    const seasons = [...new Set(it.episodes.filter((e) => e.episode).map((e) => e.season))]
      .filter((n) => it.episodes.filter((e) => e.season === n && e.episode).length > 1)
    return [
      ...seasons.map((n) => ({ value: `${it.infoHash}:${n}:0`, label: `${it.meta.title} · ${t('party.chooser.wholeSeason', { n })}` })),
      ...eps.map((e) => ({ value: `${it.infoHash}:${e.season}:${e.episode}`, label: `${it.meta.title} ${epLabel(e.season, e.episode)}` }))
    ]
  })
  const share = (value) => {
    const [infoHash, season, episode] = value.split(':')
    return api.party.share({ type: 'library', infoHash, want: season ? { season: Number(season), episode: Number(episode) || null } : null })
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
 * Season party: the episodes of the season. The host picks the one everyone watches;
 * the others keep downloading behind it.
 *
 * @param {{ party: object }} props Party state.
 */
function SeasonEpisodes ({ party }) {
  const { api, t } = useStore()
  const [run, busy] = useAction()
  const list = party.season ?? []
  if (!list.length) return null
  const done = list.filter((e) => e.done).length
  return (
    <div className="season-eps">
      <div className="season-eps-head small muted">
        <span>{t('party.seasonEpisodes', { n: party.want.season })}</span>
        <span>{t('party.seasonDone', { done, total: list.length })}</span>
      </div>
      <div className="season-eps-list" role="radiogroup" aria-label={t('party.seasonEpisodes', { n: party.want.season })}>
        {list.map((e, i) => {
          const on = (party.episode ?? list[0]?.episode) === e.episode
          return (
            <button
              key={e.episode ?? i}
              type="button"
              role="radio"
              aria-checked={on}
              className={'season-ep' + (on ? ' on' : '') + (e.done ? ' done' : '')}
              disabled={!party.isHost || busy || on || !e.episode}
              title={party.isHost ? t('party.playEpisode', { ep: epLabel(party.want.season, e.episode) }) : t('party.hostPicksEpisode')}
              onClick={() => run(() => api.party.episode(e.episode))}
              style={{ '--p': e.done ? 1 : e.progress }}
            >
              <b>{e.episode ?? '?'}</b>
              {e.done && <IconCheck width={11} height={11} />}
            </button>
          )
        })}
      </div>
      {!party.isHost && <p className="faint small">{t('party.hostPicksEpisode')}</p>}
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
                      {party.want
                        ? <span className="muted" style={{ fontWeight: 500 }}>{epLabel(party.want.season, party.want.episode ?? party.episode ?? party.season?.[0]?.episode ?? 1)}</span>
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
            {party.meta && party.season && <SeasonEpisodes party={party} />}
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
          <VoicePanel />

          <section className="card">
            <div className="card-title">{t('party.screening')}</div>
            <button className="btn btn-primary btn-lg btn-block" disabled={!s.canWatch || party.watching || busy} onClick={() => run(() => api.party.watch())}>
              <IconPlay />{party.watching ? t('party.playerOpen') : party.want ? t('party.watchEpisode') : t('party.watchFilm')}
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
                <div
                  key={i}
                  className={'msg' + (m.from === '•' ? ' sys' : '')}
                  onContextMenu={(e) => {
                    if (String(window.getSelection() ?? '').trim()) return // the edit menu copies the selection
                    e.preventDefault()
                    openMenu(e, [
                      { label: t('menu.copyMessage'), icon: IconCopy, onSelect: () => copyText(m.text) },
                      m.from !== '•' && { label: t('menu.copyNickname'), onSelect: () => copyText(m.from) }
                    ])
                  }}
                >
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
