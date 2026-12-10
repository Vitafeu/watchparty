// Langue du processus principal (messages d'erreur, notifications, titres de fenêtres).
// Suit le réglage de l'interface ; anglais par défaut, y compris dans les tests.

import { translate } from '../shared/i18n/index.js'

let lang = 'en'

export function setLanguage (code) {
  lang = code || 'en'
}

export function getLanguage () {
  return lang
}

export const t = (key, vars) => translate(lang, key, vars)
