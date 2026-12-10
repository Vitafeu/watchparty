import { useEffect, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtRuntime, RES_LABEL } from '../lib/format.js'
import ReleaseList from '../components/ReleaseList.jsx'
import { PosterRow } from '../components/Poster.jsx'
import { Empty, Loading, Progress } from '../components/ui.jsx'
import { IconBack, IconPlay, IconUsers, IconSearch, IconRefresh } from '../components/Icons.jsx'

export default function Movie ({ id }) {
  const { api, info, library, downloads, toast } = useStore()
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

  // ce film est-il déjà dans la librairie ?
  const owned = library.find((it) => it.meta?.tmdbId === id && it.status !== 'error')
  const live = owned ? downloads[owned.infoHash] : null

  const download = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        const res = await api.downloads.start(r.id, movie)
        toast('ok', res.already ? 'Ce film est déjà dans ta librairie' : `Téléchargement de « ${movie.title} » lancé`)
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
        {canGoBack && <button className="btn btn-ghost btn-sm back-btn" onClick={back}><IconBack />Retour</button>}

        <div className="movie-head">
          <div className="poster-lg">{movie.posterPath && <img src={img(movie.posterPath, 'w500')} alt="" />}</div>
          <div>
            <h1>{movie.title}</h1>
            <div className="movie-meta">
              {movie.year && <span>{movie.year}</span>}
              {movie.runtime ? <span>{fmtRuntime(movie.runtime)}</span> : null}
              {movie.genres?.length > 0 && <span>{movie.genres.join(', ')}</span>}
              {movie.rating ? <span className="star">★ {movie.rating.toFixed(1)}</span> : null}
              {movie.director && <span>de {movie.director}</span>}
            </div>
            {movie.originalTitle && movie.originalTitle !== movie.title && <p className="muted" style={{ marginBottom: 10 }}>Titre original : {movie.originalTitle}</p>}
            <p className="overview">{movie.overview || 'Pas de résumé disponible.'}</p>

            {owned && (
              <div className="row wrap" style={{ marginTop: 18 }}>
                {owned.status === 'done' && owned.available
                  ? (
                    <>
                      <button className="btn btn-primary btn-lg" onClick={() => run(() => api.library.play(owned.infoHash))}><IconPlay />Regarder</button>
                      <button className="btn btn-ghost btn-lg" onClick={() => run(async () => { await api.party.create({ from: { type: 'library', infoHash: owned.infoHash } }); navigate('party') })}>
                        <IconUsers />Watchparty
                      </button>
                    </>
                    )
                  : (
                    <div style={{ width: 340 }}>
                      <div className="small muted" style={{ marginBottom: 6 }}>
                        {live ? `Téléchargement : ${Math.round(live.progress * 100)} %` : owned.status === 'paused' ? 'Téléchargement en pause' : 'Téléchargement en cours'}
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
            <span>Versions disponibles</span>
            <span className="row">
              {info?.target && <span className="pill">Ton écran : {RES_LABEL(info.target)}</span>}
              <button className="btn btn-sm btn-ghost" disabled={searching} onClick={() => findReleases(movie)}><IconRefresh />Relancer</button>
            </span>
          </div>
          {searching && <Loading text="Recherche sur tes sources…" />}
          {!searching && releases && (
            <>
              {releases.noSources && <div className="alert warn">Aucune source active : ajoute-en une dans les options pour télécharger ce film.</div>}
              {releases.errors?.map((e) => <div key={e.source} className="alert warn" style={{ marginBottom: 10 }}>{e.source} : {e.message}</div>)}
              {releases.results.length + releases.hidden.length > 0
                ? <ReleaseList data={releases} busyId={busyId} onDownload={download} onParty={party} />
                : !releases.noSources && (
                  <Empty icon={IconSearch} title="Aucune version trouvée">
                    Tes sources n'ont rien pour « {movie.originalTitle || movie.title} ». Essaie la recherche directe avec un autre nom.
                  </Empty>
                  )}
            </>
          )}
        </section>

        {movie.cast?.length > 0 && (
          <section className="section">
            <h2 className="section-title">Distribution</h2>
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

        <PosterRow title="Dans le même genre" items={movie.recommendations} onOpen={(m) => navigate('movie', { id: m.id, from: 'home' })} />
      </div>
    </div>
  )
}
