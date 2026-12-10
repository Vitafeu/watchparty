/**
 * @file Language of the main process (error messages, notifications, window titles).
 *
 * Follows the language chosen in the interface. English by default, including in tests.
 */

import { translate } from '../shared/i18n/index.js'

let lang = 'en'

/**
 * Sets the language used by {@link t}.
 *
 * @param {string} code Language code (`en`, `fr`, `de`, `es`); falls back to English when empty.
 */
export function setLanguage (code) {
  lang = code || 'en'
}

/**
 * Returns the current language of the main process.
 *
 * @returns {string} Language code.
 */
export function getLanguage () {
  return lang
}

/**
 * Translates a key into the current language.
 *
 * @param {string} key Dictionary key, e.g. `err.invalidId`.
 * @param {Record<string, string|number>} [vars] Values for the `{name}` placeholders.
 * @returns {string} Translated text, or the key itself if it is missing everywhere.
 */
export const t = (key, vars) => translate(lang, key, vars)
