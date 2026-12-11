/**
 * @file Reading the watch history in the interface: resume positions, watched marks and
 * "Continue watching".
 */

const MIN_RESUME = 30 // s, as in the main process

/**
 * @param {string} ih Info hash.
 * @param {{ season: number, episode: number }|null} [ep] Episode of a series.
 * @returns {string} Key of an entry (same as the main process).
 */
export const historyKey = (ih, ep) => (ep?.episode ? `${ih}:${ep.season}:${ep.episode}` : ih)

/**
 * @param {object[]} history Entries from the main process.
 * @returns {Map<string, object>} Entries by key.
 */
export function historyMap (history) {
  const m = new Map()
  for (const e of history) m.set(historyKey(e.ih, e.episode ? e : null), e)
  return m
}

/**
 * State of a movie or episode.
 *
 * @param {Map<string, object>} map See {@link historyMap}.
 * @param {string} ih Info hash.
 * @param {{ season: number, episode: number }|null} [ep] Episode of a series.
 * @returns {{ pos: number, duration: number, ratio: number, watched: boolean, resume: number }} `resume`
 *   is the position to resume from (0 if none).
 */
export function watchState (map, ih, ep = null) {
  const e = map.get(historyKey(ih, ep))
  if (!e) return { pos: 0, duration: 0, ratio: 0, watched: false, resume: 0 }
  const ratio = e.duration > 0 ? Math.min(1, e.pos / e.duration) : 0
  return { pos: e.pos, duration: e.duration, ratio, watched: !!e.watched, resume: e.pos >= MIN_RESUME ? Math.floor(e.pos) : 0 }
}

/**
 * What to show in "Continue watching": movies started and not finished, and for each series
 * the episode in progress or the next one on disk after the last one watched.
 *
 * @param {object[]} history Entries, most recent first.
 * @param {object[]} library Library items.
 * @returns {Array<{ key: string, item: object, ep: object|null, ratio: number, resume: number }>} At most 20 entries.
 */
export function continueWatching (history, library) {
  const byHash = new Map(library.map((it) => [it.infoHash, it]))
  const showKey = (it) => (it.meta.tmdbId ?? it.meta.title)
  const map = historyMap(history)
  const out = []
  const seenShows = new Set()
  for (const e of history) {
    const it = byHash.get(e.ih)
    if (!it) continue
    if (it.meta.mediaType !== 'tv') {
      if (seenShows.has(it.infoHash)) continue
      seenShows.add(it.infoHash)
      if (!e.watched && e.pos >= MIN_RESUME && it.available) out.push({ key: it.infoHash, item: it, ep: null, ratio: e.duration ? e.pos / e.duration : 0, resume: e.pos })
      continue
    }
    const sk = 'tv:' + showKey(it)
    if (seenShows.has(sk) || !e.episode) continue
    seenShows.add(sk)
    const ep = { season: e.season, episode: e.episode }
    if (!e.watched && e.pos >= MIN_RESUME && it.episodes.some((x) => x.season === ep.season && x.episode === ep.episode && x.available)) {
      out.push({ key: sk, item: it, ep, ratio: e.duration ? e.pos / e.duration : 0, resume: e.pos })
      continue
    }
    // Next episode on disk (same download or another one of the series), not watched yet
    const all = library
      .filter((x) => x.meta.mediaType === 'tv' && showKey(x) === showKey(it))
      .flatMap((x) => x.episodes.filter((y) => y.available && y.episode).map((y) => ({ item: x, ep: { season: y.season, episode: y.episode } })))
      .filter((x) => x.ep.season > ep.season || (x.ep.season === ep.season && x.ep.episode > ep.episode))
      .sort((a, b) => a.ep.season - b.ep.season || a.ep.episode - b.ep.episode)
    const n = all.find((x) => !watchState(map, x.item.infoHash, x.ep).watched)
    if (n) out.push({ key: sk, item: n.item, ep: n.ep, ratio: 0, resume: 0 })
    if (out.length >= 20) break
  }
  return out
}
