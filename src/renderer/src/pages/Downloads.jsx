/**
 * @file Downloads page: movies being downloaded, with progress, pause/resume and removal.
 */

import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtSpeed, fmtEta, fmtPercent, epLabel } from '../lib/format.js'
import { Empty, Progress } from '../components/ui.jsx'
import { IconDownload, IconPause, IconPlay, IconTrash, IconSearch, IconFolder, IconFilm, IconCopy } from '../components/Icons.jsx'
import { openMenu } from '../components/ContextMenu.jsx'
import { copyText } from '../lib/menus.jsx'

/** Downloads page. */
export default function Downloads () {
  const { api, library, downloads, settings, party, t } = useStore()
  const { navigate } = useRouter()
  const [run] = useAction()

  const items = library.filter((it) => it.status !== 'done' || downloads[it.infoHash])
  const inParty = (it) => party?.active && party.torrent?.infoHash === it.infoHash

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('downloads.title')}</h1>
          <p className="page-sub mono small">{settings.downloadDir}</p>
        </div>
        {!settings.prefs.seedAfterDownload && <span className="pill">{t('downloads.noSeedPill')}</span>}
      </div>

      {!items.length && (
        <Empty
          icon={IconDownload}
          title={t('downloads.empty')}
          action={<button className="btn btn-primary" onClick={() => navigate('search')}><IconSearch />{t('library.findMovie')}</button>}
        />
      )}

      {items.map((it) => {
        const live = downloads[it.infoHash]
        const progress = live?.progress ?? (it.status === 'done' ? 1 : 0)
        const phase = live?.phase
        // Right click on a download
        const menu = (e) => {
          e.preventDefault()
          const tv = it.meta.mediaType === 'tv'
          openMenu(e, [
            { title: it.meta.title },
            live && phase !== 'seeding' && { label: t('downloads.pause'), icon: IconPause, onSelect: () => run(() => api.downloads.pause(it.infoHash)) },
            !live && it.status !== 'done' && !inParty(it) && { label: t('downloads.resume'), icon: IconPlay, onSelect: () => run(() => api.downloads.resume(it.infoHash)) },
            phase === 'seeding' && { label: t('downloads.stopSeeding'), icon: IconPause, onSelect: () => run(() => api.downloads.pause(it.infoHash)) },
            { label: t('library.showInFolder'), icon: IconFolder, onSelect: () => api.library.reveal(it.infoHash) },
            it.meta.tmdbId && { label: t('library.details'), icon: IconFilm, onSelect: () => navigate(tv ? 'show' : 'movie', { id: it.meta.tmdbId, from: 'downloads' }) },
            it.release?.name && { label: t('menu.copyName'), icon: IconCopy, onSelect: () => copyText(it.release.name) },
            '-',
            it.status !== 'done' && !inParty(it) && { label: t('downloads.cancel'), icon: IconTrash, danger: true, onSelect: () => run(() => api.downloads.remove(it.infoHash, true)) }
          ])
        }
        return (
          <div key={it.infoHash} className="dl" onContextMenu={menu}>
            <div className="thumb">{it.meta.posterPath && <img src={img(it.meta.posterPath, 'w185')} alt="" />}</div>
            <div style={{ minWidth: 0 }}>
              <div className="row" style={{ marginBottom: 8 }}>
                <span className="dl-title">
                  {it.meta.title}
                  {it.want && <span className="muted"> {it.want.episode ? epLabel(it.want.season, it.want.episode) : t('show.seasonN', { n: it.want.season })}</span>}
                </span>
                {it.meta.year && <span className="muted">{it.meta.year}</span>}
                {inParty(it) && <span className="pill accent">{t('nav.party')}</span>}
                {!live && it.status !== 'done' && !inParty(it) && <span className={'pill ' + (it.status === 'error' ? 'err' : 'warn')}>{t('status.' + it.status)}</span>}
                {phase === 'seeding' && <span className="pill ok">{t('downloads.seeding')}</span>}
              </div>
              <Progress value={progress} ok={progress >= 1} indeterminate={phase === 'metadata'} />
              <div className="dl-stats">
                {phase === 'metadata' && <span>{t('downloads.findingPeers')}</span>}
                {live && phase !== 'metadata' && (
                  <>
                    <span><b>{fmtPercent(progress, 1)}</b></span>
                    <span>{fmtBytes(live.downloaded)} / {fmtBytes(live.length)}</span>
                    <span>↓ {fmtSpeed(live.speed)}</span>
                    <span>↑ {fmtSpeed(live.uploadSpeed)}</span>
                    <span>{t('downloads.peers', { count: live.peers })}</span>
                    {phase === 'downloading' && <span>{t('downloads.eta', { eta: fmtEta(live.eta) })}</span>}
                  </>
                )}
                {it.status === 'error' && <span className="dead">{it.error}</span>}
                {it.release?.name && <span className="faint" style={{ wordBreak: 'break-all' }}>{it.release.name}</span>}
              </div>
            </div>
            <div className="row">
              {live && phase !== 'seeding' && (
                <button className="btn btn-icon" title={t('downloads.pause')} onClick={() => run(() => api.downloads.pause(it.infoHash))}><IconPause /></button>
              )}
              {!live && it.status !== 'done' && !inParty(it) && (
                <button className="btn btn-icon" title={t('downloads.resume')} onClick={() => run(() => api.downloads.resume(it.infoHash))}><IconPlay /></button>
              )}
              {phase === 'seeding' && (
                <button className="btn btn-sm" title={t('downloads.stopSeeding')} onClick={() => run(() => api.downloads.pause(it.infoHash))}>{t('downloads.stop')}</button>
              )}
              {it.status !== 'done' && !inParty(it) && (
                <button className="btn btn-icon btn-danger" title={t('downloads.cancel')} onClick={() => run(() => api.downloads.remove(it.infoHash, true))}><IconTrash /></button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
