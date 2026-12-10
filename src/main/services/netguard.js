/**
 * @file Local network addresses.
 *
 * A link coming from a site or an indexer must not make the app send requests to the
 * router, a printer or a local service.
 */

import dns from 'node:dns/promises'
import net from 'node:net'

/**
 * @param {string} ip IPv4 address.
 * @returns {boolean} True if it is loopback, private, link-local, CGNAT, benchmark, multicast or reserved.
 */
function privateV4 (ip) {
  const [a, b] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast and reserved
}

/**
 * Is the IP address local, private or reserved? (pure function)
 *
 * @param {string} ip IPv4 or IPv6 address, as text.
 * @returns {boolean} True for local addresses, and for anything that is not an IP.
 */
export function isPrivateIp (ip) {
  const v = net.isIP(ip)
  if (v === 4) return privateV4(ip)
  if (v === 6) {
    const s = ip.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
    if (mapped) return privateV4(mapped[1])
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s)
  }
  return true // not an IP: be careful
}

/**
 * Host name that is obviously local, without DNS resolution (pure function).
 *
 * @param {string} hostname Host name or IP (IPv6 may be in brackets).
 * @returns {boolean} True for `localhost`, `.local`, `.lan`, `.internal`, single-label names and local IPs.
 */
export function isLocalName (hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (net.isIP(h)) return isPrivateIp(h)
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || !h.includes('.')
}

/**
 * Is the host local, directly or after DNS resolution?
 *
 * @param {string} hostname Host name or IP.
 * @returns {Promise<boolean>} True if the name is local or resolves to at least one local address.
 */
export async function resolvesToPrivate (hostname) {
  if (isLocalName(hostname)) return true
  const h = hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(h)) return false
  try {
    const addrs = await dns.lookup(h, { all: true, verbatim: true })
    return addrs.some((a) => isPrivateIp(a.address))
  } catch {
    return false // not found: the request will fail by itself
  }
}
