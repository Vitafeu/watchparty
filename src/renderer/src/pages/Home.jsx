/**
 * @file Home page: a featured movie and rows of TMDB movies (or a setup hint without a key).
 */

import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, epLabel, fmtTime } from '../lib/format.js'
import { Poster, PosterRow } from '../components/Poster.jsx'
import { Empty, Loading, Progress } from '../components/ui.jsx'
import { IconPlay, IconSearch, IconSettings, IconGlobe, IconCheck, IconFilm, IconX } from '../components/Icons.jsx'
import { continueWatching } from '../lib/watch.js'
import { useMediaMenu } from '../lib/menus.jsx'

/**
 * A horizontal row of custom posters (same look as {@link PosterRow}).
 *
 * @param {{ title: string, children: import('react').ReactNode }} props
 */
function Row ({ title, children }) {
  return (
    <section className="section">
      <h2 className="section-title">{title}</h2>
      <div className="rowx"><div className="rowx-track">{children}</div></div>
    </section>
  )
}

// The house lights dim on the featured movie only once per session
let introPlayed = false

/** Home page. */
export default function Home () {
  const [intro] = useState(() => !introPlayed)
  useEffect(() => { introPlayed = true }, [])
  const { api, settings, library, history, updates, toast, t } = useStore()
  const { navigate } = useRouter()
  const mediaMenu = useMediaMenu()
  const resume = continueWatching(history, library)
  const play = (ih, ep, opts) => api.library.play(ih, ep, opts).catch((e) => toast('error', e.message))
  const openNew = (u) => {
    api.updates.dismiss(u.id).catch(() => {})
    navigate('show', { id: u.id, from: 'home', season: u.season, episode: u.episode })
  }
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

      {resume.length > 0 && (
        <Row title={t('home.continue')}>
          {resume.map((r) => (
            <Poster
              key={r.key}
              movie={{ ...r.item.meta, id: r.item.infoHash, rating: null }}
              onClick={() => play(r.item.infoHash, r.ep)}
              badge={<span className="pill accent"><IconPlay width={11} height={11} />{r.resume ? fmtTime(r.resume) : t('home.nextEpisode')}</span>}
              footer={r.ratio > 0 ? <Progress value={r.ratio} /> : null}
              sub={r.ep ? epLabel(r.ep.season, r.ep.episode) : r.item.meta.year}
              menu={() => mediaMenu(r.item.meta, {
                extra: [
                  { label: r.resume ? t('watch.resumeAt', { time: fmtTime(r.resume) }) : t('common.watch'), icon: IconPlay, onSelect: () => play(r.item.infoHash, r.ep) },
                  r.resume > 0 && { label: t('watch.fromStart'), onSelect: () => play(r.item.infoHash, r.ep, { fromStart: true }) },
                  { label: t('watch.markWatched'), icon: IconCheck, onSelect: () => api.history.mark(r.item.infoHash, r.ep, true) },
                  r.item.meta.tmdbId && { label: t('library.details'), icon: IconFilm, onSelect: () => navigate(r.ep ? 'show' : 'movie', { id: r.item.meta.tmdbId, from: 'home' }) }
                ]
              })}
            />
          ))}
        </Row>
      )}

      {updates.length > 0 && (
        <Row title={t('home.newEpisodes')}>
          {updates.map((u) => (
            <Poster
              key={u.id}
              movie={{ id: u.id, title: u.title, posterPath: u.posterPath, mediaType: 'tv' }}
              onClick={() => openNew(u)}
              badge={<span className="pill ok">{t('home.newBadge')}</span>}
              sub={epLabel(u.season, u.episode) + (u.name ? ' · ' + u.name : '')}
              menu={() => mediaMenu({ id: u.id, title: u.title, posterPath: u.posterPath, mediaType: 'tv' }, {
                open: () => openNew(u),
                extra: [{ label: t('home.dismissNew'), icon: IconX, onSelect: () => api.updates.dismiss(u.id) }]
              })}
            />
          ))}
        </Row>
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
