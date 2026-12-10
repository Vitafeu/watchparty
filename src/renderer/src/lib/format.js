// Mise en forme partagée par toute l'interface, selon la langue choisie
import { translate } from '../../../shared/i18n/index.js'

let lang = 'en'
let nf = new Intl.NumberFormat('en')
const t = (k, v) => translate(lang, k, v)

/** Appelé par le store quand la langue change */
export function setFormatLanguage (code) {
  lang = code || 'en'
  nf = new Intl.NumberFormat(lang)
}

const num = (n, digits) => new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)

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

export const fmtSpeed = (n) => (n > 0 ? t('unit.perSecond', { value: fmtBytes(n) }) : '—')

export const fmtPercent = (ratio, digits = 0) => num(ratio * 100, digits) + ' %'

export function fmtTime (s) {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0')
}

export function fmtEta (s) {
  if (!s) return '—'
  if (s < 60) return t('time.s', { s })
  if (s < 3600) return t('time.min', { m: Math.round(s / 60) })
  const h = Math.floor(s / 3600)
  return t('time.hm', { h, m: String(Math.round((s % 3600) / 60)).padStart(2, '0') })
}

export function fmtRuntime (min) {
  if (!min) return null
  const h = Math.floor(min / 60)
  return h ? t('time.hm', { h, m: String(min % 60).padStart(2, '0') }) : t('time.min', { m: min })
}

export const fmtNumber = (n) => nf.format(n)

export function img (path, size = 'w342') {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : null
}

export const RES_LABEL = (r) => (r === 2160 ? '4K' : r ? `${r}p` : null)

export const langLabel = (code) => t('lang.' + code)
export const SOURCE_LABEL = { cam: 'CAM', remux: 'Remux', bluray: 'Blu-ray', webdl: 'WEB-DL', webrip: 'WEBRip', hdtv: 'HDTV', dvd: 'DVD' }
export const CODEC_LABEL = { hevc: 'HEVC', av1: 'AV1', h264: 'H.264', xvid: 'XviD' }

export function colorFor (s) {
  let h = 0
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360
  return `linear-gradient(135deg, hsl(${h} 62% 56%), hsl(${(h + 45) % 360} 62% 42%))`
}
