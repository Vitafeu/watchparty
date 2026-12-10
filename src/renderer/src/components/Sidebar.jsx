/**
 * @file Sidebar navigation, with counters for downloads and the watch party.
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from '../lib/router.jsx'
import { useStore } from '../lib/store.jsx'
import { IconHome, IconSearch, IconLibrary, IconDownload, IconUsers, IconSettings } from './Icons.jsx'

// Route name and icon of each menu entry (labels come from the `nav.*` keys)
const ITEMS = [
  ['home', IconHome],
  ['search', IconSearch],
  ['library', IconLibrary],
  ['downloads', IconDownload],
  ['party', IconUsers]
]

/** Navigation menu. */
export default function Sidebar () {
  const { route, navigate } = useRouter()
  const { downloads, party, t } = useStore()
  const active = route.name === 'movie' || route.name === 'show' ? route.params.from ?? 'home' : route.name
  const dlCount = Object.values(downloads).filter((d) => d.phase !== 'seeding').length

  // The aisle light glides to the active entry
  const navRef = useRef(null)
  const [light, setLight] = useState(null)
  useLayoutEffect(() => {
    const el = navRef.current?.querySelector('.nav-item.active')
    setLight(el ? { top: el.offsetTop, height: el.offsetHeight } : null)
  }, [active, party?.active])

  const item = ([id, Icon]) => (
    <button key={id} className={'nav-item' + (active === id ? ' active' : '')} onClick={() => navigate(id)} aria-current={active === id ? 'page' : undefined}>
      <Icon />
      {t('nav.' + id)}
      {id === 'downloads' && dlCount > 0 && <span className="nav-count">{dlCount}</span>}
    </button>
  )

  return (
    <nav className="sidebar" ref={navRef}>
      {light && <span className="aisle-light" aria-hidden="true" style={{ transform: `translateY(${light.top}px)`, height: light.height }} />}
      <div className="brand" aria-label="WatchParty"><span>Watch</span><span>Party</span></div>
      {ITEMS.map(item)}
      <div className="nav-spacer" />
      {party?.active && route.name !== 'party' && (
        <div className="party-mini" role="button" tabIndex={0} onClick={() => navigate('party')} onKeyDown={(e) => e.key === 'Enter' && navigate('party')}>
          <b>{t('nav.partyActive')}</b>
          <span>
            {party.meta?.title ?? t('nav.partyWaiting')} · {t('nav.members', { count: party.members.length })}
          </span>
        </div>
      )}
      {item(['settings', IconSettings])}
    </nav>
  )
}
