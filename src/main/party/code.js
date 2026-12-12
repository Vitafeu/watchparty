/**
 * @file Room codes (pure, testable module).
 *
 * A code is 12 secret characters followed by an 8-character fingerprint of the host's
 * public key:
 * - the secret gives the DHT topic: without the code, the room cannot be found;
 * - the fingerprint lets every guest recognize the real host among the peers. The public
 *   key is authenticated by Hyperswarm's encrypted handshake, so another member cannot
 *   pose as the host by claiming to be it.
 */

import crypto from 'node:crypto'

export const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // without i, l, o, 0, 1
export const SECRET_LEN = 12
export const FP_LEN = 8
export const CODE_LEN = SECRET_LEN + FP_LEN

const BASE = BigInt(ALPHABET.length)
const CODE_RE = new RegExp(`^[${ALPHABET}]{${CODE_LEN}}$`)

/**
 * Fingerprint of a public key.
 *
 * @param {Uint8Array} publicKey Hyperswarm public key.
 * @returns {string} 8 characters of {@link ALPHABET}.
 */
export function fingerprint (publicKey) {
  const h = crypto.createHash('sha256').update('watchparty-host:').update(publicKey).digest()
  let n = BigInt('0x' + h.subarray(0, 16).toString('hex'))
  let out = ''
  for (let i = 0; i < FP_LEN; i++) {
    out += ALPHABET[Number(n % BASE)]
    n /= BASE
  }
  return out
}

/**
 * New code for a host whose public key is known.
 *
 * @param {Uint8Array} publicKey Host's public key.
 * @returns {string} Code of {@link CODE_LEN} characters.
 */
export function newCode (publicKey) {
  let secret = ''
  for (let i = 0; i < SECRET_LEN; i++) secret += ALPHABET[crypto.randomInt(ALPHABET.length)]
  return secret + fingerprint(publicKey)
}

/**
 * Normalizes a typed code (uppercase, spaces and dashes are tolerated). An invitation link
 * pasted whole (https://…/join/#<code> or watchparty://join/<code>) gives its code.
 *
 * @param {*} input Code or invitation link typed by the user.
 * @returns {string|null} Canonical code, or null if it is not a valid code.
 */
export function normalizeCode (input) {
  let raw = String(input ?? '').trim()
  const link = raw.match(/^(?:https?|watchparty):\/\/(?:\S*?#|(?:\S*\/)?join\/)([a-z0-9-]+)\/?$/i)
  if (link) raw = link[1]
  const s = raw.toLowerCase().replace(/[\s-]/g, '')
  return CODE_RE.test(s) ? s : null
}

/**
 * Is this public key the one of the host named by the code? (constant-time comparison)
 *
 * @param {string} code Canonical code.
 * @param {Uint8Array} publicKey Peer's authenticated public key.
 * @returns {boolean} True for the host.
 */
export function isHostKey (code, publicKey) {
  const a = Buffer.from(code.slice(SECRET_LEN))
  const b = Buffer.from(fingerprint(publicKey))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/**
 * Display form, in groups of 4: `abcd-efgh-jkmn-pqrs-tuvw`.
 *
 * @param {string|null} code Canonical code.
 * @returns {string|null} Formatted code, or null.
 */
export function formatCode (code) {
  return code ? code.match(/.{1,4}/g).join('-') : null
}
