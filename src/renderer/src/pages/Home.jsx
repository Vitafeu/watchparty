import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img } from '../lib/format.js'
import { Poster, PosterRow } from '../components/Poster.jsx'
import { Empty, Loading } from '../components/ui.jsx'
import { IconPlay, IconSearch, IconSettings, IconGlobe } from '../components/Icons.jsx'

export default function Home () {
  const { api, settings, library } = useStore()
  const { navigate } = useRouter()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const hasTmdb = settings.tmdb.hasKey

  useEffect(() => {
    if (!hasTmdb) return
    api.catalog.home().then(setRows).catch((e) => setError(e.message))
  }, [api, hasTmdb])

  const openMovie = (m) => navigate('movie', { id: m.id, from: 'home' })
  const ready = library.filter((it) => it.status === 'done' && it.available).slice(0, 20)
  const hero = rows?.[0]?.items.find((m) => m.backdropPath)

  return (
    <div className="page">
      {!settings.sources.length && (
        <div className="alert warn" style={{ marginBottom: 20 }}>
          Aucune source configurée : tu ne pourras pas télécharger de film.{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); navigate('settings') }}>Ajouter une source</a>
        </div>
      )}

      {hero && (
        <div className="hero">
          <div className="hero-bg" style={{ backgroundImage: `url(${img(hero.backdropPath, 'w1280')})` }} />
          <div className="hero-body">
            <span className="hero-kicker">Tendance cette semaine</span>
            <h1>{hero.title}</h1>
            <p>{hero.overview}</p>
            <div className="row">
              <button className="btn btn-primary btn-lg" onClick={() => openMovie(hero)}><IconPlay />Voir les options</button>
              {hero.rating ? <span className="pill">★ {hero.rating.toFixed(1)}</span> : null}
              {hero.year && <span className="pill">{hero.year}</span>}
            </div>
          </div>
        </div>
      )}

      {ready.length > 0 && (
        <section className="section">
          <h2 className="section-title">Prêts à regarder</h2>
          <div className="rowx">
            <div className="rowx-track">
              {ready.map((it) => (
                <Poster
                  key={it.infoHash}
                  movie={{ ...it.meta, id: it.infoHash }}
                  onClick={() => navigate('library', { open: it.infoHash })}
                />
              ))}
            </div>
          </div>
        </section>
      )}

      {!hasTmdb && (
        <div className="section">
          <Empty
            icon={IconGlobe}
            title="Ajoute une clé TMDB pour voir les films populaires"
            action={
              <div className="row">
                <button className="btn btn-primary" onClick={() => navigate('settings')}><IconSettings />Options</button>
                <button className="btn" onClick={() => navigate('search', { tab: 'torrents' })}><IconSearch />Chercher sur mes sources</button>
              </div>
            }
          >
            Affiches, résumés et tendances viennent de TMDB (gratuit). En attendant, tu peux chercher directement sur tes sources.
          </Empty>
        </div>
      )}

      {hasTmdb && !rows && !error && <Loading />}
      {error && <div className="alert" style={{ marginTop: 20 }}>{error}</div>}
      {rows?.map((r) => <PosterRow key={r.id} title={r.title} items={r.items} onOpen={openMovie} />)}
    </div>
  )
}
