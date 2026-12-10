/**
 * @file Movie posters and horizontal rows of posters.
 */

import { useRef } from 'react'
import { img } from '../lib/format.js'
import { IconBack, IconNext } from './Icons.jsx'
import { useT } from '../lib/store.jsx'

/**
 * Moves the light that falls on a poster under the pointer.
 *
 * @param {import('react').MouseEvent<HTMLElement>} e Pointer move on the poster.
 */
function spotlight (e) {
  const r = e.currentTarget.getBoundingClientRect()
  e.currentTarget.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
  e.currentTarget.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
}

/**
 * Clickable movie poster.
 *
 * @param {object} props
 * @param {object} props.movie Movie (`title`, `year`, `posterPath`, `rating`).
 * @param {() => void} [props.onClick] Called on click.
 * @param {import('react').ReactNode} [props.badge] Badge in the corner.
 * @param {import('react').ReactNode} [props.footer] Content under the poster (e.g. a progress bar).
 * @param {string} [props.sub] Text under the title (the year by default).
 */
export function Poster ({ movie, onClick, badge, footer, sub }) {
  const t = useT()
  const src = img(movie.posterPath)
  return (
    <button className="poster" onClick={onClick} title={movie.title} onMouseMove={spotlight}>
      <div className="img">
        {src ? <img src={src} alt="" loading="lazy" /> : <div className="noimg">{movie.title}</div>}
        {movie.rating ? <span className="rating">★ {movie.rating.toFixed(1)}</span> : null}
        {badge
          ? <span className="badge">{badge}</span>
          : movie.mediaType === 'tv' && <span className="badge"><span className="pill">{t('show.badge')}</span></span>}
        {footer && <div className="overlay-bar">{footer}</div>}
      </div>
      <div className="p-title">{movie.title}</div>
      <div className="p-sub">{sub ?? movie.year ?? ''}</div>
    </button>
  )
}

/**
 * Horizontal row of posters, with scroll buttons.
 *
 * @param {object} props
 * @param {string} props.title Row title.
 * @param {object[]} props.items Movies.
 * @param {(movie: object) => void} props.onOpen Called when a poster is clicked.
 */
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
