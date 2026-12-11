/**
 * @file Watch history: where each movie or episode was left, and what was watched to the end.
 *
 * Positions come from the player while it plays (solo or in Watch Together). They are kept
 * in `history.json`, next to the settings, so that a movie can be resumed later and the
 * home page can offer "Continue watching".
 */

import { app } from 'electron'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'

const HASH_RE = /^([0-9a-f]{40}|[0-9a-f]{64})$/
const MAX_ENTRIES = 2000
const SAVE_EVERY = 10_000 // ms between two saves while playing
const MIN_RESUME = 30 // s: below that, a movie starts from the beginning
const SETTLE_MS = 1500 // ms ignored after a file is loaded (the player still reports the old one)

/**
 * @param {number} pos Position in seconds.
 * @param {number} duration Duration in seconds.
 * @returns {boolean} True when the end is reached (credits included).
 */
const isEnd = (pos, duration) => duration > 0 && (pos / duration > 0.93 || duration - pos < 90)

/**
 * @param {string} ih Info hash.
 * @param {{ season: number, episode: number }|null} [ep] Episode of a series.
 * @returns {string} Key of an entry: the info hash, plus the episode code for a series.
 */
export const historyKey = (ih, ep) => (ep?.episode ? `${ih}:${ep.season}:${ep.episode}` : ih)

/**
 * Positions and finished movies, and the tracking of what the player is playing.
 *
 * @fires WatchHistory#change When an entry changes.
 */
export class WatchHistory extends EventEmitter {
  constructor () {
    super()
    this.file = path.join(app.getPath('userData'), 'history.json')
    this.entries = new Map() // key -> { ih, season, episode, pos, duration, watched, at }
    this.current = null // { key, ih, season, episode, since, pos, duration, savedAt }
    this.saveTimer = null
  }

  /** @returns {this} The instance, after reading the file. */
  load () {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      for (const e of raw.entries ?? []) {
        if (!HASH_RE.test(e.ih) || !Number.isFinite(e.at)) continue
        const ep = Number.isInteger(e.episode) ? { season: e.season, episode: e.episode } : null
        this.entries.set(historyKey(e.ih, ep), {
          ih: e.ih,
          season: ep ? e.season : null,
          episode: ep ? e.episode : null,
          pos: Number.isFinite(e.pos) ? Math.max(0, e.pos) : 0,
          duration: Number.isFinite(e.duration) ? Math.max(0, e.duration) : 0,
          watched: !!e.watched,
          at: e.at
        })
      }
    } catch (e) {
      if (e.code !== 'ENOENT') console.log('[history] cannot read:', e.message)
    }
    return this
  }

  /** Writes the file shortly (several changes are grouped) and emits `change`. */
  #saveSoon () {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.#save() }, 500)
    this.emit('change')
  }

  /** Writes any pending change now (before the app quits). */
  flush () {
    if (!this.saveTimer) return
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.#save()
  }

  /** Writes the file atomically, keeping the most recent entries. */
  #save () {
    const entries = [...this.entries.values()].sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES)
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ entries }))
      fs.renameSync(tmp, this.file)
    } catch (e) {
      console.log('[history] cannot save:', e.message)
    }
  }

  /**
   * @param {string} ih Info hash.
   * @param {{ season: number, episode: number }|null} [ep] Episode of a series.
   * @returns {object|null} Entry `{ pos, duration, watched, at }`, if any.
   */
  get (ih, ep = null) {
    return this.entries.get(historyKey(ih, ep)) ?? null
  }

  /**
   * @param {string} ih Info hash.
   * @param {{ season: number, episode: number }|null} [ep] Episode of a series.
   * @returns {number} Position to resume from, or 0 to start from the beginning.
   */
  resumeAt (ih, ep = null) {
    const e = this.get(ih, ep)
    if (!e || e.pos < MIN_RESUME || isEnd(e.pos, e.duration)) return 0
    return Math.floor(e.pos)
  }

  /** @returns {object[]} Every entry, most recent first (for the interface). */
  list () {
    return [...this.entries.values()].sort((a, b) => b.at - a.at)
  }

  /**
   * Marks a movie or an episode as watched (or not), from a menu.
   *
   * @param {string} ih Info hash.
   * @param {{ season: number, episode: number }|null} ep Episode of a series.
   * @param {boolean} watched New state.
   */
  mark (ih, ep, watched) {
    if (!HASH_RE.test(ih)) return
    const key = historyKey(ih, ep)
    const prev = this.entries.get(key)
    this.entries.set(key, {
      ih,
      season: ep?.episode ? ep.season : null,
      episode: ep?.episode ? ep.episode : null,
      pos: 0,
      duration: prev?.duration ?? 0,
      watched: !!watched,
      at: Date.now()
    })
    this.#saveSoon()
  }

  // ---------- Tracking of the player ----------

  /**
   * The player starts (or switches to) a movie or an episode.
   *
   * @param {string} ih Info hash.
   * @param {{ season: number, episode: number }|null} [ep] Episode of a series.
   */
  begin (ih, ep = null) {
    this.commit()
    if (!HASH_RE.test(ih)) return
    const e = ep?.episode ? { season: ep.season, episode: ep.episode } : null
    this.current = { key: historyKey(ih, e), ih, season: e?.season ?? null, episode: e?.episode ?? null, since: Date.now(), pos: 0, duration: 0, savedAt: 0 }
  }

  /**
   * State of the player (about 4 times per second).
   *
   * @param {{ pos: number, duration: number }} s Position and duration in seconds.
   */
  update (s) {
    const c = this.current
    if (!c || Date.now() - c.since < SETTLE_MS || !(s.duration > 0)) return
    c.pos = s.pos
    c.duration = s.duration
    if (Date.now() - c.savedAt > SAVE_EVERY) this.commit(false)
  }

  /**
   * Records the position of the current movie.
   *
   * @param {boolean} [end=true] True when the player closes or moves to another file.
   */
  commit (end = true) {
    const c = this.current
    if (!c) return
    if (end) this.current = null
    if (!(c.duration > 0)) return
    c.savedAt = Date.now()
    const prev = this.entries.get(c.key)
    const done = isEnd(c.pos, c.duration)
    this.entries.set(c.key, {
      ih: c.ih,
      season: c.season,
      episode: c.episode,
      // Finished: the next time starts from the beginning
      pos: done ? 0 : c.pos,
      duration: c.duration,
      watched: done || !!prev?.watched,
      at: Date.now()
    })
    this.#saveSoon()
  }
}
