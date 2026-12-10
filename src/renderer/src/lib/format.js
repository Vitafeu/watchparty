// Mise en forme partagée par toute l'interface

export function fmtBytes (n) {
  if (!n || n < 0) return '—'
  const u = ['o', 'Ko', 'Mo', 'Go', 'To']
  let i = 0
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024
    i++
  }
  return n.toFixed(i >= 3 ? 2 : i ? 1 : 0).replace('.', ',') + ' ' + u[i]
}

export const fmtSpeed = (n) => (n > 0 ? fmtBytes(n) + '/s' : '—')

export function fmtTime (s) {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0')
}

export function fmtEta (s) {
  if (!s) return '—'
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.round(s / 60)} min`
  const h = Math.floor(s / 3600)
  return `${h} h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`
}

export function fmtRuntime (min) {
  if (!min) return null
  const h = Math.floor(min / 60)
  return h ? `${h} h ${String(min % 60).padStart(2, '0')}` : `${min} min`
}

export function img (path, size = 'w342') {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : null
}

export const RES_LABEL = (r) => (r === 2160 ? '4K' : r ? `${r}p` : null)

export const LANG_LABEL = { fr: 'Français', en: 'Anglais', de: 'Allemand', it: 'Italien', es: 'Espagnol', multi: 'Multi', vostfr: 'VOSTFR', orig: 'VO' }
export const SOURCE_LABEL = { cam: 'CAM', remux: 'Remux', bluray: 'Blu-ray', webdl: 'WEB-DL', webrip: 'WEBRip', hdtv: 'HDTV', dvd: 'DVD' }
export const CODEC_LABEL = { hevc: 'HEVC', av1: 'AV1', h264: 'H.264', xvid: 'XviD' }

export function colorFor (s) {
  let h = 0
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360
  return `linear-gradient(135deg, hsl(${h} 62% 56%), hsl(${(h + 45) % 360} 62% 42%))`
}
