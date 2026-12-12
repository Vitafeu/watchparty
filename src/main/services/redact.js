/**
 * @file Removal of private data from texts that leave the app (diagnostic report).
 */

import os from 'node:os'

/**
 * Removes private data from a text.
 *
 * @param {string} text Text.
 * @returns {string} Text without IP addresses, keys, tokens or home folder.
 */
export function redact (text) {
  const home = os.homedir()
  let s = String(text)
  if (home && home.length > 3) s = s.split(home).join('~')
  return s
    .replace(/((?:api[_-]?key|apikey|token|key|secret|password|passkey)["'=:\s]+)[^\s"'&,;]+/gi, '$1[hidden]')
    .replace(/\bgithub_pat_\w+|\bghp_\w+/g, '[token]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '[ip]')
    .replace(/magnet:\?[^\s"']+/gi, '[magnet]')
}
