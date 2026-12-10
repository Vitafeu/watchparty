// Adresses du réseau local : un lien venant d'un site ou d'un indexeur ne doit pas
// faire envoyer de requêtes vers la box, une imprimante ou un service local.

import dns from 'node:dns/promises'
import net from 'node:net'

function privateV4 (ip) {
  const [a, b] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast et réservé
}

/** L'adresse IP (texte) est-elle locale, privée ou réservée ? (module pur) */
export function isPrivateIp (ip) {
  const v = net.isIP(ip)
  if (v === 4) return privateV4(ip)
  if (v === 6) {
    const s = ip.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
    if (mapped) return privateV4(mapped[1])
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s)
  }
  return true // pas une IP : prudence
}

/** Nom d'hôte manifestement local, sans résolution DNS (module pur) */
export function isLocalName (hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (net.isIP(h)) return isPrivateIp(h)
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || !h.includes('.')
}

/** Vrai si l'hôte est local, directement ou après résolution DNS */
export async function resolvesToPrivate (hostname) {
  if (isLocalName(hostname)) return true
  const h = hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(h)) return false
  try {
    const addrs = await dns.lookup(h, { all: true, verbatim: true })
    return addrs.some((a) => isPrivateIp(a.address))
  } catch {
    return false // introuvable : la requête échouera d'elle-même
  }
}
