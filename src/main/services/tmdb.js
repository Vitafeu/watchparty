/**
 * @file Movie catalog from TMDB (posters, overviews, popular movies, search).
 *
 * The key is provided by the user in the settings. Both the API key (v3) and the
 * read access token (v4, starts with "eyJ") are accepted.
 */

import { fetchJson } from './http.js'
import { t } from '../i18n.js'

const BASE = 'https://api.themoviedb.org/3'
const TTL = 10 * 60 * 1000
const PATH_RE = /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/

/**
 * @param {*} p Image path from TMDB.
 * @returns {string|null} The path if it looks like a TMDB image file, otherwise null.
 */
const safePath = (p) => (typeof p === 'string' && PATH_RE.test(p) ? p : null)

/**
 * @param {*} d Date such as `2024-05-17`.
 * @returns {number|null} Year, or null.
 */
/**
 * Other titles of a movie or series (other countries, former titles, "House M.D."…),
 * used to recognize its releases.
 *
 * @param {*} list `alternative_titles` of TMDB (`titles` for a movie, `results` for a series).
 * @returns {string[]} Unique titles, at most 40.
 */
export function aliasesOf (list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const x of list) {
    const title = typeof x?.title === 'string' ? x.title.trim().slice(0, 200) : ''
    const key = title.toLowerCase()
    if (!title || seen.has(key)) continue
    seen.add(key)
    out.push(title)
    if (out.length >= 40) break
  }
  return out
}

const yearOf = (d) => (typeof d === 'string' && /^\d{4}/.test(d) ? parseInt(d.slice(0, 4), 10) : null)

/**
 * Converts a TMDB movie or series into the format used by the app.
 *
 * @param {object} m Movie or series as returned by the TMDB API.
 * @param {'movie'|'tv'} [type] Kind; read from `media_type` (multi search) when not given.
 * @returns {{ id: number, mediaType: 'movie'|'tv', title: string, originalTitle: string, year: number|null, overview: string, posterPath: string|null, backdropPath: string|null, rating: number|null, votes: number }} Movie or series.
 */
export function mapMovie (m, type) {
  return {
    id: m.id,
    mediaType: type ?? (m.media_type === 'tv' ? 'tv' : 'movie'),
    title: m.title ?? m.name ?? '',
    originalTitle: m.original_title ?? m.original_name ?? '',
    year: yearOf(m.release_date ?? m.first_air_date),
    overview: m.overview ?? '',
    posterPath: safePath(m.poster_path),
    backdropPath: safePath(m.backdrop_path),
    rating: typeof m.vote_average === 'number' ? Math.round(m.vote_average * 10) / 10 : null,
    votes: m.vote_count ?? 0
  }
}

/** TMDB client with a small in-memory cache (10 minutes, 300 entries). */
export class Tmdb {
  /**
   * @param {import('./settings.js').Settings} settings Settings holding the key and the language.
   */
  constructor (settings) {
    this.settings = settings
    this.cache = new Map()
  }

  /** @returns {boolean} True if a TMDB key is configured. */
  get enabled () {
    return !!this.settings.get().tmdb.apiKey
  }

  /**
   * Calls the TMDB API, using the cache when possible.
   *
   * @param {string} path API path, e.g. `/movie/popular`.
   * @param {Record<string, string|number>} [params] Query parameters.
   * @returns {Promise<object>} JSON response.
   * @throws {Error} If no key is configured or TMDB rejects it.
   */
  async #get (path, params = {}) {
    const { apiKey, language } = this.settings.get().tmdb
    if (!apiKey) throw new Error(t('err.tmdbMissing'))
    const u = new URL(BASE + path)
    u.searchParams.set('language', language)
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v))
    const headers = {}
    if (apiKey.startsWith('eyJ')) headers.Authorization = `Bearer ${apiKey}`
    else u.searchParams.set('api_key', apiKey)

    const key = u.href
    const hit = this.cache.get(key)
    if (hit && Date.now() - hit.at < TTL) return hit.data
    try {
      const data = await fetchJson(u.href, { headers, timeout: 12000 })
      this.cache.set(key, { at: Date.now(), data })
      if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value)
      return data
    } catch (e) {
      if (/HTTP 401/.test(e.message)) throw new Error(t('err.tmdbRejected'))
      throw e
    }
  }

  /** Empties the cache (after a change of key or language). */
  clearCache () {
    this.cache.clear()
  }

  /**
   * Checks a key without saving it.
   *
   * @param {string} apiKey Key to test.
   * @returns {Promise<true>} Resolves if TMDB accepts the key.
   * @throws {Error} If TMDB rejects it.
   */
  async test (apiKey) {
    const saved = this.settings.get().tmdb.apiKey
    this.settings.get().tmdb.apiKey = apiKey
    try {
      await this.#get('/configuration')
      return true
    } finally {
      this.settings.get().tmdb.apiKey = saved
      this.cache.clear()
    }
  }

  /**
   * Rows of the home page. Rows that fail or are empty are left out.
   *
   * @returns {Promise<Array<{ id: string, title: string, items: object[] }>>} Rows of movies and series with a poster.
   */
  async home () {
    const rows = [
      ['trending', 'Trending this week', '/trending/movie/week', 'movie'],
      ['tvTrending', 'Series of the week', '/trending/tv/week', 'tv'],
      ['now', 'Now in theaters', '/movie/now_playing', 'movie'],
      ['popular', 'Popular', '/movie/popular', 'movie'],
      ['tvPopular', 'Popular series', '/tv/popular', 'tv'],
      ['top', 'Top rated', '/movie/top_rated', 'movie']
    ]
    const out = await Promise.allSettled(rows.map(([, , p]) => this.#get(p)))
    return rows
      .map(([id, title, , type], i) => ({
        id,
        title,
        items: out[i].status === 'fulfilled' ? out[i].value.results.map((m) => mapMovie(m, type)).filter((m) => m.posterPath) : []
      }))
      .filter((r) => r.items.length)
  }

  /**
   * Searches movies and series by title.
   *
   * @param {string} query Text typed by the user.
   * @returns {Promise<object[]>} Movies and series (see {@link mapMovie}), people left out.
   */
  async search (query) {
    const q = String(query ?? '').trim().slice(0, 200)
    if (!q) return []
    const data = await this.#get('/search/multi', { query: q, include_adult: 'false' })
    return data.results.filter((m) => m.media_type === 'movie' || m.media_type === 'tv').map((m) => mapMovie(m))
  }

  /**
   * Full movie page: details, director, cast and recommendations.
   *
   * @param {number} id TMDB id.
   * @returns {Promise<object>} Movie with `aliases`, `imdbId`, `runtime`, `genres`, `tagline`, `director`, `cast`, `recommendations`.
   * @throws {Error} If the id is invalid.
   */
  async movie (id) {
    if (!Number.isInteger(id) || id <= 0) throw new Error(t('err.invalidMovie'))
    const m = await this.#get(`/movie/${id}`, { append_to_response: 'credits,recommendations,alternative_titles' })
    return {
      ...mapMovie(m),
      aliases: aliasesOf(m.alternative_titles?.titles),
      imdbId: typeof m.imdb_id === 'string' && /^tt\d+$/.test(m.imdb_id) ? m.imdb_id : null,
      runtime: m.runtime ?? null,
      genres: (m.genres ?? []).map((g) => g.name),
      tagline: m.tagline ?? '',
      director: (m.credits?.crew ?? []).find((c) => c.job === 'Director')?.name ?? null,
      cast: (m.credits?.cast ?? []).slice(0, 8).map((c) => ({ name: c.name, character: c.character, profilePath: safePath(c.profile_path) })),
      recommendations: (m.recommendations?.results ?? []).map(mapMovie).filter((x) => x.posterPath).slice(0, 12)
    }
  }

  /**
   * Full series page: details, creators, seasons, cast and recommendations.
   *
   * @param {number} id TMDB id of the series.
   * @returns {Promise<object>} Series with `aliases`, `imdbId`, `genres`, `tagline`, `creators`, `seasons`, `cast`, `recommendations`.
   * @throws {Error} If the id is invalid.
   */
  async show (id) {
    if (!Number.isInteger(id) || id <= 0) throw new Error(t('err.invalidMovie'))
    const m = await this.#get(`/tv/${id}`, { append_to_response: 'credits,recommendations,external_ids,alternative_titles' })
    const imdb = m.external_ids?.imdb_id
    return {
      ...mapMovie(m, 'tv'),
      aliases: aliasesOf(m.alternative_titles?.results),
      imdbId: typeof imdb === 'string' && /^tt\d+$/.test(imdb) ? imdb : null,
      runtime: Array.isArray(m.episode_run_time) && m.episode_run_time.length ? m.episode_run_time[0] : null,
      genres: (m.genres ?? []).map((g) => g.name),
      tagline: m.tagline ?? '',
      creators: (m.created_by ?? []).map((c) => c.name).slice(0, 3),
      status: m.status ?? null,
      // Specials (season 0) go last
      seasons: (m.seasons ?? [])
        .filter((x) => Number.isInteger(x.season_number) && x.episode_count > 0)
        .map((x) => ({ number: x.season_number, name: x.name ?? '', episodeCount: x.episode_count, airDate: x.air_date ?? null, posterPath: safePath(x.poster_path) }))
        .sort((a, b) => (a.number || 1000) - (b.number || 1000)),
      cast: (m.credits?.cast ?? []).slice(0, 8).map((c) => ({ name: c.name, character: c.character, profilePath: safePath(c.profile_path) })),
      recommendations: (m.recommendations?.results ?? []).map((x) => mapMovie(x, 'tv')).filter((x) => x.posterPath).slice(0, 12)
    }
  }

  /**
   * Last episode aired of a series (for "new episodes" of the series in My list).
   *
   * @param {number} id TMDB id of the series.
   * @returns {Promise<{ season: number, episode: number, name: string, airDate: string|null }|null>} Episode, or null.
   */
  async lastEpisode (id) {
    if (!Number.isInteger(id) || id <= 0) return null
    const m = await this.#get(`/tv/${id}`)
    const e = m.last_episode_to_air
    if (!e || !Number.isInteger(e.season_number) || !Number.isInteger(e.episode_number)) return null
    return { season: e.season_number, episode: e.episode_number, name: String(e.name ?? '').slice(0, 200), airDate: typeof e.air_date === 'string' ? e.air_date.slice(0, 10) : null }
  }

  /**
   * Episodes of one season.
   *
   * @param {number} id TMDB id of the series.
   * @param {number} season Season number (0 for specials).
   * @returns {Promise<Array<{ number: number, name: string, overview: string, airDate: string|null, stillPath: string|null, runtime: number|null }>>} Episodes.
   * @throws {Error} If an argument is invalid.
   */
  async season (id, season) {
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(season) || season < 0 || season > 200) throw new Error(t('err.invalidMovie'))
    const s = await this.#get(`/tv/${id}/season/${season}`)
    return (s.episodes ?? []).map((e) => ({
      number: e.episode_number,
      name: e.name ?? '',
      overview: e.overview ?? '',
      airDate: e.air_date ?? null,
      stillPath: safePath(e.still_path),
      runtime: e.runtime ?? null
    }))
  }
}
