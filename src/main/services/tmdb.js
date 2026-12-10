// Catalogue de films via TMDB (affiches, résumés, populaires, recherche).
// La clé est fournie par l'utilisateur dans les réglages. Accepte la clé API (v3)
// ou le jeton de lecture (v4, commence par "eyJ").

import { fetchJson } from './http.js'

const BASE = 'https://api.themoviedb.org/3'
const TTL = 10 * 60 * 1000
const PATH_RE = /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/

const safePath = (p) => (typeof p === 'string' && PATH_RE.test(p) ? p : null)
const yearOf = (d) => (typeof d === 'string' && /^\d{4}/.test(d) ? parseInt(d.slice(0, 4), 10) : null)

export function mapMovie (m) {
  return {
    id: m.id,
    mediaType: 'movie',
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

export class Tmdb {
  constructor (settings) {
    this.settings = settings
    this.cache = new Map()
  }

  get enabled () {
    return !!this.settings.get().tmdb.apiKey
  }

  async #get (path, params = {}) {
    const { apiKey, language } = this.settings.get().tmdb
    if (!apiKey) throw new Error('Clé TMDB manquante : ajoute-la dans les options.')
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
      if (/HTTP 401/.test(e.message)) throw new Error('Clé TMDB refusée : vérifie-la dans les options.')
      throw e
    }
  }

  clearCache () {
    this.cache.clear()
  }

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

  /** Rangées de la page d'accueil */
  async home () {
    const rows = [
      ['trending', 'Tendances de la semaine', '/trending/movie/week'],
      ['now', 'Au cinéma en ce moment', '/movie/now_playing'],
      ['popular', 'Populaires', '/movie/popular'],
      ['top', 'Les mieux notés', '/movie/top_rated']
    ]
    const out = await Promise.allSettled(rows.map(([, , p]) => this.#get(p)))
    return rows
      .map(([id, title], i) => ({
        id,
        title,
        items: out[i].status === 'fulfilled' ? out[i].value.results.map(mapMovie).filter((m) => m.posterPath) : []
      }))
      .filter((r) => r.items.length)
  }

  async search (query) {
    const q = String(query ?? '').trim().slice(0, 200)
    if (!q) return []
    const data = await this.#get('/search/movie', { query: q, include_adult: 'false' })
    return data.results.map(mapMovie)
  }

  async movie (id) {
    if (!Number.isInteger(id) || id <= 0) throw new Error('Film invalide')
    const m = await this.#get(`/movie/${id}`, { append_to_response: 'credits,recommendations' })
    return {
      ...mapMovie(m),
      imdbId: typeof m.imdb_id === 'string' && /^tt\d+$/.test(m.imdb_id) ? m.imdb_id : null,
      runtime: m.runtime ?? null,
      genres: (m.genres ?? []).map((g) => g.name),
      tagline: m.tagline ?? '',
      director: (m.credits?.crew ?? []).find((c) => c.job === 'Director')?.name ?? null,
      cast: (m.credits?.cast ?? []).slice(0, 8).map((c) => ({ name: c.name, character: c.character, profilePath: safePath(c.profile_path) })),
      recommendations: (m.recommendations?.results ?? []).map(mapMovie).filter((x) => x.posterPath).slice(0, 12)
    }
  }
}
