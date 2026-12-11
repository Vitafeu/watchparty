/**
 * @file Home page: a featured movie and rows of TMDB movies (or a setup hint without a key).
 */

import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img } from '../lib/format.js'
import { Poster, PosterRow } from '../components/Poster.jsx'
import { Empty, Loading } from '../components/ui.jsx'
import { IconPlay, IconSearch, IconSettings, IconGlobe } from '../components/Icons.jsx'

// The house lights dim on the featured movie only once per session
let introPlayed = false

/** Home page. */
export default function Home () {
  const [intro] = useState(() => !introPlayed)
  useEffect(() => { introPlayed = true }, [])
  const { api, settings, library, t } = useStore()
  const { navigate } = useRouter()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const hasTmdb = settings.tmdb.hasKey

  useEffect(() => {
    if (!hasTmdb) return
    api.catalog.home().then(setRows).catch((e) => setError(e.message))
  }, [api, hasTmdb])

  const openMovie = (m) => navigate(m.mediaType === 'tv' ? 'show' : 'movie', { id: m.id, from: 'home' })
  // Ready to watch: one poster per movie, and one per series whatever the number of episodes
  const seen = new Set()
  const ready = library
    .filter((it) => it.status === 'done' && (it.available || it.episodes?.some((e) => e.available)))
    .filter((it) => {
      if (it.meta.mediaType !== 'tv') return true
      const key = it.meta.tmdbId ?? it.meta.title
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 20)
  const hero = rows?.[0]?.items.find((m) => m.backdropPath)

  return (
    <div className="page">
      {!settings.sources.length && (
        <div className="alert warn" style={{ marginBottom: 20 }}>
          {t('home.noSources')}{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); navigate('settings') }}>{t('home.addSource')}</a>
        </div>
      )}

      {hero && (
        <div className={'hero' + (intro ? ' intro' : '')}>
          <div className="hero-bg" style={{ backgroundImage: `url(${img(hero.backdropPath, 'w1280')})` }} />
          <div className="hero-body">
            <span className="hero-kicker">{t('home.heroKicker')}</span>
            <h1>{hero.title}</h1>
            <p>{hero.overview}</p>
            <div className="row">
              <button className="btn btn-primary btn-lg" onClick={() => openMovie(hero)}><IconPlay />{t('home.seeOptions')}</button>
              {hero.rating ? <span className="pill">★ {hero.rating.toFixed(1)}</span> : null}
              {hero.year && <span className="pill">{hero.year}</span>}
            </div>
          </div>
        </div>
      )}

      {ready.length > 0 && (
        <section className="section">
          <h2 className="section-title">{t('home.readyToWatch')}</h2>
          <div className="rowx">
            <div className="rowx-track">
              {ready.map((it) => (
                <Poster key={it.infoHash} movie={{ ...it.meta, id: it.infoHash }} onClick={() => navigate('library', { open: it.infoHash })} />
              ))}
            </div>
          </div>
        </section>
      )}

      <PosterRow title={t('home.myList')} items={settings.favorites} onOpen={openMovie} />

      {!hasTmdb && (
        <div className="section">
          <Empty
            icon={IconGlobe}
            title={t('home.tmdbTitle')}
            action={
              <div className="row">
                <button className="btn btn-primary" onClick={() => navigate('settings')}><IconSettings />{t('nav.settings')}</button>
                <button className="btn" onClick={() => navigate('search', { tab: 'torrents' })}><IconSearch />{t('home.searchSources')}</button>
              </div>
            }
          >
            {t('home.tmdbText')}
          </Empty>
        </div>
      )}

      {hasTmdb && !rows && !error && <Loading />}
      {error && <div className="alert" style={{ marginTop: 20 }}>{error}</div>}
      {rows?.map((r) => <PosterRow key={r.id} title={t('home.row.' + r.id)} items={r.items} onOpen={openMovie} />)}
    </div>
  )
}
