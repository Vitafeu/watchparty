/**
 * @file Keyboard shortcuts of the app: quick search (Ctrl+K), player control from the app
 * (Space, arrows), page switching (Ctrl+1…5) and a help sheet (?).
 */

import { useEffect, useRef, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { useRouter } from '../lib/router.jsx'
import { img } from '../lib/format.js'
import { Modal } from './ui.jsx'
import { IconSearch } from './Icons.jsx'

const PAGES = ['home', 'search', 'library', 'downloads', 'party']

/**
 * @param {EventTarget} el Focused element.
 * @returns {boolean} True when typing in a field (shortcuts without Ctrl are then left alone).
 */
const typing = (el) => !!el?.closest?.('input, textarea, select, [contenteditable="true"]')

/**
 * Quick search: the library and My list as you type; Enter searches everywhere.
 *
 * @param {{ onClose: () => void }} props
 */
function QuickSearch ({ onClose }) {
  const { library, settings, t } = useStore()
  const { navigate } = useRouter()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const input = useRef(null)
  useEffect(() => input.current?.focus(), [])

  const text = q.trim().toLowerCase()
  const seen = new Set()
  const results = []
  if (text) {
    for (const it of library) {
      const key = it.meta.mediaType === 'tv' ? 'tv' + (it.meta.tmdbId ?? it.meta.title) : it.infoHash
      if (seen.has(key) || !it.meta.title.toLowerCase().includes(text)) continue
      seen.add(key)
      results.push({ key, title: it.meta.title, sub: t('quick.inLibrary'), posterPath: it.meta.posterPath, go: () => navigate('library', { open: it.infoHash }) })
    }
    for (const f of settings.favorites ?? []) {
      const key = (f.mediaType === 'tv' ? 'tv' : 'm') + f.id
      if (seen.has(key) || !f.title.toLowerCase().includes(text)) continue
      seen.add(key)
      results.push({ key, title: f.title, sub: t('home.myList'), posterPath: f.posterPath, go: () => navigate(f.mediaType === 'tv' ? 'show' : 'movie', { id: f.id, from: 'search' }) })
    }
  }
  const all = [...results.slice(0, 8), { key: '__search', title: q.trim() ? t('quick.searchFor', { q: q.trim() }) : t('quick.searchAll'), search: true, go: () => navigate('search', q.trim() ? { q: q.trim() } : {}) }]
  const pick = (r) => {
    onClose()
    r.go()
  }

  return (
    <Modal onClose={onClose}>
      <div className="quick">
        <div className="quick-input">
          <IconSearch />
          <input
            ref={input}
            className="input"
            placeholder={t('quick.placeholder')}
            value={q}
            onChange={(e) => { setQ(e.target.value); setSel(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(all.length - 1, s + 1)) }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)) }
              if (e.key === 'Enter') { e.preventDefault(); pick(all[sel] ?? all[all.length - 1]) }
            }}
          />
        </div>
        <ul className="quick-list" role="listbox">
          {all.map((r, i) => (
            <li key={r.key} role="option" aria-selected={i === sel} className={'quick-item' + (i === sel ? ' on' : '')} onMouseEnter={() => setSel(i)} onClick={() => pick(r)}>
              <span className="quick-thumb">{r.search ? <IconSearch width={16} height={16} /> : r.posterPath && <img src={img(r.posterPath, 'w92')} alt="" />}</span>
              <span className="grow">{r.title}</span>
              {r.sub && <span className="small faint">{r.sub}</span>}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}

/** List of the shortcuts. */
function Help ({ onClose }) {
  const { t } = useStore()
  const rows = [
    ['Ctrl+K', t('keys.quick')],
    [t('keys.space'), t('keys.playPause')],
    ['← / →', t('keys.seek')],
    ['Ctrl+1…5', t('keys.pages')],
    ['Alt+←', t('keys.back')],
    ['?', t('keys.help')],
    ['H', t('party.keys.hold') + ' ' + t('keys.inPlayer')],
    ['Ctrl+1…6', t('party.keys.react') + ' ' + t('keys.inPlayer')],
    ['N', t('party.keys.next') + ' ' + t('keys.inPlayer')]
  ]
  return (
    <Modal title={t('keys.title')} onClose={onClose}>
      <table className="keys">
        <tbody>
          {rows.map(([k, v]) => <tr key={k + v}><td><span className="tag">{k}</span></td><td>{v}</td></tr>)}
        </tbody>
      </table>
    </Modal>
  )
}

/** Listens to the keyboard for the whole app. Mount it once. */
export default function Shortcuts () {
  const { api, player, party, settings } = useStore()
  const { navigate, back } = useRouter()
  const [open, setOpen] = useState(null) // 'quick' | 'help'
  const state = useRef({})
  state.current = { player, party, open }

  useEffect(() => {
    const onKey = (e) => {
      const { player: pl, party: pt, open: o } = state.current
      if (e.defaultPrevented) return
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        return setOpen((x) => (x === 'quick' ? null : 'quick'))
      }
      if (o || document.querySelector('.modal-back, .ctx-menu')) return
      if (ctrl && /^[1-5]$/.test(e.key)) {
        e.preventDefault()
        return navigate(PAGES[Number(e.key) - 1])
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        return back()
      }
      if (typing(e.target) || ctrl || e.altKey) return
      if (e.key === '?') return setOpen('help')
      // The player, from the app (same rights as the player bar)
      const locked = pt?.active && !pt.canControl
      if (!pl?.open || locked) return
      if (e.key === ' ' && !e.target.closest?.('button, a, [role="button"]')) {
        e.preventDefault()
        api.player.toggle().catch(() => {})
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        api.player.seekRelative(e.key === 'ArrowLeft' ? -10 : 10).catch(() => {})
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [api, navigate, back])

  if (!settings?.onboarded) return null
  if (open === 'quick') return <QuickSearch onClose={() => setOpen(null)} />
  if (open === 'help') return <Help onClose={() => setOpen(null)} />
  return null
}
