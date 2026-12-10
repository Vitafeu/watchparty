import { useState } from 'react'
import { useStore, useAction } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img, fmtBytes } from '../lib/format.js'
import { Poster } from '../components/Poster.jsx'
import { ReleaseTags } from '../components/ReleaseList.jsx'
import { Empty, Modal, Progress, Tabs } from '../components/ui.jsx'
import { IconPlay, IconUsers, IconFolder, IconTrash, IconLibrary, IconSearch, IconFilm } from '../components/Icons.jsx'

function ItemModal ({ item, onClose }) {
  const { api } = useStore()
  const { navigate } = useRouter()
  const [run, busy] = useAction()
  const [confirm, setConfirm] = useState(false)
  const ready = item.status === 'done' && item.available

  if (confirm) {
    return (
      <Modal
        title={`Supprimer « ${item.meta.title} » ?`}
        onClose={() => setConfirm(false)}
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => setConfirm(false)}>Annuler</button>
            <button className="btn" disabled={busy} onClick={() => run(async () => { await api.library.remove(item.infoHash, false); onClose() })}>Retirer de la librairie</button>
            <button className="btn btn-danger" disabled={busy} onClick={() => run(async () => { await api.library.remove(item.infoHash, true); onClose() }, 'Film supprimé')}>Supprimer les fichiers</button>
          </>
        }
      >
        <p className="muted">« Retirer » garde les fichiers sur ton disque. « Supprimer les fichiers » les efface définitivement.</p>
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
            {[item.meta.year, fmtBytes(item.fileSize), item.release?.sourceName].filter(Boolean).join(' · ')}
          </div>
          <ReleaseTags parsed={item.release?.parsed} />
          {item.status === 'error' && <div className="alert" style={{ marginTop: 10 }}>{item.error}</div>}
          {item.status === 'done' && !item.available && <div className="alert warn" style={{ marginTop: 10 }}>Fichier introuvable : il a été déplacé ou supprimé.</div>}
        </div>
      </div>
      {item.release?.name && <div className="small faint mono" style={{ wordBreak: 'break-all' }}>{item.release.name}</div>}
      <div className="row wrap">
        <button className="btn btn-primary" disabled={!ready || busy} onClick={() => run(async () => { await api.library.play(item.infoHash); onClose() })}><IconPlay />Regarder</button>
        <button className="btn" disabled={!ready || busy} onClick={() => run(async () => { await api.party.create({ from: { type: 'library', infoHash: item.infoHash } }); navigate('party') })}><IconUsers />Watchparty</button>
        <button className="btn btn-ghost" onClick={() => api.library.reveal(item.infoHash)}><IconFolder />Dossier</button>
        {item.meta.tmdbId && <button className="btn btn-ghost" onClick={() => { onClose(); navigate('movie', { id: item.meta.tmdbId, from: 'library' }) }}><IconFilm />Fiche</button>}
        <span className="grow" />
        <button className="btn btn-danger btn-icon" title="Supprimer" onClick={() => setConfirm(true)}><IconTrash /></button>
      </div>
    </Modal>
  )
}

export default function Library ({ open }) {
  const { api, library, downloads } = useStore()
  const { navigate } = useRouter()
  const [filter, setFilter] = useState('all')
  const [openId, setOpenId] = useState(open ?? null)

  const items = library.filter((it) => filter === 'all' || (filter === 'ready' ? it.status === 'done' : it.status !== 'done'))
  const current = library.find((it) => it.infoHash === openId)

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Librairie</h1>
          <p className="page-sub">{library.filter((i) => i.status === 'done').length} film(s) prêts</p>
        </div>
        <div className="row">
          <Tabs value={filter} onChange={setFilter} items={[['all', 'Tous'], ['ready', 'Prêts'], ['pending', 'En cours']]} />
          <button className="btn btn-ghost" onClick={() => api.library.openFolder()}><IconFolder />Ouvrir le dossier</button>
        </div>
      </div>

      {items.length
        ? (
          <div className="poster-grid">
            {items.map((it) => {
              const live = downloads[it.infoHash]
              const pending = it.status !== 'done'
              return (
                <Poster
                  key={it.infoHash}
                  movie={{ ...it.meta, id: it.infoHash, rating: null }}
                  onClick={() => setOpenId(it.infoHash)}
                  badge={
                    it.status === 'error' ? <span className="pill err">Erreur</span>
                      : it.status === 'paused' ? <span className="pill warn">En pause</span>
                        : it.status === 'done' && !it.available ? <span className="pill err">Introuvable</span>
                          : null
                  }
                  footer={pending && it.status !== 'error' ? <Progress value={live?.progress ?? 0} /> : null}
                  sub={pending ? (live ? `${Math.round(live.progress * 100)} %` : 'En attente') : it.meta.year ?? ''}
                />
              )
            })}
          </div>
          )
        : (
          <Empty
            icon={IconLibrary}
            title={library.length ? 'Rien dans cette catégorie' : 'Ta librairie est vide'}
            action={!library.length && <button className="btn btn-primary" onClick={() => navigate('search')}><IconSearch />Trouver un film</button>}
          >
            {!library.length && 'Les films que tu télécharges, seul ou en watchparty, apparaissent ici avec leurs infos.'}
          </Empty>
          )}

      {current && <ItemModal item={current} onClose={() => setOpenId(null)} />}
    </div>
  )
}
