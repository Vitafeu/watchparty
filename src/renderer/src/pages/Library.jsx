/**
 * @file Library page: downloaded movies, disk usage, and the details of each movie.
 */

import { useEffect, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtPercent } from '../lib/format.js'
import { Poster } from '../components/Poster.jsx'
import { ReleaseTags } from '../components/ReleaseList.jsx'
import { Empty, Modal, Progress, Tabs } from '../components/ui.jsx'
import { IconPlay, IconUsers, IconFolder, IconTrash, IconLibrary, IconSearch, IconFilm } from '../components/Icons.jsx'

/**
 * Space used by the movies and free space on the drive of the movies folder.
 *
 * @param {object} props
 * @param {{ used: number, free: number, total: number, drive: string|null }|null} props.disk Disk usage, or null while loading.
 */
function StorageCard ({ disk }) {
  const { t } = useStore()
  if (!disk) return null
  const { used, free, total, drive } = disk
  const others = total ? Math.max(0, total - free - used) : 0
  // At least 3 px so that the movies stay visible on a large drive
  const pct = (n) => (total ? `max(${n > 0 ? 3 : 0}px, ${(n / total) * 100}%)` : '0%')
  return (
    <div className="card storage">
      <div className="storage-head">
        <div>
          <div className="storage-big">{fmtBytes(used)}</div>
          <div className="muted small">{t('library.usedByMovies')}</div>
        </div>
        {total > 0 && (
          <div style={{ textAlign: 'right' }}>
            <div className="storage-big">{fmtBytes(free)}</div>
            <div className="muted small">{drive ? t('library.freeOn', { drive, total: fmtBytes(total) }) : t('library.freeDisk', { total: fmtBytes(total) })}</div>
          </div>
        )}
      </div>
      {total > 0 && (
        <>
          <div className="storage-bar" role="img" aria-label={t('library.diskUsage')}>
            <i className="s-movies" style={{ width: pct(used) }} />
            <i className="s-other" style={{ width: pct(others) }} />
          </div>
          <div className="storage-legend small muted">
            <span><i className="s-movies" />{t('library.legendMovies')}</span>
            <span><i className="s-other" />{t('library.legendOther')}</span>
            <span><i className="s-free" />{t('library.legendFree')}</span>
          </div>
        </>
      )}
    </div>
  )
}

/**
 * Details of a library movie: play, start a watch party, show in folder, remove.
 *
 * @param {object} props
 * @param {object} props.item Library item.
 * @param {() => void} props.onClose Closes the dialog.
 */
function ItemModal ({ item, onClose }) {
  const { api, t } = useStore()
  const { navigate } = useRouter()
  const [run, busy] = useAction()
  const [confirm, setConfirm] = useState(false)
  const ready = item.status === 'done' && item.available

  if (confirm) {
    return (
      <Modal
        title={t('library.deleteTitle', { title: item.meta.title })}
        onClose={() => setConfirm(false)}
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => setConfirm(false)}>{t('common.cancel')}</button>
            <button className="btn" disabled={busy} onClick={() => run(async () => { await api.library.remove(item.infoHash, false); onClose() })}>{t('library.removeOnly')}</button>
            <button className="btn btn-danger" disabled={busy} onClick={() => run(async () => { await api.library.remove(item.infoHash, true); onClose() }, t('library.deleted'))}>{t('library.deleteFiles')}</button>
          </>
        }
      >
        <p className="muted">{t('library.deleteHelp', { size: fmtBytes(item.diskSize) })}</p>
      </Modal>
    )
  }

  return (
    <Modal onClose={onClose}>
      <div className="film-card" style={{ gridTemplateColumns: '110px 1fr' }}>
        <div className="thumb">{item.meta.posterPath && <img src={img(item.meta.posterPath)} alt="" />}</div>
        <div>
          <h3>{item.meta.title}</h3>
          <div className="muted small" style={{ marginTop: 4 }}>
            {[item.meta.year, t('library.onDisk', { size: fmtBytes(item.diskSize) }), item.release?.sourceName].filter(Boolean).join(' · ')}
          </div>
          <ReleaseTags parsed={item.release?.parsed} />
          {item.status === 'error' && <div className="alert" style={{ marginTop: 10 }}>{item.error}</div>}
          {item.status === 'done' && !item.available && <div className="alert warn" style={{ marginTop: 10 }}>{t('library.fileMissing')}</div>}
        </div>
      </div>
      {item.release?.name && <div className="small faint mono" style={{ wordBreak: 'break-all' }}>{item.release.name}</div>}
      <div className="row wrap">
        <button className="btn btn-primary" disabled={!ready || busy} onClick={() => run(async () => { await api.library.play(item.infoHash); onClose() })}><IconPlay />{t('common.watch')}</button>
        <button className="btn" disabled={!ready || busy} onClick={() => run(async () => { await api.party.create({ from: { type: 'library', infoHash: item.infoHash } }); navigate('party') })}><IconUsers />{t('common.watchParty')}</button>
        <button className="btn btn-ghost" onClick={() => api.library.reveal(item.infoHash)}><IconFolder />{t('common.folder')}</button>
        {item.meta.tmdbId && <button className="btn btn-ghost" onClick={() => { onClose(); navigate('movie', { id: item.meta.tmdbId, from: 'library' }) }}><IconFilm />{t('library.details')}</button>}
        <span className="grow" />
        <button className="btn btn-danger btn-icon" title={t('common.delete')} onClick={() => setConfirm(true)}><IconTrash /></button>
      </div>
    </Modal>
  )
}

/**
 * Library page.
 *
 * @param {{ open?: string }} props Info hash of a movie to open right away.
 */
export default function Library ({ open }) {
  const { api, library, downloads, t } = useStore()
  const { navigate } = useRouter()
  const [filter, setFilter] = useState('all')
  const [openId, setOpenId] = useState(open ?? null)
  const [disk, setDisk] = useState(null)

  // Recompute the disk usage when the library changes (and during downloads)
  const busy = Object.keys(downloads).length > 0
  useEffect(() => {
    let alive = true
    const load = () => api.library.disk().then((d) => alive && setDisk(d)).catch(() => {})
    load()
    const timer = busy ? setInterval(load, 5000) : null
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [api, library, busy])

  const sizes = disk?.items ?? {}
  const items = library
    .filter((it) => filter === 'all' || (filter === 'ready' ? it.status === 'done' : it.status !== 'done'))
    .map((it) => ({ ...it, diskSize: sizes[it.infoHash] ?? 0 }))
  const current = items.find((it) => it.infoHash === openId)
  const readyCount = library.filter((i) => i.status === 'done').length

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('library.title')}</h1>
          <p className="page-sub">{t('library.readyCount', { count: readyCount })}</p>
        </div>
        <div className="row">
          <Tabs value={filter} onChange={setFilter} items={[['all', t('library.filterAll')], ['ready', t('library.filterReady')], ['pending', t('library.filterPending')]]} />
          <button className="btn btn-ghost" onClick={() => api.library.openFolder()}><IconFolder />{t('library.openFolder')}</button>
        </div>
      </div>

      {library.length > 0 && <StorageCard disk={disk} />}

      {items.length
        ? (
          <div className="poster-grid" style={{ marginTop: 24 }}>
            {items.map((it) => {
              const live = downloads[it.infoHash]
              const pending = it.status !== 'done'
              return (
                <Poster
                  key={it.infoHash}
                  movie={{ ...it.meta, id: it.infoHash, rating: null }}
                  onClick={() => setOpenId(it.infoHash)}
                  badge={
                    it.status === 'error' ? <span className="pill err">{t('status.error')}</span>
                      : it.status === 'paused' ? <span className="pill warn">{t('status.paused')}</span>
                        : it.status === 'done' && !it.available ? <span className="pill err">{t('status.missing')}</span>
                          : null
                  }
                  footer={pending && it.status !== 'error' ? <Progress value={live?.progress ?? 0} /> : null}
                  sub={pending
                    ? (live ? fmtPercent(live.progress) : t('status.waiting'))
                    : [it.meta.year, it.diskSize ? fmtBytes(it.diskSize) : null].filter(Boolean).join(' · ')}
                />
              )
            })}
          </div>
          )
        : (
          <Empty
            icon={IconLibrary}
            title={library.length ? t('library.emptyFilter') : t('library.empty')}
            action={!library.length && <button className="btn btn-primary" onClick={() => navigate('search')}><IconSearch />{t('library.findMovie')}</button>}
          >
            {!library.length && t('library.emptyHint')}
          </Empty>
          )}

      {current && <ItemModal item={current} onClose={() => setOpenId(null)} />}
    </div>
  )
}
