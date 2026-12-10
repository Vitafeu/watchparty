import { useEffect, useRef, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { Poster } from '../components/Poster.jsx'
import ReleaseList from '../components/ReleaseList.jsx'
import { Empty, Loading, Tabs } from '../components/ui.jsx'
import { IconSearch } from '../components/Icons.jsx'

// la dernière recherche survit au passage par une fiche film
const memory = { query: '', tab: null, movies: null, releases: null }

export default function Search ({ tab: initialTab }) {
  const { api, settings, toast } = useStore()
  const { navigate } = useRouter()
  const hasTmdb = settings.tmdb.hasKey
  const [tab, setTab] = useState(initialTab ?? memory.tab ?? (hasTmdb ? 'movies' : 'torrents'))
  const [query, setQuery] = useState(memory.query)
  const [movies, setMovies] = useState(memory.movies)
  const [releases, setReleases] = useState(memory.releases)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [run] = useAction()
  const input = useRef(null)

  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    Object.assign(memory, { query, tab, movies, releases })
  }, [query, tab, movies, releases])

  const search = async (which = tab) => {
    const q = query.trim()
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

  const switchTab = (t) => {
    setTab(t)
    if (query.trim() && (t === 'movies' ? !movies : !releases)) search(t)
  }

  const download = (r) =>
    run(async () => {
      setBusyId(r.id)
      try {
        const res = await api.downloads.start(r.id, null)
        toast('ok', res.already ? 'Déjà dans ta librairie' : 'Téléchargement lancé')
      } finally {
        setBusyId(null)
      }
    })

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Rechercher</h1>
          <p className="page-sub">{tab === 'movies' ? 'Films du catalogue TMDB' : 'Recherche directe sur tes sources'}</p>
        </div>
        {hasTmdb && <Tabs value={tab} onChange={switchTab} items={[['movies', 'Films'], ['torrents', 'Torrents']]} />}
      </div>

      <form className="search-box" onSubmit={(e) => { e.preventDefault(); search() }}>
        <IconSearch />
        <input ref={input} className="input" placeholder={tab === 'movies' ? 'Titre du film…' : 'Nom de release, titre et année…'} value={query} onChange={(e) => setQuery(e.target.value)} />
      </form>

      <div className="section">
        {loading && <Loading text={tab === 'movies' ? 'Recherche…' : 'Recherche sur tes sources…'} />}

        {!loading && tab === 'movies' && movies && (
          movies.length
            ? <div className="poster-grid">{movies.map((m) => <Poster key={m.id} movie={m} onClick={() => navigate('movie', { id: m.id, from: 'search' })} />)}</div>
            : <Empty title="Aucun film trouvé">Essaie le titre original ou une autre orthographe.</Empty>
        )}

        {!loading && tab === 'torrents' && releases && (
          <>
            {releases.noSources && <div className="alert warn">Aucune source active. Ajoute-en une dans les options.</div>}
            {releases.errors?.map((e) => <div key={e.source} className="alert warn" style={{ marginBottom: 10 }}>{e.source} : {e.message}</div>)}
            {releases.results.length + releases.hidden.length > 0
              ? <ReleaseList data={releases} busyId={busyId} onDownload={download} />
              : !releases.noSources && <Empty title="Aucun résultat">Aucune de tes sources n'a trouvé de torrent.</Empty>}
          </>
        )}

        {!loading && !(tab === 'movies' ? movies : releases) && (
          <Empty icon={IconSearch} title="Que veux-tu regarder ?">
            {tab === 'movies' ? 'Cherche un film pour voir sa fiche et toutes ses versions disponibles.' : 'Les résultats de toutes tes sources sont regroupés et classés.'}
          </Empty>
        )}
      </div>
    </div>
  )
}
