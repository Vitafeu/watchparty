/**
 * @file Translations shared by the main process and the interface.
 *
 * A key missing from a language falls back to English, then to the key itself.
 * Plurals: `t('x', { count })` first looks for `x_one` or `x_other`.
 */

import en from './en.js'
import fr from './fr.js'
import de from './de.js'
import es from './es.js'

/**
 * Languages offered in the app, with the matching TMDB locale and default audio preference.
 *
 * @type {Array<{ code: string, name: string, tmdb: string, audio: string }>}
 */
export const LANGUAGES = [
  { code: 'en', name: 'English', tmdb: 'en-US', audio: 'en' },
  { code: 'fr', name: 'Français', tmdb: 'fr-FR', audio: 'fr' },
  { code: 'de', name: 'Deutsch', tmdb: 'de-DE', audio: 'orig' },
  { code: 'es', name: 'Español', tmdb: 'es-ES', audio: 'orig' }
]

const DICTS = { en, fr, de, es }

/**
 * @param {*} code Language code.
 * @returns {boolean} True if the app has a dictionary for it.
 */
export const isLanguage = (code) => Object.hasOwn(DICTS, code)

/**
 * Translates a key.
 *
 * @param {string} lang Language code.
 * @param {string} key Dictionary key.
 * @param {Record<string, string|number>} [vars] Values for the `{name}` placeholders; `count` also picks the plural form.
 * @returns {string} Translated text.
 */
export function translate (lang, key, vars = {}) {
  const dict = DICTS[lang] ?? en
  let k = key
  if (typeof vars.count === 'number') {
    const pk = key + (vars.count === 1 ? '_one' : '_other')
    if (pk in dict || pk in en) k = pk
  }
  const s = dict[k] ?? en[k] ?? key
  return s.replace(/\{(\w+)\}/g, (m, n) => (vars[n] !== undefined && vars[n] !== null ? String(vars[n]) : m))
}

/**
 * @param {string} lang Language code.
 * @returns {(key: string, vars?: object) => string} Translation function bound to that language.
 */
export function translator (lang) {
  return (key, vars) => translate(lang, key, vars)
}
