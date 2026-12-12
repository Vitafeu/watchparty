/**
 * @file Watch Together page: lobby (create / join), then the room.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtSpeed, fmtPercent, colorFor, epLabel, fmtTime } from '../lib/format.js'
import { Empty, Modal, Progress, Spinner, Tabs, Toggle } from '../components/ui.jsx'
import { IconPlus, IconCopy, IconPlay, IconLink, IconLibrary, IconLock, IconFilm, IconMic, IconMicOff, IconHeadphones, IconVolume, IconVolumeOff, IconCheck, IconBack, IconUsers, IconPause, IconX, IconUp, IconDown } from '../components/Icons.jsx'
import { voice, SPEAKING } from '../lib/voice.js'
import { openMenu } from '../components/ContextMenu.jsx'
import { copyText } from '../lib/menus.jsx'
import { inviteLink } from '../../../shared/invite.js'

const NET_KIND = { online: 'ok', room: 'warn', offline: '' }

/** Create a room or join one with a code. */
function Lobby () {
  const { api, settings, invite, setInvite, t } = useStore()
  const { navigate } = useRouter()
  const [code, setCode] = useState(invite?.code ?? '')
  const [run, busy] = useAction()
  // An invitation link joins on its own (see App.jsx); if that fails, its code stays here
  useEffect(() => {
    if (invite) setCode(invite.code)
  }, [invite])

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
          {invite?.joining && <div className="alert ok invite-alert row"><Spinner /> {t('party.inviteJoining')}</div>}
          {invite?.failed && <div className="alert error invite-alert">{t('party.inviteFailed')}</div>}
          <form className="row" onSubmit={(e) => { e.preventDefault(); code.trim() && run(async () => { await api.party.join({ code }); setInvite(null) }) }}>
            <input className="input mono" placeholder={t('party.lobby.codePlaceholder')} value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} autoComplete="off" />
            <button className="btn btn-primary" disabled={!code.trim() || busy || invite?.joining}>{t('party.lobby.join')}</button>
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

  const myVersion = party.members.find((m) => m.me)?.version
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
                {m.relay && <span className="tag" title={t('party.relayHint')}>{t('party.relayTag')}</span>}
                {!m.me && m.version !== undefined && m.version !== myVersion && (
                  <span className="tag warn-tag" title={t('party.versionTag', { mine: myVersion ?? '?' })}>v{m.version ?? '?'}</span>
                )}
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

/**
 * What the library holds that can be watched right away: movies, and series with their
 * available episodes, grouped by show.
 *
 * @param {object[]} library Library items.
 * @returns {Array<object>} Entries `{ kind: 'movie', key, meta, item }` or `{ kind: 'show', key, meta, items, count }`.
 */
function watchable (library) {
  const out = []
  const shows = new Map()
  for (const it of library) {
    if (it.meta.mediaType !== 'tv') {
      if (it.status === 'done' && it.available) out.push({ kind: 'movie', key: it.infoHash, meta: it.meta, item: it })
      continue
    }
    const eps = it.episodes.filter((e) => e.available && e.episode)
    if (!eps.length) continue
    const key = 'show:' + (it.meta.tmdbId ?? it.meta.title)
    let g = shows.get(key)
    if (!g) {
      g = { kind: 'show', key, meta: it.meta, items: [], count: 0 }
      shows.set(key, g)
      out.push(g)
    }
    g.items.push(it)
    g.count += eps.length
  }
  return out.sort((a, b) => a.meta.title.localeCompare(b.meta.title))
}

/**
 * Seasons and episodes of one series, to pick what the room watches.
 *
 * @param {object} props
 * @param {{ meta: object, items: object[] }} props.show Series and its downloads.
 * @param {(infoHash: string, want: object) => void} props.onPick Called with the download and the episode (or season).
 * @param {object} props.party Party state (to mark what is playing).
 */
function PickerShow ({ show, onPick, party }) {
  const { t } = useStore()
  // season -> { eps: [{ infoHash, e }], pack: download holding the most episodes of it }
  const seasons = new Map()
  for (const it of show.items) {
    const counts = new Map()
    for (const e of it.episodes) {
      if (!e.episode) continue
      counts.set(e.season, (counts.get(e.season) ?? 0) + 1)
      if (!e.available) continue
      const s = seasons.get(e.season) ?? { eps: [], pack: null, packCount: 1 }
      if (!s.eps.some((x) => x.e.episode === e.episode)) s.eps.push({ infoHash: it.infoHash, e })
      seasons.set(e.season, s)
    }
    for (const [n, c] of counts) {
      const s = seasons.get(n)
      if (s && c > s.packCount) { s.pack = it; s.packCount = c }
    }
  }
  const playing = (ih, season, episode) =>
    party.torrent?.infoHash === ih && party.want?.season === season && (party.want.episode ?? party.episode) === episode
  return (
    <div className="picker-show">
      {[...seasons.entries()].sort((a, b) => a[0] - b[0]).map(([n, s]) => (
        <div key={n} className="picker-season">
          <div className="picker-season-head">
            <b>{n ? t('show.seasonN', { n }) : t('show.specials')}</b>
            {s.pack && n > 0 && (
              <button className="btn btn-sm btn-primary" onClick={() => onPick(s.pack.infoHash, { season: n, episode: null })}>
                <IconUsers />{t('picker.wholeSeason')}
              </button>
            )}
          </div>
          <div className="picker-eps">
            {s.eps.sort((a, b) => a.e.episode - b.e.episode).map(({ infoHash, e }) => (
              <button
                key={e.episode}
                className={'season-ep done' + (playing(infoHash, e.season, e.episode) ? ' on' : '')}
                title={epLabel(e.season, e.episode)}
                onClick={() => onPick(infoHash, { season: e.season, episode: e.episode })}
              >
                <b>{e.episode}</b>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * Host only: picks the movie or episode of the room in the library, with a search and
 * posters (handy with a big library).
 *
 * @param {{ party: object, onClose: () => void }} props
 */
function MediaPicker ({ party, onClose, initialMode = 'play' }) {
  const { api, library, toast, t } = useStore()
  const [run, busy] = useAction()
  // 'play': the room watches it now; 'queue': it goes to the end of the queue
  const [mode, setMode] = useState(initialMode)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [openShow, setOpenShow] = useState(null)
  const all = watchable(library)
  const q = query.trim().toLowerCase()
  const list = all.filter((x) => (kind === 'all' || (kind === 'movies') === (x.kind === 'movie')) &&
    (!q || x.meta.title.toLowerCase().includes(q) || (x.meta.originalTitle ?? '').toLowerCase().includes(q) || String(x.meta.year ?? '').includes(q)))
  const show = openShow && all.find((x) => x.key === openShow)

  const pick = (infoHash, want = null) =>
    run(async () => {
      if (mode === 'queue') {
        await api.party.queueAdd({ infoHash, want })
        toast('ok', t('queue.added'))
        return
      }
      await api.party.share({ type: 'library', infoHash, want })
      onClose()
    })
  const modeTabs = party.meta && (
    <Tabs value={mode} onChange={setMode} items={[['play', t('picker.modePlay')], ['queue', t('picker.modeQueue')]]} />
  )

  return (
    <Modal onClose={onClose} wide>
      {show
        ? (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setOpenShow(null)}><IconBack />{t('common.back')}</button>
              {modeTabs}
            </div>
            <div className="film-card" style={{ gridTemplateColumns: '90px 1fr' }}>
              <div className="thumb">{show.meta.posterPath && <img src={img(show.meta.posterPath, 'w185')} alt="" />}</div>
              <div>
                <h3>{show.meta.title}</h3>
                <div className="muted small" style={{ marginTop: 4 }}>{t('picker.episodes', { count: show.count })}</div>
              </div>
            </div>
            <PickerShow show={show} party={party} onPick={(ih, want) => !busy && pick(ih, want)} />
          </>
          )
        : (
          <>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
              <h3>{t('picker.title')}</h3>
              {modeTabs}
            </div>
            <div className="row wrap">
              <input
                className="input grow"
                autoFocus
                placeholder={t('picker.search')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || list.length !== 1) return
                  if (list[0].kind === 'movie') pick(list[0].item.infoHash)
                  else setOpenShow(list[0].key)
                }}
              />
              <Tabs value={kind} onChange={setKind} items={[['all', t('picker.all')], ['movies', t('picker.movies')], ['shows', t('picker.shows')]]} />
            </div>
            {!all.length && <Empty icon={IconLibrary}>{t('picker.empty')}</Empty>}
            {all.length > 0 && !list.length && <p className="muted">{t('picker.none')}</p>}
            <div className="picker-grid">
              {list.map((x) => {
                const current = x.kind === 'movie' ? party.torrent?.infoHash === x.item.infoHash : x.items.some((it) => it.infoHash === party.torrent?.infoHash)
                return (
                  <button
                    key={x.key}
                    className={'picker-card' + (current ? ' current' : '')}
                    disabled={busy}
                    onClick={() => (x.kind === 'movie' ? pick(x.item.infoHash) : setOpenShow(x.key))}
                  >
                    <span className="picker-img">
                      {x.meta.posterPath ? <img src={img(x.meta.posterPath, 'w185')} alt="" loading="lazy" /> : <span>{x.meta.title}</span>}
                      {current && <span className="pill accent">{t('picker.current')}</span>}
                    </span>
                    <span className="picker-name">{x.meta.title}</span>
                    <span className="picker-sub">{x.kind === 'show' ? t('picker.episodes', { count: x.count }) : x.meta.year ?? ''}</span>
                  </button>
                )
              })}
            </div>
          </>
          )}
    </Modal>
  )
}

/**
 * Host only: choose the media (library, magnet link or .torrent file).
 *
 * @param {{ party: object }} props Party state.
 */
function FilmChooser ({ party, queueMode = false }) {
  const { api, t } = useStore()
  const [magnet, setMagnet] = useState('')
  const [picking, setPicking] = useState(false)
  const [run, busy] = useAction()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} onClick={() => setPicking(true)}><IconLibrary />{t('picker.button')}</button>
      <div className="small faint">{t('picker.other')}</div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api.party.share({ type: 'magnet', magnet })) }}>
        <input className="input" placeholder={t('party.chooser.magnet')} value={magnet} onChange={(e) => setMagnet(e.target.value)} spellCheck={false} />
        <button className="btn" disabled={!magnet.trim() || busy}><IconLink />{t('party.chooser.start')}</button>
      </form>
      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => api.party.pickTorrent())}>{t('party.chooser.torrentFile')}</button>
      {picking && <MediaPicker party={party} initialMode={queueMode ? 'queue' : 'play'} onClose={() => setPicking(false)} />}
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

const REACTIONS = ['😂', '😮', '😱', '👏', '❤️', '🔥']

/**
 * The room's queue: what plays after the current media. The host adds, moves, removes and
 * starts items; the next one downloads in the background for everyone.
 *
 * @param {{ party: object }} props Party state.
 */
function Queue ({ party }) {
  const { api, t } = useStore()
  const [run, busy] = useAction()
  const [adding, setAdding] = useState(false)
  const q = party.queue ?? []
  if (!q.length && !party.isHost) return null
  return (
    <section className="card">
      <div className="card-title">
        {t('queue.title')}
        {q.length > 0 && <span className="pill">{q.length}</span>}
      </div>
      {q.length === 0 && <p className="muted small">{t('queue.empty')}</p>}
      {q.length > 0 && (
        <ol className="queue">
          {q.map((x, i) => (
            <li key={x.id} className="queue-item">
              <div className="queue-thumb">{x.posterPath && <img src={img(x.posterPath, 'w92')} alt="" />}</div>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="queue-name">{x.label}</div>
                {i === 0 && <div className="small faint">{t('queue.nextUp')}</div>}
              </div>
              {party.isHost && (
                <div className="row queue-actions">
                  <button className="btn btn-sm btn-icon btn-ghost" title={t('queue.playNow')} disabled={busy} onClick={() => run(() => api.party.queuePlay(x.id))}><IconPlay /></button>
                  <button className="btn btn-sm btn-icon btn-ghost" title={t('queue.up')} disabled={busy || i === 0} onClick={() => run(() => api.party.queueMove(x.id, -1))}><IconUp /></button>
                  <button className="btn btn-sm btn-icon btn-ghost" title={t('queue.down')} disabled={busy || i === q.length - 1} onClick={() => run(() => api.party.queueMove(x.id, 1))}><IconDown /></button>
                  <button className="btn btn-sm btn-icon btn-ghost" title={t('queue.remove')} disabled={busy} onClick={() => run(() => api.party.queueRemove(x.id))}><IconX /></button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {party.isHost && (
        <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => setAdding(true)}><IconPlus />{t('queue.add')}</button>
      )}
      {adding && <MediaPicker party={party} initialMode="queue" onClose={() => setAdding(false)} />}
    </section>
  )
}

/**
 * Countdown to the next episode or the next item of the queue, with a button to stop it.
 *
 * @param {{ next: { label: string, until: number } }} props Countdown from the main process.
 */
function NextUp ({ next }) {
  const { api, t } = useStore()
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 250)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.ceil((next.until - Date.now()) / 1000))
  return (
    <div className="next-up" role="status">
      <div className="next-ring" style={{ '--p': left / 10 }}><b>{left}</b></div>
      <div className="grow">
        <div className="small muted">{t('party.nextUp')}</div>
        <b>{next.label}</b>
      </div>
      <button className="btn btn-sm" onClick={() => api.party.cancelNext()}>{t('common.cancel')}</button>
    </div>
  )
}

/**
 * Reactions floating up over the screening card, as they arrive.
 */
function FloatingReactions () {
  const { api } = useStore()
  const [items, setItems] = useState([])
  useEffect(() => api.on('reaction', ({ from, emoji }) => {
    const id = Math.random()
    setItems((x) => [...x.slice(-12), { id, from, emoji, left: 10 + Math.random() * 80 }])
    setTimeout(() => setItems((x) => x.filter((r) => r.id !== id)), 2600)
  }), [api])
  return (
    <div className="floaters" aria-hidden="true">
      {items.map((r) => (
        <span key={r.id} className="floater" style={{ left: r.left + '%' }}>
          {r.emoji}<small>{r.from}</small>
        </span>
      ))}
    </div>
  )
}

/**
 * The room: code, movie, members, options, viewing and chat.
 *
 * @param {{ party: object }} props Party state.
 */
function Room ({ party }) {
  const { api, toast, t } = useStore()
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
          <button className="btn btn-ghost btn-sm" title={t('party.inviteHint')} onClick={() => copyText(inviteLink(party.code)).then(() => toast('ok', t('party.inviteCopied')))}>
            <IconLink />{t('party.invite')}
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
              : party.isHost ? <FilmChooser party={party} /> : <Empty icon={IconFilm}>{t('party.noFilmYet')}</Empty>}
            {party.meta && party.season && <SeasonEpisodes party={party} />}
            {party.meta && party.isHost && (
              <details style={{ marginTop: 14 }}>
                <summary className="small muted" style={{ cursor: 'pointer' }}>{t('party.changeFilm')}</summary>
                <div style={{ marginTop: 10 }}><FilmChooser party={party} /></div>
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

          {party.meta && <Queue party={party} />}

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
            <Toggle
              title={t('party.opt.autoClose')}
              hint={t('party.opt.autoCloseHint')}
              checked={party.options.autoClose}
              disabled={!party.isHost}
              onChange={(v) => run(() => api.party.setOptions({ ...party.options, autoClose: v }))}
            />
          </section>
        </div>

        <div className="party-col">
          <VoicePanel />

          <section className="card">
            <div className="card-title">{t('party.screening')}</div>
            <FloatingReactions />
            {party.next && <NextUp next={party.next} />}
            {party.isHost && party.resumeAt > 0 && !party.watching
              ? (
                <div className="row">
                  <button className="btn btn-primary btn-lg grow" disabled={!s.canWatch || busy} onClick={() => run(() => api.party.watch({ resume: true }))}>
                    <IconPlay />{t('watch.resumeAt', { time: fmtTime(party.resumeAt) })}
                  </button>
                  <button className="btn btn-ghost btn-lg" disabled={!s.canWatch || busy} onClick={() => run(() => api.party.watch({ resume: false }))}>{t('watch.fromStart')}</button>
                </div>
                )
              : (
                <button className="btn btn-primary btn-lg btn-block" disabled={!s.canWatch || party.watching || busy} onClick={() => run(() => api.party.watch())}>
                  <IconPlay />{party.watching ? t('party.playerOpen') : party.want ? t('party.watchEpisode') : t('party.watchFilm')}
                </button>
                )}
            {s.hasTorrent && (
              <div className="row wrap react-bar">
                <button className="btn btn-sm" onClick={() => api.party.hold()} title={t('party.holdHint')}><IconPause />{t('party.hold')}</button>
                <span className="grow" />
                {REACTIONS.map((e, i) => (
                  <button key={e} className="react-btn" onClick={() => api.party.react(i)} title={`Ctrl+${i + 1}`}>{e}</button>
                ))}
              </div>
            )}
            <p className="muted small" style={{ marginTop: 10 }}>
              {!s.hasTorrent ? t('party.noFilm')
                : !s.allDone ? t('party.waitingFor', { names: waiting.slice(0, 3).join(', ') + (waiting.length > 3 ? '…' : '') })
                  : party.canControl ? t('party.synced') : t('party.hostControls')}
            </p>
            <p className="small faint" style={{ marginTop: 8 }}>
              {t('party.tracksHint.before')} <span className="tag">J</span> {t('party.tracksHint.subs')} <span className="tag">#</span> {t('party.tracksHint.audio')}
            </p>
            <p className="small faint" style={{ marginTop: 4 }}>
              <span className="tag">H</span> {t('party.keys.hold')} · <span className="tag">Ctrl+1…6</span> {t('party.keys.react')} · <span className="tag">N</span> {t('party.keys.next')}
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

/** Watch Together page. */
export default function Party () {
  const { party } = useStore()
  if (!party) return null
  return party.active ? <Room party={party} /> : <Lobby />
}
