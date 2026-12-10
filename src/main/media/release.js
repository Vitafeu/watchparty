// Analyse d'un nom de release torrent : résolution, source, codec, langues, HDR...
// Module pur (aucune dépendance Electron) : testé dans test/release.test.js

export const RESOLUTIONS = [480, 720, 1080, 2160]

const RES_RULES = [
  [/\b(2160p|4k|uhd)\b/i, 2160],
  [/\b1080[pi]\b/i, 1080],
  [/\b720p\b/i, 720],
  [/\b(576p|480p|dvdrip|xvid|divx)\b/i, 480]
]

// ordre = priorité de détection (remux avant bluray, webrip avant web)
const SOURCE_RULES = [
  [/\b(hd)?cam(rip)?\b|\b(hd)?ts\b|\btelesync\b|\b(hd)?tc\b|\btelecine\b/i, 'cam'],
  [/\bremux\b/i, 'remux'],
  [/\b(blu-?ray|bdrip|brrip|bdremux|bd25|bd50)\b/i, 'bluray'],
  [/\bweb-?rip\b/i, 'webrip'],
  [/\bweb(-?dl)?\b/i, 'webdl'],
  [/\b(hdtv|pdtv|tvrip)\b/i, 'hdtv'],
  [/\b(dvd(rip|r|5|9)?)\b/i, 'dvd']
]

const CODEC_RULES = [
  [/\b(x[.\s]?265|h[.\s]?265|hevc)\b/i, 'hevc'],
  [/\bav1\b/i, 'av1'],
  [/\b(x[.\s]?264|h[.\s]?264|avc)\b/i, 'h264'],
  [/\b(xvid|divx)\b/i, 'xvid']
]

const AUDIO_RULES = [
  [/\batmos\b/i, 'Atmos'],
  [/\btrue-?hd\b/i, 'TrueHD'],
  [/\bdts-?(hd|x|ma)\b/i, 'DTS-HD'],
  [/\bdts\b/i, 'DTS'],
  [/\b(ddp|dd\+|e-?ac-?3)/i, 'DD+'],
  [/\b(dd|ac-?3)\s?[257]\.?[01]\b|\bac-?3\b/i, 'DD'],
  [/\baac\b/i, 'AAC']
]

// codes : fr, en, de, it, es, multi, vostfr, orig (aucune mention = version originale)
const LANG_RULES = [
  [/\bmulti(?:-?lang(?:ues?)?)?\b/i, 'multi'],
  [/\b(vostfr|subfrench|stfr)\b/i, 'vostfr'],
  [/\b(truefrench|vff|vfi|vf2|vfq|french|vf)\b/i, 'fr'],
  [/\b(english|eng)\b/i, 'en'],
  [/\b(german|deutsch|ger)\b/i, 'de'],
  [/\b(italian|ita)\b/i, 'it'],
  [/\b(spanish|castellano|latino|esp)\b/i, 'es']
]

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(t|g|m|k)(?:i?b|o)\b/i
const SIZE_MULT = { k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }

/** "1,4 GB", "700 MiB", "3.2 Go" -> octets (ou 0 si illisible) */
export function parseSize (text) {
  if (typeof text === 'number') return Number.isFinite(text) && text > 0 ? text : 0
  const m = SIZE_RE.exec(String(text ?? ''))
  if (!m) return 0
  return Math.round(parseFloat(m[1].replace(',', '.')) * SIZE_MULT[m[2].toLowerCase()])
}

/** "1 234", "1,234", "12" -> nombre entier (NaN si ce n'est pas un nombre seul) */
export function parseCount (text) {
  const s = String(text ?? '').trim().replace(/[\s,.' ]/g, '')
  return /^\d{1,9}$/.test(s) ? parseInt(s, 10) : NaN
}

function first (rules, name) {
  for (const [re, value] of rules) if (re.test(name)) return value
  return null
}

/** Normalise pour comparer des titres : minuscules, sans accents ni ponctuation */
export function normalizeTitle (s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Analyse un nom de release.
 * @returns {{ title, year, resolution, source, codec, hdr, dolbyVision, audio, languages, group }}
 */
export function parseRelease (rawName) {
  const name = String(rawName ?? '')
    .replace(/^\s*(\[[^\]]*\]|\([^)]*www[^)]*\))\s*[-–]?\s*/i, '') // préfixes "[www.site.com] - "
    .trim()
  // version "à mots" pour les tests : points, tirets bas et crochets deviennent des espaces
  const words = name.replace(/[._[\]()]+/g, ' ')

  const resolution = first(RES_RULES, words)
  const source = first(SOURCE_RULES, words)
  const codec = first(CODEC_RULES, words)
  const audio = first(AUDIO_RULES, words)

  const dolbyVision = /\b(dv|dovi|dolby\s?vision)\b/i.test(words)
  const hdr = /\bhdr(10\+?|10plus)?\b/i.test(words) ? (/hdr10(\+|plus)/i.test(words) ? 'HDR10+' : 'HDR') : (dolbyVision ? 'DV' : null)

  const languages = []
  for (const [re, code] of LANG_RULES) if (re.test(words) && !languages.includes(code)) languages.push(code)
  // "VOSTFR" contient aussi "fr" au sens strict : c'est la VO, pas le doublage
  if (languages.includes('vostfr')) {
    const i = languages.indexOf('fr')
    if (i >= 0 && !/\b(truefrench|vff|vfi|vf2|vfq|french|vf)\b/i.test(words.replace(/\b(vostfr|subfrench|stfr)\b/ig, ''))) languages.splice(i, 1)
  }
  if (!languages.length) languages.push('orig')

  // année : dernière année plausible qui n'est pas au tout début du nom (ex. "2012.2009.1080p")
  let year = null
  const years = [...words.matchAll(/\b(19[2-9]\d|20[0-4]\d)\b/g)]
  for (const m of years) if (m.index > 0) year = parseInt(m[1], 10)
  if (!year && years.length === 1 && years[0].index === 0 && words.trim().length === 4) year = parseInt(years[0][1], 10)

  // titre : tout ce qui précède l'année ou le premier marqueur technique
  const markers = [
    year ? words.search(new RegExp(`\\b${year}\\b`)) : -1,
    words.search(/\b(2160p|1080[pi]|720p|480p|4k|uhd|multi|truefrench|french|vostfr|vff|vfq|bluray|blu-ray|web-?dl|webrip|hdtv|x26[45]|h26[45]|hevc|remux|complete|s\d{1,2}e\d{1,3})\b/i)
  ].filter((i) => i > 0)
  const cut = markers.length ? Math.min(...markers) : words.length
  const title = words.slice(0, cut).replace(/\s+/g, ' ').replace(/[\s-]+$/, '').trim()

  const groupMatch = /-([A-Za-z0-9]{2,20})(?:\.[a-z0-9]{2,4})?\s*$/.exec(name)

  return {
    title,
    year,
    resolution,
    source,
    codec,
    hdr,
    dolbyVision,
    audio,
    languages,
    group: groupMatch ? groupMatch[1] : null
  }
}

/** Libellés humains, partagés avec l'interface */
export const LABELS = {
  source: { cam: 'CAM', remux: 'Remux', bluray: 'Blu-ray', webdl: 'WEB-DL', webrip: 'WEBRip', hdtv: 'HDTV', dvd: 'DVD' },
  codec: { hevc: 'HEVC', av1: 'AV1', h264: 'H.264', xvid: 'XviD' },
  lang: { fr: 'Français', en: 'Anglais', de: 'Allemand', it: 'Italien', es: 'Espagnol', multi: 'Multi', vostfr: 'VOSTFR', orig: 'VO' }
}
