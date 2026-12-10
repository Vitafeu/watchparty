/**
 * @file Formatting shared by the whole interface, following the chosen language.
 */

import { translate } from '../../../shared/i18n/index.js'

let lang = 'en'
let nf = new Intl.NumberFormat('en')
const t = (k, v) => translate(lang, k, v)

/**
 * Called by the store when the language changes.
 *
 * @param {string} code Language code.
 */
export function setFormatLanguage (code) {
  lang = code || 'en'
  nf = new Intl.NumberFormat(lang)
}

/**
 * @param {number} n Number.
 * @param {number} digits Fixed number of decimals.
 * @returns {string} Number in the current locale.
 */
const num = (n, digits) => new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)

/**
 * @param {number} n Size in bytes.
 * @returns {string} Readable size with the language's units (e.g. "1.4 GB" / "1,4 Go"), or "—".
 */
export function fmtBytes (n) {
  if (!n || n < 0) return '—'
  const units = t('unit.bytes').split(',')
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return num(n, i >= 3 ? 2 : i ? 1 : 0) + ' ' + units[i]
}

/**
 * @param {number} n Speed in bytes per second.
 * @returns {string} Readable speed, or "—" when zero.
 */
export const fmtSpeed = (n) => (n > 0 ? t('unit.perSecond', { value: fmtBytes(n) }) : '—')

/**
 * @param {number} ratio Value between 0 and 1.
 * @param {number} [digits=0] Decimals.
 * @returns {string} Percentage.
 */
export const fmtPercent = (ratio, digits = 0) => num(ratio * 100, digits) + ' %'

/**
 * @param {number} s Position in seconds.
 * @returns {string} `m:ss` or `h:mm:ss`.
 */
export function fmtTime (s) {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0')
}

/**
 * @param {number|null} s Remaining time in seconds.
 * @returns {string} Readable duration, or "—".
 */
export function fmtEta (s) {
  if (!s) return '—'
  if (s < 60) return t('time.s', { s })
  if (s < 3600) return t('time.min', { m: Math.round(s / 60) })
  const h = Math.floor(s / 3600)
  return t('time.hm', { h, m: String(Math.round((s % 3600) / 60)).padStart(2, '0') })
}

/**
 * @param {number|null} min Movie runtime in minutes.
 * @returns {string|null} Readable duration (e.g. "2 h 05"), or null.
 */
export function fmtRuntime (min) {
  if (!min) return null
  const h = Math.floor(min / 60)
  return h ? t('time.hm', { h, m: String(min % 60).padStart(2, '0') }) : t('time.min', { m: min })
}

/**
 * @param {number} n Number.
 * @returns {string} Number with the locale's grouping.
 */
export const fmtNumber = (n) => nf.format(n)

/**
 * @param {string|null} path TMDB image path.
 * @param {string} [size='w342'] TMDB size, e.g. `w185`, `w500`, `w1280`.
 * @returns {string|null} Image address, or null.
 */
export function img (path, size = 'w342') {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : null
}

/**
 * @param {number|null} season Season number.
 * @param {number|null} episode Episode number.
 * @returns {string} Episode code, e.g. `S01E05` (or `S01` without an episode).
 */
export function epLabel (season, episode) {
  const pad = (n) => String(n ?? 0).padStart(2, '0')
  return 'S' + pad(season) + (episode ? 'E' + pad(episode) : '')
}

/**
 * @param {number|null} r Vertical resolution.
 * @returns {string|null} "4K", "1080p"..., or null.
 */
export const RES_LABEL = (r) => (r === 2160 ? '4K' : r ? `${r}p` : null)

/**
 * @param {string} code Language code of a release.
 * @returns {string} Translated language name.
 */
export const langLabel = (code) => t('lang.' + code)

// Display names of sources and codecs (identical in every language)
export const SOURCE_LABEL = { cam: 'CAM', remux: 'Remux', bluray: 'Blu-ray', webdl: 'WEB-DL', webrip: 'WEBRip', hdtv: 'HDTV', dvd: 'DVD' }
export const CODEC_LABEL = { hevc: 'HEVC', av1: 'AV1', h264: 'H.264', xvid: 'XviD' }

/**
 * Stable color for a name (avatars of the room members).
 *
 * @param {string} s Name.
 * @returns {string} CSS gradient.
 */
export function colorFor (s) {
  let h = 0
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360
  return `linear-gradient(135deg, hsl(${h} 62% 56%), hsl(${(h + 45) % 360} 62% 42%))`
}
