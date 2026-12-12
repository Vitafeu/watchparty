/**
 * @file Library page: downloaded movies and series, disk usage, and the details of each one.
 */

import { useEffect, useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtPercent, epLabel, fmtTime } from '../lib/format.js'
import { Poster } from '../components/Poster.jsx'
import { ReleaseTags } from '../components/ReleaseList.jsx'
import { Empty, Modal, Progress, Tabs } from '../components/ui.jsx'
import { IconPlay, IconPause, IconUsers, IconFolder, IconTrash, IconLibrary, IconSearch, IconFilm, IconRefresh, IconCheck } from '../components/Icons.jsx'
import { openMenu } from '../components/ContextMenu.jsx'
import { useMediaMenu, copyText, ResumeButtons } from '../lib/menus.jsx'
import { historyMap, watchState } from '../lib/watch.js'

/**
 * Space used by the movies and free space on the drive of the movies folder.
 *
 * @param {object} props
 * @param {{ used: number, free: number, total: number, drive: string|null }|null} props.disk Disk usage, or null while loading.
 * @param {() => void} props.onCleanup Opens the cleanup dialog.
 * @param {number} props.watchedSize Size of what was watched to the end (0 hides the cleanup line).
 */
function StorageCard ({ disk, onCleanup, watchedSize }) {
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
      {watchedSize > 0 && (
        <div className={'storage-clean' + (total && (free < 15e9 || free / total < 0.1) ? ' low' : '')}>
          <span>{total && (free < 15e9 || free / total < 0.1) ? t('cleanup.low', { size: fmtBytes(watchedSize) }) : t('cleanup.hint', { size: fmtBytes(watchedSize) })}</span>
          <button className="btn btn-sm" onClick={onCleanup}><IconTrash />{t('cleanup.open')}</button>
        </div>
      )}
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
 * Free space: lists what was watched to the end (movies, episodes) with its size, to delete
 * the files the user ticks. Nothing is deleted without the click on the button.
 *
 * @param {object} props
 * @param {object[]} props.items Library items (with `diskSize`).
 * @param {Map<string, object>} props.hmap Watch history (see historyMap).
 * @param {() => void} props.onClose Closes the dialog.
 */
function CleanupModal ({ items, hmap, onClose }) {
  const { api, downloads, party, toast, t } = useStore()
  const [run, busy] = useAction()
  const inUse = (ih) => !!downloads[ih] || party?.torrent?.infoHash === ih
  const rows = []
  for (const it of items) {
    if (it.status !== 'done' || inUse(it.infoHash)) continue
    if (it.meta.mediaType !== 'tv') {
      if (watchState(hmap, it.infoHash).watched && it.available) rows.push({ key: it.infoHash, it, ep: null, size: it.diskSize, label: it.meta.title })
      continue
    }
    for (const e of it.episodes) {
      if (!e.episode || !e.available) continue
      const ep = { season: e.season, episode: e.episode }
      if (watchState(hmap, it.infoHash, ep).watched) rows.push({ key: `${it.infoHash}:${e.season}:${e.episode}`, it, ep, size: e.fileSize ?? 0, label: `${it.meta.title} ${epLabel(e.season, e.episode)}` })
    }
  }
  const [picked, setPicked] = useState(() => new Set(rows.map((r) => r.key)))
  const total = rows.filter((r) => picked.has(r.key)).reduce((n, r) => n + r.size, 0)
  const toggle = (k) => setPicked((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n })

  const confirm = () =>
    run(async () => {
      // Grouped by download: whole movies, or a list of episodes
      const byHash = new Map()
      for (const r of rows) {
        if (!picked.has(r.key)) continue
        if (!r.ep) byHash.set(r.it.infoHash, { infoHash: r.it.infoHash })
        else {
          const g = byHash.get(r.it.infoHash) ?? { infoHash: r.it.infoHash, episodes: [] }
          g.episodes.push(r.ep)
          byHash.set(r.it.infoHash, g)
        }
      }
      const n = await api.library.cleanup([...byHash.values()])
      toast('ok', t('cleanup.done', { count: n, size: fmtBytes(total) }))
      onClose()
    })

  return (
    <Modal
      title={t('cleanup.title')}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-ghost" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn btn-danger" disabled={busy || !picked.size} onClick={confirm}><IconTrash />{t('cleanup.delete', { size: fmtBytes(total) })}</button>
        </>
      }
    >
      {rows.length
        ? (
          <>
            <p className="muted small">{t('cleanup.help')}</p>
            <div className="cleanup-list">
              {rows.map((r) => (
                <label key={r.key} className="cleanup-row">
                  <input type="checkbox" checked={picked.has(r.key)} onChange={() => toggle(r.key)} />
                  <span className="grow">{r.label}</span>
                  <span className="muted small">{fmtBytes(r.size)}</span>
                </label>
              ))}
            </div>
          </>
          )
        : <p className="muted">{t('cleanup.nothing')}</p>}
    </Modal>
  )
}

/**
 * Asks whether to remove a download from the library only, or with its files.
 *
 * @param {object} props
 * @param {object} props.item Library item (with `diskSize`).
 * @param {string} [props.title] Name shown in the question (the movie title by default).
 * @param {() => void} props.onClose Cancels.
 * @param {() => void} props.onDone Called once removed.
 */
function DeleteModal ({ item, title, onClose, onDone }) {
  const { api, t } = useStore()
  const [run, busy] = useAction()
  return (
    <Modal
      title={t('library.deleteTitle', { title: title ?? item.meta.title })}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-ghost" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" disabled={busy} onClick={() => run(async () => { await api.library.remove(item.infoHash, false); onDone() })}>{t('library.removeOnly')}</button>
          <button className="btn btn-danger" disabled={busy} onClick={() => run(async () => { await api.library.remove(item.infoHash, true); onDone() }, t('library.deleted'))}>{t('library.deleteFiles')}</button>
        </>
      }
    >
      <p className="muted">{t('library.deleteHelp', { size: fmtBytes(item.diskSize) })}</p>
    </Modal>
  )
}

// Search, filters and sort of the library, kept while moving between pages
const view = { query: '', kind: 'all', genre: '', seen: 'all', sort: 'added' }

/**
 * @param {object} entry Library entry (movie, or series with its downloads).
 * @param {Map<string, object>} hmap Watch history.
 * @returns {'watched'|'progress'|'unwatched'} Whether it was watched.
 */
function seenState (entry, hmap) {
  if (entry.kind === 'movie') {
    const ws = watchState(hmap, entry.item.infoHash)
    return ws.watched ? 'watched' : ws.ratio > 0 ? 'progress' : 'unwatched'
  }
  let total = 0
  let watched = 0
  let started = false
  for (const it of entry.items) {
    for (const e of it.episodes) {
      if (!e.episode) continue
      total++
      const ws = watchState(hmap, it.infoHash, e)
      if (ws.watched) watched++
      else if (ws.ratio > 0) started = true
    }
  }
  if (total && watched === total) return 'watched'
  return watched || started ? 'progress' : 'unwatched'
}

/**
 * Checks on disk every download of a series, to list the episodes that are already
 * complete (the rest of a season pack after Watch Together on one episode, say).
 *
 * @param {object} api Preload API.
 * @param {object[]} items Downloads of the series.
 * @returns {Promise<number>} Number of complete episodes found.
 */
async function verifyShow (api, items) {
  let found = 0
  for (const it of items) found += (await api.library.verify(it.infoHash)) ?? 0
  return found
}

/**
 * Episodes of a series in the library, by season, each with play and Watch Together
 * buttons; downloads (an episode or a season pack) can be removed one by one.
 *
 * @param {object} props
 * @param {{ meta: object, items: object[] }} props.show Series and its downloads.
 * @param {() => void} props.onClose Closes the dialog.
 */
function ShowModal ({ show, onClose }) {
  const { api, downloads, history, toast, t } = useStore()
  const hmap = historyMap(history)
  const { navigate } = useRouter()
  const [run, busy] = useAction()
  const [removing, setRemoving] = useState(null)
  const [verifying, setVerifying] = useState(false)
  const verify = () =>
    run(async () => {
      setVerifying(true)
      try {
        const n = await verifyShow(api, show.items)
        toast('ok', t('library.verifyFound', { count: n }))
      } finally {
        setVerifying(false)
      }
    })

  if (removing) return <DeleteModal item={removing} title={removing.label} onClose={() => setRemoving(null)} onDone={() => setRemoving(null)} />

  const party = (infoHash, want) => run(async () => { await api.party.create({ from: { type: 'library', infoHash, want } }); navigate('party') })
  const play = (infoHash, want) => run(async () => { await api.library.play(infoHash, want); onClose() })

  // One row per episode; a download whose files are not known yet shows as one pending row
  const rows = show.items.flatMap((it) => {
    const label = it.want?.episode ? epLabel(it.want.season, it.want.episode) : it.want ? t('show.seasonN', { n: it.want.season }) : it.meta.title
    const item = { ...it, label }
    if (!it.episodes.length) return [{ key: it.infoHash, item, season: it.want?.season ?? 0, episode: it.want?.episode ?? 0, ready: false }]
    return it.episodes.map((e) => ({ key: it.infoHash + e.season + '-' + e.episode, item, season: e.season ?? 0, episode: e.episode ?? 0, ep: e, ready: e.available }))
  }).sort((a, b) => a.season - b.season || a.episode - b.episode)
  const seasons = [...new Set(rows.map((r) => r.season))]
  /**
   * @param {number} n Season number.
   * @returns {object|null} Download holding the most episodes of that season (two at least).
   */
  const seasonItem = (n) => {
    let best = null
    let count = 1
    for (const it of show.items) {
      const c = it.episodes.filter((e) => e.season === n && e.episode).length
      if (c > count && it.status !== 'error') { best = it; count = c }
    }
    return best
  }

  return (
    <Modal onClose={onClose}>
      <div className="film-card" style={{ gridTemplateColumns: '110px 1fr' }}>
        <div className="thumb">{show.meta.posterPath && <img src={img(show.meta.posterPath)} alt="" />}</div>
        <div>
          <h3>{show.meta.title}</h3>
          <div className="muted small" style={{ marginTop: 4 }}>{t('show.episodesCount', { count: rows.length })}</div>
          <div className="row wrap" style={{ marginTop: 12 }}>
            {show.meta.tmdbId && <button className="btn btn-ghost btn-sm" onClick={() => { onClose(); navigate('show', { id: show.meta.tmdbId, from: 'library' }) }}><IconFilm />{t('library.details')}</button>}
            <button className="btn btn-ghost btn-sm" disabled={busy} title={t('library.verifyHint')} onClick={verify}>
              {verifying ? <span className="spinner" /> : <IconRefresh />}{verifying ? t('library.verifying') : t('library.verifyEpisodes')}
            </button>
          </div>
        </div>
      </div>
      <div className="ep-list">
        {seasons.map((n) => (
          <div key={n}>
            <div className="ep-season">
              <span>{n ? t('show.seasonN', { n }) : t('show.specials')}</span>
              {n > 0 && seasonItem(n) && (
                <button className="btn btn-ghost btn-sm" disabled={busy} title={t('show.seasonPartyHint')} onClick={() => party(seasonItem(n).infoHash, { season: n, episode: null })}>
                  <IconUsers />{t('show.seasonParty')}
                </button>
              )}
            </div>
            {rows.filter((r) => r.season === n).map((r) => {
              const live = downloads[r.item.infoHash]
              const want = { season: r.season, episode: r.episode }
              const pack = seasonItem(r.season)
              const ws = r.episode ? watchState(hmap, r.item.infoHash, want) : null
              // Right click on an episode
              const menu = (e) => {
                e.preventDefault()
                openMenu(e, [
                  { title: `${show.meta.title} ${r.episode ? epLabel(r.season, r.episode) : r.item.label}` },
                  { label: ws?.resume ? t('watch.resumeAt', { time: fmtTime(ws.resume) }) : t('common.watch'), icon: IconPlay, disabled: !r.ready, onSelect: () => play(r.item.infoHash, want) },
                  ws?.resume > 0 && { label: t('watch.fromStart'), disabled: !r.ready, onSelect: () => run(async () => { await api.library.play(r.item.infoHash, want, { fromStart: true }); onClose() }) },
                  r.episode > 0 && { label: ws?.watched ? t('watch.markUnwatched') : t('watch.markWatched'), icon: IconCheck, onSelect: () => api.history.mark(r.item.infoHash, want, !ws?.watched) },
                  { label: t('show.episodeParty'), icon: IconUsers, disabled: !r.ready, onSelect: () => party(r.item.infoHash, want) },
                  pack && r.season > 0 && { label: t('show.seasonParty'), icon: IconUsers, onSelect: () => party(pack.infoHash, { season: r.season, episode: null }) },
                  { label: t('library.showInFolder'), icon: IconFolder, onSelect: () => api.library.reveal(r.item.infoHash, r.episode ? want : null) },
                  '-',
                  { label: t('menu.copyName'), onSelect: () => copyText(r.ep?.fileName ?? r.item.label) },
                  '-',
                  { label: r.item.episodes.length > 1 ? t('show.deletePack', { count: r.item.episodes.length }) : t('common.delete'), icon: IconTrash, danger: true, onSelect: () => setRemoving(r.item) }
                ])
              }
              return (
                <div key={r.key} className="ep-row" onContextMenu={menu}>
                  <b className="ep-code">{r.episode ? epLabel(r.season, r.episode) : r.item.label}</b>
                  <span className="ep-mark" title={ws?.watched ? t('watch.watched') : undefined}>{ws?.watched && <IconCheck width={14} height={14} />}</span>
                  <span className="grow">
                    {r.ready
                      ? <span className="muted small">{fmtBytes(r.ep?.fileSize)}</span>
                      : r.item.status === 'error' ? <span className="small" style={{ color: 'var(--alarm)' }}>{r.item.error}</span>
                        : r.item.status === 'done' && r.ep?.complete !== false ? <span className="small" style={{ color: 'var(--alarm)' }}>{t('status.missing')}</span>
                          : <Progress value={live?.progress ?? 0} />}
                  </span>
                  <button className="btn btn-primary btn-sm" disabled={!r.ready || busy} onClick={() => play(r.item.infoHash, want)}><IconPlay />{ws?.resume ? fmtTime(ws.resume) : t('common.watch')}</button>
                  <button className="btn btn-sm" disabled={!r.ready || busy} title={t('show.episodeParty')} onClick={() => party(r.item.infoHash, want)}><IconUsers /></button>
                  <button className="btn btn-ghost btn-sm" title={t('common.folder')} onClick={() => api.library.reveal(r.item.infoHash, r.episode ? want : null)}><IconFolder /></button>
                  <button className="btn btn-danger btn-sm" title={r.item.episodes.length > 1 ? t('show.deletePack', { count: r.item.episodes.length }) : t('common.delete')} onClick={() => setRemoving(r.item)}><IconTrash /></button>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </Modal>
  )
}

/**
 * Details of a library movie: play, start Watch Together, show in folder, remove.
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

  if (confirm) return <DeleteModal item={item} onClose={() => setConfirm(false)} onDone={onClose} />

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
        <ResumeButtons ih={item.infoHash} disabled={!ready || busy} onPlay={(fromStart) => run(async () => { await api.library.play(item.infoHash, null, { fromStart }); onClose() })} />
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
  const { api, library, downloads, history, toast, t } = useStore()
  const { navigate } = useRouter()
  const mediaMenu = useMediaMenu()
  // (the search field and its filters, see `view`)
  const hmap = historyMap(history)
  const [cleaning, setCleaning] = useState(false)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState(view.query)
  const [kind, setKind] = useState(view.kind)
  const [genre, setGenre] = useState(view.genre)
  const [seen, setSeen] = useState(view.seen)
  const [sort, setSort] = useState(view.sort)
  useEffect(() => {
    Object.assign(view, { query, kind, genre, seen, sort })
  }, [query, kind, genre, seen, sort])
  const [openId, setOpenId] = useState(open ?? null)
  const [disk, setDisk] = useState(null)
  const [removing, setRemoving] = useState(null)
  const act = (fn) => Promise.resolve().then(fn).catch((e) => toast('error', e.message))
  const party = (infoHash) => act(async () => { await api.party.create({ from: { type: 'library', infoHash } }); navigate('party') })

  /**
   * @param {object} it Library movie.
   * @returns {Array} Items of its context menu.
   */
  const movieMenu = (it) => {
    const ready = it.status === 'done' && it.available
    const live = downloads[it.infoHash]
    const ws = watchState(hmap, it.infoHash)
    return mediaMenu(it.meta, {
      extra: [
        { label: ws.resume ? t('watch.resumeAt', { time: fmtTime(ws.resume) }) : t('common.watch'), icon: IconPlay, disabled: !ready, onSelect: () => act(() => api.library.play(it.infoHash)) },
        ws.resume > 0 && { label: t('watch.fromStart'), disabled: !ready, onSelect: () => act(() => api.library.play(it.infoHash, null, { fromStart: true })) },
        { label: ws.watched ? t('watch.markUnwatched') : t('watch.markWatched'), icon: IconCheck, onSelect: () => api.history.mark(it.infoHash, null, !ws.watched) },
        { label: t('common.watchParty'), icon: IconUsers, disabled: !ready, onSelect: () => party(it.infoHash) },
        { label: t('library.showInFolder'), icon: IconFolder, onSelect: () => api.library.reveal(it.infoHash) },
        it.meta.tmdbId && { label: t('library.details'), icon: IconFilm, onSelect: () => navigate('movie', { id: it.meta.tmdbId, from: 'library' }) },
        live && live.phase !== 'seeding' && { label: t('downloads.pause'), icon: IconPause, onSelect: () => act(() => api.downloads.pause(it.infoHash)) },
        !live && it.status !== 'done' && { label: t('downloads.resume'), icon: IconPlay, onSelect: () => act(() => api.downloads.resume(it.infoHash)) }
      ]
    }).concat(['-', { label: t('common.delete') + '…', icon: IconTrash, danger: true, onSelect: () => setRemoving(it) }])
  }

  /**
   * @param {{ key: string, meta: object, items: object[] }} group A series and its downloads.
   * @returns {Array} Items of its context menu.
   */
  const showMenu = (group) =>
    mediaMenu(group.meta, {
      open: () => setOpenId(group.key),
      extra: [
        group.meta.tmdbId && { label: t('library.details'), icon: IconFilm, onSelect: () => navigate('show', { id: group.meta.tmdbId, from: 'library' }) },
        {
          label: t('library.verifyEpisodes'),
          icon: IconRefresh,
          onSelect: () => act(async () => {
            toast('ok', t('library.verifying'))
            toast('ok', t('library.verifyFound', { count: await verifyShow(api, group.items) }))
          })
        }
      ]
    })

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
  // Series: one poster per show, gathering every downloaded episode and season
  const entries = []
  const shows = new Map()
  for (const it of items) {
    if (it.meta.mediaType !== 'tv') {
      entries.push({ kind: 'movie', key: it.infoHash, item: it })
      continue
    }
    const key = 'show:' + (it.meta.tmdbId ?? it.meta.title)
    let group = shows.get(key)
    if (!group) {
      group = { kind: 'show', key, meta: it.meta, items: [] }
      shows.set(key, group)
      entries.push(group)
    }
    group.items.push(it)
  }
  // Facts used by the filters and the sort
  for (const e of entries) {
    const its = e.kind === 'movie' ? [e.item] : e.items
    e.title = e.kind === 'movie' ? e.item.meta.title : e.meta.title
    e.year = (e.kind === 'movie' ? e.item.meta : e.meta).year ?? 0
    e.addedAt = Math.max(...its.map((it) => it.completedAt ?? it.addedAt ?? 0))
    e.size = its.reduce((n, it) => n + (it.diskSize || 0), 0)
    e.genres = [...new Set(its.flatMap((it) => it.meta.genres ?? []))]
    e.seen = seenState(e, hmap)
    e.lastPlayed = Math.max(0, ...history.filter((h) => its.some((it) => it.infoHash === h.ih)).map((h) => h.at))
    e.text = [e.title, ...its.map((it) => it.meta.originalTitle), ...its.map((it) => it.release?.name ?? '')].join(' ').toLowerCase()
  }
  const allGenres = [...new Set(entries.flatMap((e) => e.genres))].sort((a, b) => a.localeCompare(b))
  const q = query.trim().toLowerCase()
  const shown = entries
    .filter((e) => kind === 'all' || (kind === 'movies') === (e.kind === 'movie'))
    .filter((e) => !genre || e.genres.includes(genre))
    .filter((e) => seen === 'all' || e.seen === seen)
    .filter((e) => !q || q.split(/\s+/).every((w) => e.text.includes(w)) || String(e.year) === q)
    .sort({
      added: (a, b) => b.addedAt - a.addedAt,
      title: (a, b) => a.title.localeCompare(b.title),
      year: (a, b) => b.year - a.year || a.title.localeCompare(b.title),
      size: (a, b) => b.size - a.size,
      played: (a, b) => b.lastPlayed - a.lastPlayed || b.addedAt - a.addedAt
    }[sort] ?? (() => 0))
  const filtered = query || kind !== 'all' || genre || seen !== 'all'
  const resetView = () => { setQuery(''); setKind('all'); setGenre(''); setSeen('all') }

  const current = items.find((it) => it.infoHash === openId && it.meta.mediaType !== 'tv')
  // (an episode opened from elsewhere opens its series)
  const openTv = items.find((it) => it.infoHash === openId && it.meta.mediaType === 'tv')
  const currentShow = shows.get(openId) ?? (openTv ? shows.get('show:' + (openTv.meta.tmdbId ?? openTv.meta.title)) : null)
  const readyCount = library.filter((i) => i.status === 'done').length
  // Size of what was watched to the end, offered for deletion
  const allSized = library.map((it) => ({ ...it, diskSize: sizes[it.infoHash] ?? 0 }))
  const watchedSize = allSized.reduce((n, it) => {
    if (it.status !== 'done') return n
    if (it.meta.mediaType !== 'tv') return n + (watchState(hmap, it.infoHash).watched ? it.diskSize : 0)
    return n + it.episodes.filter((e) => e.episode && e.available && watchState(hmap, it.infoHash, e).watched).reduce((a, e) => a + (e.fileSize ?? 0), 0)
  }, 0)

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

      {library.length > 0 && <StorageCard disk={disk} watchedSize={watchedSize} onCleanup={() => setCleaning(true)} />}

      {library.length > 0 && (
        <div className="lib-tools">
          <div className="lib-search">
            <IconSearch />
            <input className="input" placeholder={t('library.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('library.searchPlaceholder')} />
          </div>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t('library.kind')}>
            <option value="all">{t('library.kindAll')}</option>
            <option value="movies">{t('picker.movies')}</option>
            <option value="shows">{t('picker.shows')}</option>
          </select>
          <select className="input" value={genre} onChange={(e) => setGenre(e.target.value)} aria-label={t('library.genre')} disabled={!allGenres.length}>
            <option value="">{t('library.genreAll')}</option>
            {allGenres.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <select className="input" value={seen} onChange={(e) => setSeen(e.target.value)} aria-label={t('library.seen')}>
            <option value="all">{t('library.seenAll')}</option>
            <option value="unwatched">{t('library.seenUnwatched')}</option>
            <option value="progress">{t('library.seenProgress')}</option>
            <option value="watched">{t('library.seenWatched')}</option>
          </select>
          <select className="input" value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t('library.sort')}>
            <option value="added">{t('library.sortAdded')}</option>
            <option value="played">{t('library.sortPlayed')}</option>
            <option value="title">{t('library.sortTitle')}</option>
            <option value="year">{t('library.sortYear')}</option>
            <option value="size">{t('library.sortSize')}</option>
          </select>
          {filtered && <span className="small muted">{t('library.shownCount', { count: shown.length })}</span>}
        </div>
      )}

      {items.length > 0 && !shown.length && (
        <Empty icon={IconSearch}>
          <p>{t('library.noMatch')}</p>
          <button className="btn btn-sm" onClick={resetView}>{t('library.clearFilters')}</button>
        </Empty>
      )}
      {items.length
        ? (
          <div className="poster-grid" style={{ marginTop: 20 }}>
            {shown.map((entry) => {
              if (entry.kind === 'show') {
                const count = entry.items.reduce((n, it) => n + Math.max(1, it.episodes.length), 0)
                const pending = entry.items.filter((it) => it.status !== 'done' && it.status !== 'error')
                const progress = pending.length ? pending.reduce((n, it) => n + (downloads[it.infoHash]?.progress ?? 0), 0) / pending.length : 0
                const size = entry.items.reduce((n, it) => n + it.diskSize, 0)
                return (
                  <Poster
                    key={entry.key}
                    movie={{ ...entry.meta, id: entry.key, rating: null }}
                    onClick={() => setOpenId(entry.key)}
                    menu={() => showMenu(entry)}
                    badge={<span className="pill">{t('show.episodesCount', { count })}</span>}
                    footer={pending.length ? <Progress value={progress} /> : null}
                    sub={pending.length ? fmtPercent(progress) : size ? fmtBytes(size) : null}
                  />
                )
              }
              const it = entry.item
              const live = downloads[it.infoHash]
              const pending = it.status !== 'done'
              const ws = watchState(hmap, it.infoHash)
              return (
                <Poster
                  key={it.infoHash}
                  movie={{ ...it.meta, id: it.infoHash, rating: null }}
                  onClick={() => setOpenId(it.infoHash)}
                  menu={() => movieMenu(it)}
                  badge={
                    it.status === 'error' ? <span className="pill err">{t('status.error')}</span>
                      : it.status === 'paused' ? <span className="pill warn">{t('status.paused')}</span>
                        : it.status === 'done' && !it.available ? <span className="pill err">{t('status.missing')}</span>
                          : ws.watched ? <span className="pill ok" title={t('watch.watched')}><IconCheck width={11} height={11} /></span>
                            : null
                  }
                  footer={pending && it.status !== 'error' ? <Progress value={live?.progress ?? 0} /> : !pending && !ws.watched && ws.ratio > 0 ? <Progress value={ws.ratio} /> : null}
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
      {currentShow && <ShowModal show={currentShow} onClose={() => setOpenId(null)} />}
      {cleaning && <CleanupModal items={allSized} hmap={hmap} onClose={() => setCleaning(false)} />}
      {removing && <DeleteModal item={removing} onClose={() => setRemoving(null)} onDone={() => setRemoving(null)} />}
    </div>
  )
}
