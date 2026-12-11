/**
 * @file Movie posters and horizontal rows of posters.
 */

import { useEffect, useRef, useState } from 'react'
import { img } from '../lib/format.js'
import { IconBack, IconNext, IconHeart } from './Icons.jsx'
import { useT } from '../lib/store.jsx'
import { useMenu } from './ContextMenu.jsx'
import { useMediaMenu, useFavorites } from '../lib/menus.jsx'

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
 * @param {() => Array} [props.menu] Items of its context menu (by default: open, favorite,
 *   copy the title, TMDB page).
 */
export function Poster ({ movie, onClick, badge, footer, sub, menu }) {
  const t = useT()
  const mediaMenu = useMediaMenu()
  const { isFavorite } = useFavorites()
  const onContextMenu = useMenu(() => (menu ? menu() : mediaMenu(movie, { open: onClick })))
  const src = img(movie.posterPath)
  return (
    <button className="poster" onClick={onClick} title={movie.title} onMouseMove={spotlight} onContextMenu={onContextMenu}>
      <div className="img">
        {src ? <img src={src} alt="" loading="lazy" /> : <div className="noimg">{movie.title}</div>}
        {movie.rating ? <span className="rating">★ {movie.rating.toFixed(1)}</span> : null}
        {badge
          ? <span className="badge">{badge}</span>
          : movie.mediaType === 'tv' && <span className="badge"><span className="pill">{t('show.badge')}</span></span>}
        {isFavorite(movie) && <span className="fav-mark" title={t('fav.inList')}><IconHeart width={13} height={13} /></span>}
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
 * @param {(movie: object) => Array} [props.menuFor] Items of a poster's context menu (default ones otherwise).
 */
export function PosterRow ({ title, items, onOpen, menuFor }) {
  const t = useT()
  const track = useRef(null)
  // The arrows only show on the sides where there is more to see
  const [ends, setEnds] = useState({ l: false, r: false })
  const measure = () => {
    const el = track.current
    if (!el) return
    const l = el.scrollLeft > 4
    const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setEnds((e) => (e.l === l && e.r === r ? e : { l, r }))
  }
  useEffect(() => {
    const el = track.current
    if (!el) return
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [items?.length])
  const scroll = (dir) => track.current?.scrollBy({ left: dir * track.current.clientWidth * 0.85, behavior: 'smooth' })
  if (!items?.length) return null
  return (
    <section className="section">
      <h2 className="section-title">{title}</h2>
      <div className="rowx">
        {ends.l && <button className="rowx-nav l" onClick={() => scroll(-1)} aria-label={t('common.previous')}><IconBack /></button>}
        <div className="rowx-track" ref={track} onScroll={measure}>
          {items.map((m) => <Poster key={(m.mediaType ?? '') + m.id} movie={m} onClick={() => onOpen(m)} menu={menuFor ? () => menuFor(m) : undefined} />)}
        </div>
        {ends.r && <button className="rowx-nav r" onClick={() => scroll(1)} aria-label={t('common.next')}><IconNext /></button>}
      </div>
    </section>
  )
}
