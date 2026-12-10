/**
 * @file Small helpers for magnet links (pure module).
 */
const HASH_RE = /^([0-9a-f]{40}|[0-9a-z]{32}|[0-9a-f]{64})$/i

/**
 * @param {*} magnet Possible magnet link.
 * @returns {URLSearchParams|null} Its parameters, or null if it is not a magnet link (or is too long).
 */
export function parseMagnet (magnet) {
  if (typeof magnet !== 'string' || !magnet.startsWith('magnet:?') || magnet.length > 8192) return null
  try {
    return new URLSearchParams(magnet.slice('magnet:?'.length))
  } catch {
    return null
  }
}

/**
 * Info hash of a magnet link, in lowercase hexadecimal.
 *
 * @param {*} magnet Magnet link.
 * @returns {string|null} Info hash (40 or 64 characters; base32 hashes are converted), or null.
 */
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
 * Magnet link reduced to the essentials: info hash (xt), name (dn) and trackers (tr).
 *
 * In particular, xs/as (address of a .torrent to download) and ws (web seeds) are removed:
 * coming from a site or a room member, they would make the app send HTTP requests to any
 * address, including on the local network.
 *
 * @param {*} magnet Magnet link.
 * @returns {string|null} Clean link, or null if it has no valid v1 info hash.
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

/**
 * @param {*} magnet Magnet link.
 * @returns {string|null} Display name (dn), or null.
 */
export function magnetName (magnet) {
  const p = parseMagnet(magnet)
  const dn = p?.get('dn')
  return dn ? dn.replace(/\+/g, ' ').trim() : null
}

/**
 * @param {string} s Base32 info hash (32 characters).
 * @returns {string|null} Hexadecimal info hash (40 characters), or null if invalid.
 */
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
