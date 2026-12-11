/**
 * @file Sidebar navigation, with counters for downloads and Watch Together.
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from '../lib/router.jsx'
import { useStore } from '../lib/store.jsx'
import { IconHome, IconSearch, IconLibrary, IconDownload, IconUsers, IconSettings, IconCopy, IconX } from './Icons.jsx'
import { openMenu } from './ContextMenu.jsx'
import { copyText } from '../lib/menus.jsx'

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
  const { api, downloads, party, toast, update, setUpdateAccepted, t } = useStore()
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
        <div
          className="party-mini"
          role="button"
          tabIndex={0}
          onClick={() => navigate('party')}
          onKeyDown={(e) => e.key === 'Enter' && navigate('party')}
          onContextMenu={(e) => {
            e.preventDefault()
            openMenu(e, [
              { label: t('menu.openRoom'), icon: IconUsers, onSelect: () => navigate('party') },
              { label: t('party.copyCode'), icon: IconCopy, onSelect: () => copyText(party.code).then(() => toast('ok', t('party.copied'))) },
              '-',
              { label: t('party.leave'), icon: IconX, danger: true, onSelect: () => api.party.leave().catch((x) => toast('error', x.message)) }
            ])
          }}
        >
          <b>{t('nav.partyActive')}</b>
          <span>
            {party.meta?.title ?? t('nav.partyWaiting')} · {t('nav.members', { count: party.members.length })}
          </span>
        </div>
      )}
      {update?.status === 'ready' && (
        <div className="update-mini">
          <b>{t('update.ready', { version: update.version })}</b>
          <button
            className="btn btn-primary btn-sm"
            title={party?.active ? t('update.restartRoom') : undefined}
            onClick={() => {
              if (party?.active && !window.confirm(t('update.restartRoom'))) return
              api.update.install().catch((e) => toast('error', e.message))
            }}
          >
            {t('update.restartShort')}
          </button>
        </div>
      )}
      {update?.status === 'available' && (
        <div className="update-mini">
          <b>{t('update.availableShort', { version: update.version })}</b>
          <button className="btn btn-primary btn-sm" onClick={() => { setUpdateAccepted(true); api.update.download().catch((e) => toast('error', e.message)) }}>
            {t('update.now')}
          </button>
        </div>
      )}
      {update?.status === 'downloading' && (
        <div className="update-mini small">
          <span>{t('update.downloading', { version: update.version ?? '' })}</span>
          <i className="update-bar"><i style={{ width: `${Math.round((update.progress ?? 0) * 100)}%` }} /></i>
        </div>
      )}
      {item(['settings', IconSettings])}
    </nav>
  )
}
