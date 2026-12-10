// Traductions partagées par le processus principal et l'interface.
// Une clé absente d'une langue retombe sur l'anglais, puis sur la clé elle-même.
// Pluriel : t('x', { count }) cherche d'abord 'x_one' ou 'x_other'.

import en from './en.js'
import fr from './fr.js'
import de from './de.js'
import es from './es.js'

export const LANGUAGES = [
  { code: 'en', name: 'English', tmdb: 'en-US', audio: 'en' },
  { code: 'fr', name: 'Français', tmdb: 'fr-FR', audio: 'fr' },
  { code: 'de', name: 'Deutsch', tmdb: 'de-DE', audio: 'orig' },
  { code: 'es', name: 'Español', tmdb: 'es-ES', audio: 'orig' }
]

const DICTS = { en, fr, de, es }

export const isLanguage = (code) => Object.hasOwn(DICTS, code)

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

export function translator (lang) {
  return (key, vars) => translate(lang, key, vars)
}
