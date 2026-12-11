/**
 * @file Series page: TMDB details, seasons and episodes. Each episode can be watched if
 * it is in the library, or its versions found on the sources; a whole season can be
 * downloaded at once (season packs).
 */

import { useEffect, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtRuntime, fmtPercent, RES_LABEL, epLabel, fmtTime } from '../lib/format.js'
import ReleaseList from '../components/ReleaseList.jsx'
import { PosterRow } from '../components/Poster.jsx'
import { FavoriteButton } from '../lib/menus.jsx'
import { Empty, Loading, Progress, Tabs } from '../components/ui.jsx'
import { IconBack, IconPlay, IconUsers, IconSearch, IconDownload, IconX, IconCopy, IconFolder, IconCheck } from '../components/Icons.jsx'
import { historyMap, watchState } from '../lib/watch.js'
import { openMenu } from '../components/ContextMenu.jsx'
import { copyText } from '../lib/menus.jsx'

/**
 * Versions of one episode, or season packs, found on the sources.
 *
 * @param {object} props
 * @param {object} props.show Series.
 * @param {{ season: number, episode: number|null }} props.want Episode, or season pack when `episode` is null.
 */
function Versions ({ show, want }) {
  const { api, toast, t } = useStore()
  const { navigate } = useRouter()
  const [run] = useAction()
  const [data, setData] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const code = epLabel(want.season, want.episode)

  useEffect(() => {
    let alive = true
    api.releases.forEpisode(show, want)
      .then((d) => alive && setData(d))
      .catch((e) => { toast('error', e.message); alive && setData({ results: [], hidden: [], errors: [] }) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show.id, want.season, want.episode])

  const download = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        const res = await api.downloads.start(r.id, show, want)
        toast('ok', res.already ? t('downloads.already') : t('show.downloadStarted', { title: show.title, code }))
      } finally {
        setBusyId(null)
      }
    })

  // Watch Together on this episode, or on the whole season (episode after episode)
  const party = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        await api.party.create({ from: { type: 'result', resultId: r.id, movie: show, want } })
        navigate('party')
      } finally {
        setBusyId(null)
      }
    })

  if (!data) return <Loading text={t('search.searchingSources')} />
  return (
    <>
      {data.noSources && <div className="alert warn">{t('movie.noSources')}</div>}
      {data.errors?.map((e) => <div key={e.source} className="alert warn" style={{ marginBottom: 10 }}>{e.source}: {e.message}</div>)}
      {data.results.length + data.hidden.length > 0
        ? <ReleaseList data={data} busyId={busyId} onDownload={download} onParty={party} partyLabel={want.episode ? undefined : t('show.seasonParty')} />
        : !data.noSources && (
          <Empty icon={IconSearch} title={t('show.noVersions', { code })}>
            {t('show.noVersionsHint', { query: `${show.originalTitle || show.title} ${code}` })}
          </Empty>
          )}
    </>
  )
}

/**
 * Series page.
 *
 * @param {{ id: number, season?: number, episode?: number }} props TMDB id of the series, and
 *   optionally the season and episode to show first (a new episode, say).
 */
export default function Show ({ id, season: firstSeason, episode: firstEpisode }) {
  const { api, info, library, downloads, history, lang, t } = useStore()
  const hmap = historyMap(history)
  const { navigate, back, canGoBack } = useRouter()
  const [run] = useAction()
  const [show, setShow] = useState(null)
  const [error, setError] = useState(null)
  const [season, setSeason] = useState(null)
  const [episodes, setEpisodes] = useState(null)
  // Open versions panel: 'pack' for the whole season, or an episode number
  const [open, setOpen] = useState(null)

  useEffect(() => {
    api.catalog.show(id)
      .then((s) => {
        setShow(s)
        const asked = s.seasons.find((x) => x.number === firstSeason)
        setSeason(asked?.number ?? s.seasons.find((x) => x.number > 0)?.number ?? s.seasons[0]?.number ?? null)
      })
      .catch((e) => setError(e.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    if (season === null) return
    let alive = true
    setEpisodes(null)
    setOpen(null)
    api.catalog.season(id, season)
      .then((e) => {
        if (!alive) return
        setEpisodes(e)
        // Episode asked for (a new episode): its versions open, and it comes into view
        if (season === firstSeason && firstEpisode && e.some((x) => x.number === firstEpisode)) {
          setOpen(firstEpisode)
          setTimeout(() => document.getElementById('ep-' + firstEpisode)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 200)
        }
      })
      .catch(() => alive && setEpisodes([]))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, season])

  if (error) return <div className="page"><div className="alert">{error}</div></div>
  if (!show) return <Loading />

  // What the library already holds for this series: "season-episode" -> download
  const owned = new Map()
  const packs = new Map() // season -> season pack still without its file list
  for (const it of library) {
    if (it.meta?.mediaType !== 'tv' || it.meta.tmdbId !== id || it.status === 'error') continue
    for (const e of it.episodes) owned.set(`${e.season}-${e.episode}`, { item: it, available: e.available })
    if (!it.episodes.length && it.want) {
      if (it.want.episode) owned.set(`${it.want.season}-${it.want.episode}`, { item: it, available: false })
      else packs.set(it.want.season, it)
    }
  }

  // Download that holds the most episodes of this season: Watch Together can cover the whole season
  let seasonItem = null
  let seasonCount = 0
  for (const it of library) {
    if (it.meta?.mediaType !== 'tv' || it.meta.tmdbId !== id || it.status === 'error') continue
    const n = it.episodes.filter((e) => e.season === season && e.episode).length
    if (n > seasonCount) { seasonItem = it; seasonCount = n }
  }
  const partyOn = (infoHash, want) => run(async () => { await api.party.create({ from: { type: 'library', infoHash, want } }); navigate('party') })
  const seasonParty = seasonItem && (() => partyOn(seasonItem.infoHash, { season, episode: null }))

  const today = new Date().toISOString().slice(0, 10)
  const fmtDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' })
  const current = show.seasons.find((x) => x.number === season)
  const seasonPack = packs.get(season)
  const years = show.year ? String(show.year) : null

  return (
    <div style={{ position: 'relative' }}>
      {show.backdropPath && <div className="backdrop" style={{ backgroundImage: `url(${img(show.backdropPath, 'w1280')})` }} />}
      <div className="page">
        {canGoBack && <button className="btn btn-ghost btn-sm back-btn" onClick={back}><IconBack />{t('common.back')}</button>}

        <div className="movie-head">
          <div className="poster-lg">{show.posterPath && <img src={img(show.posterPath, 'w500')} alt="" />}</div>
          <div>
            <div className="title-row"><h1>{show.title}</h1><FavoriteButton item={{ ...show, mediaType: 'tv' }} /></div>
            <div className="movie-meta">
              {years && <span>{years}</span>}
              <span>{t('show.seasonsCount', { count: show.seasons.filter((x) => x.number > 0).length })}</span>
              {show.runtime ? <span>{fmtRuntime(show.runtime)}</span> : null}
              {show.genres?.length > 0 && <span>{show.genres.join(', ')}</span>}
              {show.rating ? <span className="star">★ {show.rating.toFixed(1)}</span> : null}
              {show.creators?.length > 0 && <span>{t('show.createdBy', { names: show.creators.join(', ') })}</span>}
            </div>
            {show.originalTitle && show.originalTitle !== show.title && <p className="muted" style={{ marginBottom: 10 }}>{t('movie.originalTitle', { title: show.originalTitle })}</p>}
            <p className="overview">{show.overview || t('movie.noOverview')}</p>
          </div>
        </div>

        <section className="section" style={{ marginTop: 40 }}>
          <div className="season-bar">
            <Tabs
              value={season}
              onChange={setSeason}
              items={show.seasons.map((x) => [x.number, x.number ? t('show.seasonN', { n: x.number }) : t('show.specials')])}
            />
            <span className="row">
              {info?.target && <span className="pill">{t('movie.yourScreen', { res: RES_LABEL(info.target) })}</span>}
              {seasonParty && (
                <button className="btn btn-sm btn-ghost" onClick={seasonParty} title={t('show.seasonPartyHint')}><IconUsers />{t('show.seasonParty')}</button>
              )}
              {season > 0 && (
                seasonPack
                  ? <span className="pill warn">{t('show.seasonDownloading')}</span>
                  : (
                    <button className={'btn btn-sm ' + (open === 'pack' ? 'btn-primary' : 'btn-ghost')} onClick={() => setOpen(open === 'pack' ? null : 'pack')}>
                      {open === 'pack' ? <IconX /> : <IconDownload />}{t('show.downloadSeason')}
                    </button>
                    )
              )}
            </span>
          </div>

          {open === 'pack' && (
            <div className="ep-versions">
              <h3 className="ep-versions-title">{t('show.wholeSeason', { n: season })}</h3>
              <Versions show={show} want={{ season, episode: null }} />
            </div>
          )}

          {!episodes && <Loading />}
          {episodes && !episodes.length && <Empty title={t('show.noEpisodes')} />}
          {episodes && episodes.length > 0 && (
            <ol className="episodes" aria-label={current?.name}>
              {episodes.map((e) => {
                const mine = owned.get(`${season}-${e.number}`)
                const live = mine ? downloads[mine.item.infoHash] : null
                const upcoming = e.airDate && e.airDate > today
                const want = { season, episode: e.number }
                const code = epLabel(season, e.number)
                const ws = mine ? watchState(hmap, mine.item.infoHash, want) : null
                // Right click on an episode
                const menu = (ev) => {
                  ev.preventDefault()
                  openMenu(ev, [
                    { title: `${code} · ${e.name}` },
                    mine?.available && { label: ws?.resume ? t('watch.resumeAt', { time: fmtTime(ws.resume) }) : t('common.watch'), icon: IconPlay, onSelect: () => run(() => api.library.play(mine.item.infoHash, want)) },
                    mine?.available && ws?.resume > 0 && { label: t('watch.fromStart'), onSelect: () => run(() => api.library.play(mine.item.infoHash, want, { fromStart: true })) },
                    mine && { label: ws?.watched ? t('watch.markUnwatched') : t('watch.markWatched'), icon: IconCheck, onSelect: () => api.history.mark(mine.item.infoHash, want, !ws?.watched) },
                    mine?.available && { label: t('show.episodeParty'), icon: IconUsers, onSelect: () => partyOn(mine.item.infoHash, want) },
                    seasonParty && { label: t('show.seasonParty'), icon: IconUsers, onSelect: seasonParty },
                    mine?.available && { label: t('library.showInFolder'), icon: IconFolder, onSelect: () => run(() => api.library.reveal(mine.item.infoHash, want)) },
                    !mine && !seasonPack && !upcoming && { label: t('show.versions'), icon: IconSearch, onSelect: () => setOpen(e.number) },
                    '-',
                    { label: t('menu.copyTitle'), icon: IconCopy, onSelect: () => copyText(`${show.title} ${code}${e.name ? ' - ' + e.name : ''}`) }
                  ])
                }
                return (
                  <li id={'ep-' + e.number} key={e.number} className={'episode' + (open === e.number ? ' open' : '') + (upcoming ? ' upcoming' : '') + (ws?.watched ? ' watched' : '')} onContextMenu={menu}>
                    <div className="ep-still">
                      {e.stillPath ? <img src={img(e.stillPath, 'w300')} alt="" loading="lazy" /> : <span>{e.number}</span>}
                      {ws?.watched && <span className="ep-seen" title={t('watch.watched')}><IconCheck width={14} height={14} /></span>}
                      {!ws?.watched && ws?.ratio > 0 && <i className="ep-bar" style={{ width: `${ws.ratio * 100}%` }} />}
                    </div>
                    <div className="ep-body">
                      <div className="ep-head">
                        <b className="ep-num">{e.number}</b>
                        <span className="ep-name">{e.name}</span>
                      </div>
                      <div className="ep-meta">
                        {e.airDate && <span>{upcoming ? t('show.upcoming', { date: fmtDate(e.airDate) }) : fmtDate(e.airDate)}</span>}
                        {e.runtime ? <span>{fmtRuntime(e.runtime)}</span> : null}
                      </div>
                      {e.overview && <p className="ep-overview">{e.overview}</p>}
                    </div>
                    <div className="ep-actions">
                      {mine?.available && (
                        <>
                          <button className="btn btn-primary btn-sm" onClick={() => run(() => api.library.play(mine.item.infoHash, want))}><IconPlay />{ws?.resume ? fmtTime(ws.resume) : t('common.watch')}</button>
                          <button className="btn btn-sm" title={t('common.watchParty')} onClick={() => run(async () => { await api.party.create({ from: { type: 'library', infoHash: mine.item.infoHash, want } }); navigate('party') })}><IconUsers /></button>
                        </>
                      )}
                      {mine && !mine.available && (
                        <div className="ep-progress">
                          <span className="small muted">{live ? fmtPercent(live.progress) : t('status.waiting')}</span>
                          <Progress value={live?.progress ?? 0} />
                        </div>
                      )}
                      {!mine && seasonPack && <span className="small muted">{t('show.seasonDownloading')}</span>}
                      {!mine && !seasonPack && !upcoming && (
                        <button className={'btn btn-sm ' + (open === e.number ? 'btn-primary' : 'btn-ghost')} onClick={() => setOpen(open === e.number ? null : e.number)}>
                          {open === e.number ? <IconX /> : <IconSearch />}{t('show.versions')}
                        </button>
                      )}
                    </div>
                    {open === e.number && (
                      <div className="ep-versions">
                        <Versions show={show} want={want} />
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
        </section>

        {show.cast?.length > 0 && (
          <section className="section">
            <h2 className="section-title">{t('movie.cast')}</h2>
            <div className="cast">
              {show.cast.map((c) => (
                <div key={c.name + c.character} className="cast-item">
                  <div className="ph">{c.profilePath ? <img src={img(c.profilePath, 'w185')} alt="" loading="lazy" /> : c.name[0]}</div>
                  <b>{c.name}</b>
                  <span className="muted">{c.character}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <PosterRow title={t('movie.similar')} items={show.recommendations} onOpen={(m) => navigate('show', { id: m.id, from: 'home' })} />
      </div>
    </div>
  )
}
