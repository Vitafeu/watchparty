import { useRouter } from '../lib/router.jsx'
import { useStore } from '../lib/store.jsx'
import { IconHome, IconSearch, IconLibrary, IconDownload, IconUsers, IconSettings } from './Icons.jsx'

const ITEMS = [
  ['home', 'Accueil', IconHome],
  ['search', 'Rechercher', IconSearch],
  ['library', 'Librairie', IconLibrary],
  ['downloads', 'Téléchargements', IconDownload],
  ['party', 'Watchparty', IconUsers]
]

export default function Sidebar () {
  const { route, navigate } = useRouter()
  const { downloads, party } = useStore()
  const active = route.name === 'movie' ? route.params.from ?? 'home' : route.name
  const dlCount = Object.values(downloads).filter((d) => d.phase !== 'seeding').length

  const item = ([id, label, Icon]) => (
    <button key={id} className={'nav-item' + (active === id ? ' active' : '')} onClick={() => navigate(id)}>
      <Icon />
      {label}
      {id === 'downloads' && dlCount > 0 && <span className="nav-count">{dlCount}</span>}
    </button>
  )

  return (
    <nav className="sidebar">
      <div className="brand"><span className="logo">▶</span>WatchParty</div>
      {ITEMS.map(item)}
      <div className="nav-spacer" />
      {party?.active && route.name !== 'party' && (
        <div className="party-mini" role="button" tabIndex={0} onClick={() => navigate('party')} onKeyDown={(e) => e.key === 'Enter' && navigate('party')}>
          <b>Watchparty en cours</b>
          <span>
            {party.meta?.title ?? 'En attente du film'} · {party.members.length} membre{party.members.length > 1 ? 's' : ''}
          </span>
        </div>
      )}
      {item(['settings', 'Options', IconSettings])}
    </nav>
  )
}
