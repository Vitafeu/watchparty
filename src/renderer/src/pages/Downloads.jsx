import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes, fmtSpeed, fmtEta } from '../lib/format.js'
import { Empty, Progress } from '../components/ui.jsx'
import { IconDownload, IconPause, IconPlay, IconTrash, IconSearch } from '../components/Icons.jsx'

const STATUS = { downloading: 'En cours', paused: 'En pause', error: 'Erreur' }

export default function Downloads () {
  const { api, library, downloads, settings, party } = useStore()
  const { navigate } = useRouter()
  const [run] = useAction()

  const items = library.filter((it) => it.status !== 'done' || downloads[it.infoHash])
  const inParty = (it) => party?.active && party.torrent?.infoHash === it.infoHash

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Téléchargements</h1>
          <p className="page-sub mono small">{settings.downloadDir}</p>
        </div>
        {!settings.prefs.seedAfterDownload && <span className="pill">Le partage s'arrête quand un film est terminé</span>}
      </div>

      {!items.length && (
        <Empty
          icon={IconDownload}
          title="Aucun téléchargement en cours"
          action={<button className="btn btn-primary" onClick={() => navigate('search')}><IconSearch />Trouver un film</button>}
        />
      )}

      {items.map((it) => {
        const live = downloads[it.infoHash]
        const progress = live?.progress ?? (it.status === 'done' ? 1 : 0)
        const phase = live?.phase
        return (
          <div key={it.infoHash} className="dl">
            <div className="thumb">{it.meta.posterPath && <img src={img(it.meta.posterPath, 'w185')} alt="" />}</div>
            <div style={{ minWidth: 0 }}>
              <div className="row" style={{ marginBottom: 8 }}>
                <span className="dl-title">{it.meta.title}</span>
                {it.meta.year && <span className="muted">{it.meta.year}</span>}
                {inParty(it) && <span className="pill accent">Watchparty</span>}
                {!live && it.status !== 'done' && !inParty(it) && <span className={'pill ' + (it.status === 'error' ? 'err' : 'warn')}>{STATUS[it.status]}</span>}
                {phase === 'seeding' && <span className="pill ok">Partage</span>}
              </div>
              <Progress value={progress} ok={progress >= 1} indeterminate={phase === 'metadata'} />
              <div className="dl-stats">
                {phase === 'metadata' && <span>Recherche des pairs…</span>}
                {live && phase !== 'metadata' && (
                  <>
                    <span><b>{(progress * 100).toFixed(1)} %</b></span>
                    <span>{fmtBytes(live.downloaded)} / {fmtBytes(live.length)}</span>
                    <span>↓ {fmtSpeed(live.speed)}</span>
                    <span>↑ {fmtSpeed(live.uploadSpeed)}</span>
                    <span>{live.peers} pairs</span>
                    {phase === 'downloading' && <span>Reste {fmtEta(live.eta)}</span>}
                  </>
                )}
                {it.status === 'error' && <span className="dead">{it.error}</span>}
                {it.release?.name && <span className="faint" style={{ wordBreak: 'break-all' }}>{it.release.name}</span>}
              </div>
            </div>
            <div className="row">
              {live && phase !== 'seeding' && (
                <button className="btn btn-icon" title="Pause" onClick={() => run(() => api.downloads.pause(it.infoHash))}><IconPause /></button>
              )}
              {!live && it.status !== 'done' && !inParty(it) && (
                <button className="btn btn-icon" title="Reprendre" onClick={() => run(() => api.downloads.resume(it.infoHash))}><IconPlay /></button>
              )}
              {phase === 'seeding' && (
                <button className="btn btn-sm" title="Arrêter le partage" onClick={() => run(() => api.downloads.pause(it.infoHash))}>Arrêter</button>
              )}
              {it.status !== 'done' && !inParty(it) && (
                <button className="btn btn-icon btn-danger" title="Annuler et supprimer" onClick={() => run(() => api.downloads.remove(it.infoHash, true))}><IconTrash /></button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
