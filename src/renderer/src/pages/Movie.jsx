/**
 * @file Movie page: TMDB details, then the releases found on the sources, ranked for this screen.
 */

import { useEffect, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtRuntime, fmtPercent, RES_LABEL } from '../lib/format.js'
import ReleaseList from '../components/ReleaseList.jsx'
import { PosterRow } from '../components/Poster.jsx'
import { FavoriteButton } from '../lib/menus.jsx'
import { Empty, Loading, Progress } from '../components/ui.jsx'
import { IconBack, IconPlay, IconUsers, IconSearch, IconRefresh } from '../components/Icons.jsx'

/**
 * Movie page.
 *
 * @param {{ id: number }} props TMDB id.
 */
export default function Movie ({ id }) {
  const { api, info, library, downloads, toast, t } = useStore()
  const { navigate, back, canGoBack } = useRouter()
  const [movie, setMovie] = useState(null)
  const [releases, setReleases] = useState(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [run] = useAction()

  const findReleases = async (m) => {
    setSearching(true)
    try {
      setReleases(await api.releases.forMovie(m))
    } catch (e) {
      toast('error', e.message)
    } finally {
      setSearching(false)
    }
  }

  useEffect(() => {
    api.catalog.movie(id)
      .then((m) => {
        setMovie(m)
        findReleases(m)
      })
      .catch((e) => setError(e.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Is this movie already in the library?
  const owned = library.find((it) => it.meta?.tmdbId === id && it.meta?.mediaType !== 'tv' && it.status !== 'error')
  const live = owned ? downloads[owned.infoHash] : null

  const download = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        const res = await api.downloads.start(r.id, movie)
        toast('ok', res.already ? t('movie.alreadyOwned') : t('movie.downloadStarted', { title: movie.title }))
      } finally {
        setBusyId(null)
      }
    })

  const party = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        await api.party.create({ from: { type: 'result', resultId: r.id, movie } })
        navigate('party')
      } finally {
        setBusyId(null)
      }
    })

  if (error) return <div className="page"><div className="alert">{error}</div></div>
  if (!movie) return <Loading />

  return (
    <div style={{ position: 'relative' }}>
      {movie.backdropPath && <div className="backdrop" style={{ backgroundImage: `url(${img(movie.backdropPath, 'w1280')})` }} />}
      <div className="page">
        {canGoBack && <button className="btn btn-ghost btn-sm back-btn" onClick={back}><IconBack />{t('common.back')}</button>}

        <div className="movie-head">
          <div className="poster-lg">{movie.posterPath && <img src={img(movie.posterPath, 'w500')} alt="" />}</div>
          <div>
            <div className="title-row"><h1>{movie.title}</h1><FavoriteButton item={{ ...movie, mediaType: 'movie' }} /></div>
            <div className="movie-meta">
              {movie.year && <span>{movie.year}</span>}
              {movie.runtime ? <span>{fmtRuntime(movie.runtime)}</span> : null}
              {movie.genres?.length > 0 && <span>{movie.genres.join(', ')}</span>}
              {movie.rating ? <span className="star">★ {movie.rating.toFixed(1)}</span> : null}
              {movie.director && <span>{t('movie.by', { name: movie.director })}</span>}
            </div>
            {movie.originalTitle && movie.originalTitle !== movie.title && <p className="muted" style={{ marginBottom: 10 }}>{t('movie.originalTitle', { title: movie.originalTitle })}</p>}
            <p className="overview">{movie.overview || t('movie.noOverview')}</p>

            {owned && (
              <div className="row wrap" style={{ marginTop: 18 }}>
                {owned.status === 'done' && owned.available
                  ? (
                    <>
                      <button className="btn btn-primary btn-lg" onClick={() => run(() => api.library.play(owned.infoHash))}><IconPlay />{t('common.watch')}</button>
                      <button className="btn btn-ghost btn-lg" onClick={() => run(async () => { await api.party.create({ from: { type: 'library', infoHash: owned.infoHash } }); navigate('party') })}>
                        <IconUsers />{t('common.watchParty')}
                      </button>
                    </>
                    )
                  : (
                    <div style={{ width: 340 }}>
                      <div className="small muted" style={{ marginBottom: 6 }}>
                        {live ? t('movie.downloading', { percent: fmtPercent(live.progress) }) : owned.status === 'paused' ? t('movie.downloadPaused') : t('movie.downloadInProgress')}
                      </div>
                      <Progress value={live?.progress ?? 0} />
                    </div>
                    )}
              </div>
            )}
          </div>
        </div>

        <section className="section" style={{ marginTop: 40 }}>
          <div className="section-title" style={{ justifyContent: 'space-between' }}>
            <span>{t('movie.versions')}</span>
            <span className="row">
              {info?.target && <span className="pill">{t('movie.yourScreen', { res: RES_LABEL(info.target) })}</span>}
              <button className="btn btn-sm btn-ghost" disabled={searching} onClick={() => findReleases(movie)}><IconRefresh />{t('common.refresh')}</button>
            </span>
          </div>
          {searching && <Loading text={t('search.searchingSources')} />}
          {!searching && releases && (
            <>
              {releases.noSources && <div className="alert warn">{t('movie.noSources')}</div>}
              {releases.errors?.map((e) => <div key={e.source} className="alert warn" style={{ marginBottom: 10 }}>{e.source}: {e.message}</div>)}
              {releases.results.length + releases.hidden.length > 0
                ? <ReleaseList data={releases} busyId={busyId} onDownload={download} onParty={party} />
                : !releases.noSources && (
                  <Empty icon={IconSearch} title={t('movie.noVersions')}>
                    {t('movie.noVersionsHint', { title: movie.originalTitle || movie.title })}
                  </Empty>
                  )}
            </>
          )}
        </section>

        {movie.cast?.length > 0 && (
          <section className="section">
            <h2 className="section-title">{t('movie.cast')}</h2>
            <div className="cast">
              {movie.cast.map((c) => (
                <div key={c.name + c.character} className="cast-item">
                  <div className="ph">{c.profilePath ? <img src={img(c.profilePath, 'w185')} alt="" loading="lazy" /> : c.name[0]}</div>
                  <b>{c.name}</b>
                  <span className="muted">{c.character}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <PosterRow title={t('movie.similar')} items={movie.recommendations} onOpen={(m) => navigate('movie', { id: m.id, from: 'home' })} />
      </div>
    </div>
  )
}
