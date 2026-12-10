// Petites fonctions autour des liens magnet (module pur)

const HASH_RE = /^([0-9a-f]{40}|[0-9a-z]{32}|[0-9a-f]{64})$/i

export function parseMagnet (magnet) {
  if (typeof magnet !== 'string' || !magnet.startsWith('magnet:?') || magnet.length > 8192) return null
  try {
    return new URLSearchParams(magnet.slice('magnet:?'.length))
  } catch {
    return null
  }
}

/** Infohash en hexadécimal minuscule (ou null) */
export function infoHashFromMagnet (magnet) {
  const p = parseMagnet(magnet)
  if (!p) return null
  for (const xt of p.getAll('xt')) {
    const m = /^urn:bt(ih|mh):(.+)$/i.exec(xt)
    if (!m) continue
    const h = m[2]
    if (!HASH_RE.test(h)) continue
    if (h.length === 32) return base32ToHex(h)
    return h.toLowerCase()
  }
  return null
}

const TRACKER_RE = /^(udp|https?|wss?):\/\/[^\s]+$/i
const MAX_TRACKERS = 40

/**
 * Lien magnet réduit à l'essentiel : infohash (xt), nom (dn) et trackers (tr).
 * On retire en particulier xs/as (adresse d'un .torrent à télécharger) et ws (web seeds) :
 * venant d'un site ou d'un membre de la room, ils feraient envoyer des requêtes HTTP
 * vers n'importe quelle adresse, y compris sur le réseau local.
 * @returns {string|null} null si le lien n'a pas d'infohash valide
 */
export function sanitizeMagnet (magnet) {
  const p = parseMagnet(magnet)
  const ih = infoHashFromMagnet(magnet)
  if (!p || !ih || ih.length !== 40) return null
  let out = `magnet:?xt=urn:btih:${ih}`
  const dn = p.get('dn')
  if (dn) out += '&dn=' + encodeURIComponent(dn.slice(0, 300))
  const trackers = p.getAll('tr').filter((tr) => tr.length <= 500 && TRACKER_RE.test(tr))
  for (const tr of [...new Set(trackers)].slice(0, MAX_TRACKERS)) out += '&tr=' + encodeURIComponent(tr)
  return out
}

export function magnetName (magnet) {
  const p = parseMagnet(magnet)
  const dn = p?.get('dn')
  return dn ? dn.replace(/\+/g, ' ').trim() : null
}

function base32ToHex (s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of s.toUpperCase()) {
    const v = alphabet.indexOf(c)
    if (v < 0) return null
    bits += v.toString(2).padStart(5, '0')
  }
  let hex = ''
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  return hex.slice(0, 40)
}
