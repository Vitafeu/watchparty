/**
 * @file Watching alone: resume where the movie was left, and play the next episode of a
 * series after a short countdown.
 */

import { t } from '../i18n.js'

const NEXT_DELAY = 10 // s of countdown before the next episode

/**
 * @param {number} season Season.
 * @param {number} episode Episode.
 * @returns {string} `S01E02`.
 */
const epCode = (season, episode) => 'S' + String(season).padStart(2, '0') + 'E' + String(episode).padStart(2, '0')

/** Solo playback of the library. */
export class SoloPlayback {
  /**
   * @param {{ player: object, library: object, history: object, overlay: object, inParty: () => boolean }} deps Services;
   *   `inParty` tells whether a Watch Together room drives the player instead.
   */
  constructor ({ player, library, history, overlay, inParty }) {
    this.player = player
    this.library = library
    this.history = history
    this.overlay = overlay
    this.inParty = inParty
    this.current = null // { ih, ep }
    this.next = null // { target, until }
    this.timer = null

    player.on('ended', (ended) => {
      if (!this.current || this.inParty()) return
      if (!ended) return this.cancel()
      const n = this.current.ep && this.library.nextEpisode(this.current.ih, this.current.ep)
      if (n) this.#countdown(n)
    })
    player.on('key', (name) => {
      if (name === 'next-cancel' && this.next) this.cancel()
    })
    player.on('close', () => {
      this.cancel()
      this.current = null
    })
  }

  /**
   * Opens a movie or an episode of the library.
   *
   * @param {string} ih Info hash.
   * @param {{ season: number, episode: number }|null} ep Episode of a series.
   * @param {{ resume?: boolean }} [opts] `resume`: start where it was left (default), else from the beginning.
   * @throws {Error} If the file is missing.
   */
  async play (ih, ep, { resume = true } = {}) {
    const p = this.library.videoPath(ih, ep)
    if (!p) throw new Error(t('err.fileMissing'))
    const name = this.library.get(ih)?.meta?.title ?? ''
    this.cancel()
    await this.player.open(p, {
      title: ep ? `${name} ${epCode(ep.season, ep.episode)}` : name,
      start: resume ? this.history.resumeAt(ih, ep) : 0
    })
    this.history.begin(ih, ep)
    this.library.markPlayed(ih)
    this.current = { ih, ep }
  }

  /**
   * Counts down to the next episode, shown over the video.
   *
   * @param {{ infoHash: string, season: number, episode: number }} n Next episode.
   */
  #countdown (n) {
    this.cancel()
    this.next = { target: n, until: Date.now() + NEXT_DELAY * 1000 }
    const label = epCode(n.season, n.episode)
    const tick = () => {
      const left = Math.ceil((this.next.until - Date.now()) / 1000)
      if (left > 0) return this.overlay.setBanner(t('party.nextIn', { label, sec: left }) + '  ·  ' + t('party.nextCancelKey'))
      const target = this.next.target
      this.cancel()
      this.play(target.infoHash, { season: target.season, episode: target.episode }, { resume: false })
        .then(() => this.player.setPause(false))
        .catch(() => {})
    }
    tick()
    this.timer = setInterval(tick, 1000)
  }

  /** Stops the countdown. */
  cancel () {
    clearInterval(this.timer)
    this.timer = null
    if (this.next) this.overlay.setBanner(null)
    this.next = null
  }
}
