// Codes de room (module pur, testable).
//
// Un code = 12 caractères secrets + 8 caractères d'empreinte de la clé publique du host.
// - le secret donne le sujet (topic) de la DHT : sans le code, on ne trouve pas la room
// - l'empreinte permet à chaque invité de reconnaître le vrai host parmi les pairs :
//   la clé publique est authentifiée par la poignée de main chiffrée de Hyperswarm,
//   donc un autre membre ne peut pas se faire passer pour le host en le prétendant.

import crypto from 'node:crypto'

export const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // sans i, l, o, 0, 1
export const SECRET_LEN = 12
export const FP_LEN = 8
export const CODE_LEN = SECRET_LEN + FP_LEN

const BASE = BigInt(ALPHABET.length)
const CODE_RE = new RegExp(`^[${ALPHABET}]{${CODE_LEN}}$`)

/** Empreinte (8 caractères) d'une clé publique */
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

/** Nouveau code pour un host dont on connaît la clé publique */
export function newCode (publicKey) {
  let secret = ''
  for (let i = 0; i < SECRET_LEN; i++) secret += ALPHABET[crypto.randomInt(ALPHABET.length)]
  return secret + fingerprint(publicKey)
}

/** Code saisi (majuscules, espaces et tirets tolérés) -> code canonique, ou null */
export function normalizeCode (input) {
  const s = String(input ?? '').toLowerCase().replace(/[\s-]/g, '')
  return CODE_RE.test(s) ? s : null
}

/** La clé publique est-elle celle du host désigné par ce code ? */
export function isHostKey (code, publicKey) {
  const a = Buffer.from(code.slice(SECRET_LEN))
  const b = Buffer.from(fingerprint(publicKey))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** Affichage par groupes de 4 : abcd-efgh-jkmn-pqrs-tuvw */
export function formatCode (code) {
  return code ? code.match(/.{1,4}/g).join('-') : null
}
