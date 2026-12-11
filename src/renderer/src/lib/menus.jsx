/**
 * @file Context menu items shared by several pages (movies, series, favorites).
 */

import { useCallback } from 'react'
import { useStore } from './store.jsx'
import { IconHeart, IconCopy, IconExternal, IconPlay } from '../components/Icons.jsx'

/**
 * Copies a text to the clipboard.
 *
 * @param {string} text Text.
 * @returns {Promise<void>}
 */
export const copyText = (text) => navigator.clipboard.writeText(text).catch(() => {})

/**
 * @param {object} m Movie or series (TMDB fields, or the `meta` of a library item).
 * @returns {number|null} TMDB id.
 */
export const tmdbIdOf = (m) => (Number.isInteger(m?.tmdbId) ? m.tmdbId : Number.isInteger(m?.id) ? m.id : null)

/**
 * Favorites of the user.
 *
 * @returns {{ isFavorite: (m: object) => boolean, toggleFavorite: (m: object) => Promise<void> }}
 */
export function useFavorites () {
  const { api, settings, toast, t } = useStore()
  const list = settings?.favorites ?? []
  const isFavorite = useCallback(
    (m) => {
      const id = tmdbIdOf(m)
      const type = m?.mediaType === 'tv' ? 'tv' : 'movie'
      return id !== null && list.some((f) => f.id === id && f.mediaType === type)
    },
    [list]
  )
  const toggleFavorite = useCallback(
    async (m) => {
      const id = tmdbIdOf(m)
      if (id === null) return
      const was = isFavorite(m)
      try {
        await api.favorites.toggle({ ...m, id })
        toast('ok', t(was ? 'fav.removed' : 'fav.added', { title: m.title }))
      } catch (e) {
        toast('error', e.message)
      }
    },
    [api, isFavorite, toast, t]
  )
  return { isFavorite, toggleFavorite }
}

/**
 * Items for a movie or series: open, favorite, copy the title, TMDB page.
 *
 * @returns {(m: object, opts?: { open?: () => void, extra?: Array }) => Array} Builder of items;
 *   `extra` goes after "Open".
 */
export function useMediaMenu () {
  const { api, t } = useStore()
  const { isFavorite, toggleFavorite } = useFavorites()
  return useCallback(
    (m, { open, extra = [] } = {}) => {
      const id = tmdbIdOf(m)
      const fav = isFavorite(m)
      const type = m.mediaType === 'tv' ? 'tv' : 'movie'
      return [
        open && { label: type === 'tv' ? t('menu.openShow') : t('menu.openMovie'), icon: IconPlay, onSelect: open },
        ...extra,
        '-',
        id !== null && { label: t(fav ? 'fav.remove' : 'fav.add'), icon: IconHeart, checked: false, onSelect: () => toggleFavorite(m) },
        { label: t('menu.copyTitle'), icon: IconCopy, onSelect: () => copyText(m.title + (m.year ? ` (${m.year})` : '')) },
        id !== null && { label: t('menu.tmdb'), icon: IconExternal, onSelect: () => api.app.openExternal(`https://www.themoviedb.org/${type}/${id}`) }
      ]
    },
    [api, t, isFavorite, toggleFavorite]
  )
}

/**
 * Heart button that adds a movie or series to "My list", or takes it out.
 *
 * @param {{ item: object }} props Movie or series (TMDB fields).
 */
export function FavoriteButton ({ item }) {
  const { t } = useStore()
  const { isFavorite, toggleFavorite } = useFavorites()
  const on = isFavorite(item)
  return (
    <button
      type="button"
      className={'fav-btn' + (on ? ' on' : '')}
      aria-pressed={on}
      title={t(on ? 'fav.remove' : 'fav.add')}
      aria-label={t(on ? 'fav.remove' : 'fav.add')}
      onClick={() => toggleFavorite(item)}
    >
      <IconHeart width={18} height={18} />
    </button>
  )
}
