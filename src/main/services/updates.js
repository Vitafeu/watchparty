/**
 * @file New episodes of the series in My list.
 *
 * Every few hours, the last aired episode of each favorite series is asked from TMDB; when
 * it is newer than the one seen last time, it is listed (home page) and announced.
 */

import { app } from 'electron'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'

const FIRST_CHECK = 20_000 // ms after startup
const EVERY = 6 * 60 * 60 * 1000 // ms between two checks
const MAX_ITEMS = 50

/**
 * @param {{ season: number, episode: number }} a Episode.
 * @param {{ season: number, episode: number }} b Episode.
 * @returns {boolean} True if `a` comes after `b`.
 */
const after = (a, b) => a.season > b.season || (a.season === b.season && a.episode > b.episode)

/**
 * Watches the favorite series for new episodes.
 *
 * @fires SeriesUpdates#change When the list of new episodes changes.
 * @fires SeriesUpdates#new With the new items, to announce them.
 */
export class SeriesUpdates extends EventEmitter {
  /**
   * @param {{ settings: object, tmdb: object }} deps Settings (favorites) and TMDB client.
   */
  constructor ({ settings, tmdb }) {
    super()
    this.settings = settings
    this.tmdb = tmdb
    this.file = path.join(app.getPath('userData'), 'updates.json')
    this.known = {} // tmdb id -> last episode seen { season, episode }
    this.items = [] // { id, title, posterPath, season, episode, name, airDate, at }
    this.timer = null
    this.running = false
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (raw.known && typeof raw.known === 'object') this.known = raw.known
      if (Array.isArray(raw.items)) this.items = raw.items.filter((x) => Number.isInteger(x?.id)).slice(0, MAX_ITEMS)
    } catch {}
  }

  /** Starts the regular checks. */
  start () {
    setTimeout(() => this.check(), FIRST_CHECK)
    this.timer = setInterval(() => this.check(), EVERY)
    // A series just added to My list is noted at once (no announcement for what already aired)
    let favs = this.#favoriteIds().join()
    this.settings.on('change', () => {
      const now = this.#favoriteIds().join()
      if (now !== favs) {
        favs = now
        this.check().catch(() => {})
      }
    })
  }

  /** @returns {number[]} TMDB ids of the series in My list. */
  #favoriteIds () {
    return (this.settings.get().favorites ?? []).filter((f) => f.mediaType === 'tv').map((f) => f.id)
  }

  /** @returns {object[]} New episodes, most recent first. */
  list () {
    return this.items
  }

  /**
   * Removes a series from the list of new episodes (once opened).
   *
   * @param {number} id TMDB id of the series.
   */
  dismiss (id) {
    const before = this.items.length
    this.items = this.items.filter((x) => x.id !== id)
    if (this.items.length !== before) this.#save()
  }

  /** Asks TMDB for the last episode of every favorite series. */
  async check () {
    if (this.running || !this.tmdb.enabled) return
    this.running = true
    const found = []
    try {
      const favs = (this.settings.get().favorites ?? []).filter((f) => f.mediaType === 'tv')
      for (const f of favs) {
        let last = null
        try {
          last = await this.tmdb.lastEpisode(f.id)
        } catch {
          continue
        }
        if (!last) continue
        const seen = this.known[f.id]
        this.known[f.id] = { season: last.season, episode: last.episode }
        if (!seen || !after(last, seen)) continue
        const item = { id: f.id, title: f.title, posterPath: f.posterPath, ...last, at: Date.now() }
        this.items = [item, ...this.items.filter((x) => x.id !== f.id)].slice(0, MAX_ITEMS)
        found.push(item)
      }
      // Series no longer in My list are forgotten
      const ids = new Set(favs.map((f) => String(f.id)))
      for (const k of Object.keys(this.known)) if (!ids.has(k)) delete this.known[k]
      this.items = this.items.filter((x) => ids.has(String(x.id)))
      this.#save()
      if (found.length) this.emit('new', found)
    } finally {
      this.running = false
    }
  }

  /** Writes the file and emits `change`. */
  #save () {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ known: this.known, items: this.items }))
      fs.renameSync(tmp, this.file)
    } catch (e) {
      console.log('[updates] cannot save:', e.message)
    }
    this.emit('change')
  }
}
