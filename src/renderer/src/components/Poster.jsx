import { useRef } from 'react'
import { img } from '../lib/format.js'
import { IconBack, IconNext } from './Icons.jsx'
import { useT } from '../lib/store.jsx'

export function Poster ({ movie, onClick, badge, footer, sub }) {
  const src = img(movie.posterPath)
  return (
    <button className="poster" onClick={onClick} title={movie.title}>
      <div className="img">
        {src ? <img src={src} alt="" loading="lazy" /> : <div className="noimg">{movie.title}</div>}
        {movie.rating ? <span className="rating">★ {movie.rating.toFixed(1)}</span> : null}
        {badge && <span className="badge">{badge}</span>}
        {footer && <div className="overlay-bar">{footer}</div>}
      </div>
      <div className="p-title">{movie.title}</div>
      <div className="p-sub">{sub ?? movie.year ?? ''}</div>
    </button>
  )
}

/** Rangée horizontale d'affiches */
export function PosterRow ({ title, items, onOpen }) {
  const t = useT()
  const track = useRef(null)
  const scroll = (dir) => track.current?.scrollBy({ left: dir * track.current.clientWidth * 0.85, behavior: 'smooth' })
  if (!items?.length) return null
  return (
    <section className="section">
      <h2 className="section-title">{title}</h2>
      <div className="rowx">
        <button className="rowx-nav l" onClick={() => scroll(-1)} aria-label={t('common.previous')}><IconBack /></button>
        <div className="rowx-track" ref={track}>
          {items.map((m) => <Poster key={m.id} movie={m} onClick={() => onOpen(m)} />)}
        </div>
        <button className="rowx-nav r" onClick={() => scroll(1)} aria-label={t('common.next')}><IconNext /></button>
      </div>
    </section>
  )
}
