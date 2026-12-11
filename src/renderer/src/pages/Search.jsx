/**
 * @file Search page: movies (TMDB) and releases (sources) tabs.
 */

import { useEffect, useRef, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { Poster } from '../components/Poster.jsx'
import ReleaseList from '../components/ReleaseList.jsx'
import { Empty, Loading, Tabs } from '../components/ui.jsx'
import { IconSearch } from '../components/Icons.jsx'

// The last search survives a visit to a movie page
const memory = { query: '', tab: null, movies: null, releases: null }

/**
 * Search page.
 *
 * @param {{ tab?: 'movies'|'releases', q?: string }} props Tab to open, and a text to search right away
 *   (from the quick search).
 */
export default function Search ({ tab: initialTab, q: initialQuery }) {
  const { api, settings, toast, t } = useStore()
  const { navigate } = useRouter()
  const hasTmdb = settings.tmdb.hasKey
  const [tab, setTab] = useState(initialTab ?? memory.tab ?? (hasTmdb ? 'movies' : 'torrents'))
  const [query, setQuery] = useState(initialQuery ?? memory.query)
  const [movies, setMovies] = useState(memory.movies)
  const [releases, setReleases] = useState(memory.releases)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [run] = useAction()
  const input = useRef(null)

  useEffect(() => {
    input.current?.focus()
    if (initialQuery?.trim()) search(tab, initialQuery)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    Object.assign(memory, { query, tab, movies, releases })
  }, [query, tab, movies, releases])

  const search = async (which = tab, text = query) => {
    const q = text.trim()
    if (!q) return
    setLoading(true)
    try {
      if (which === 'movies') setMovies(await api.catalog.search(q))
      else setReleases(await api.releases.search(q))
    } catch (e) {
      toast('error', e.message)
    } finally {
      setLoading(false)
    }
  }

  const switchTab = (x) => {
    setTab(x)
    if (query.trim() && (x === 'movies' ? !movies : !releases)) search(x)
  }

  const download = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        const res = await api.downloads.start(r.id, null)
        toast('ok', res.already ? t('downloads.already') : t('downloads.started'))
      } finally {
        setBusyId(null)
      }
    })

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('search.title')}</h1>
          <p className="page-sub">{tab === 'movies' ? t('search.subMovies') : t('search.subTorrents')}</p>
        </div>
        {hasTmdb && <Tabs value={tab} onChange={switchTab} items={[['movies', t('search.tabMovies')], ['torrents', t('search.tabTorrents')]]} />}
      </div>

      <form className="search-box" onSubmit={(e) => { e.preventDefault(); search() }}>
        <IconSearch />
        <input ref={input} className="input" placeholder={tab === 'movies' ? t('search.placeholderMovies') : t('search.placeholderTorrents')} value={query} onChange={(e) => setQuery(e.target.value)} />
      </form>

      <div className="section">
        {loading && <Loading text={tab === 'movies' ? t('search.searching') : t('search.searchingSources')} />}

        {!loading && tab === 'movies' && movies && (
          movies.length
            ? <div className="poster-grid">{movies.map((m) => <Poster key={m.id} movie={m} onClick={() => navigate(m.mediaType === 'tv' ? 'show' : 'movie', { id: m.id, from: 'search' })} />)}</div>
            : <Empty title={t('search.noMovies')}>{t('search.noMoviesHint')}</Empty>
        )}

        {!loading && tab === 'torrents' && releases && (
          <>
            {releases.noSources && <div className="alert warn">{t('search.noActiveSource')}</div>}
            {releases.errors?.map((e) => <div key={e.source} className="alert warn" style={{ marginBottom: 10 }}>{e.source}: {e.message}</div>)}
            {releases.results.length + releases.hidden.length > 0
              ? <ReleaseList data={releases} busyId={busyId} onDownload={download} />
              : !releases.noSources && <Empty title={t('search.noResults')}>{t('search.noResultsHint')}</Empty>}
          </>
        )}

        {!loading && !(tab === 'movies' ? movies : releases) && (
          <Empty icon={IconSearch} title={t('search.emptyTitle')}>
            {tab === 'movies' ? t('search.emptyMovies') : t('search.emptyTorrents')}
          </Empty>
        )}
      </div>
    </div>
  )
}
