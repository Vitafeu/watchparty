/**
 * @file Themed right-click menus.
 *
 * A component asks for a menu with {@link useMenu} (or {@link openMenu}); one
 * {@link ContextMenuHost}, mounted at the root, draws it. Text fields and selected text get
 * an edit menu (cut, copy, paste...) without any code of their own.
 *
 * An item is one of:
 * - `{ label, icon?, hint?, onSelect, danger?, disabled?, checked? }`: an action;
 * - `'-'`: a separator;
 * - `{ title }`: a small heading;
 * - `{ render: (close) => ReactNode }`: free content (a slider, for instance);
 * - a falsy value, ignored (handy for conditional items).
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useT } from '../lib/store.jsx'
import { IconCheck, IconCopy, IconScissors, IconClipboard } from './Icons.jsx'

// ---------- Shared state ----------

let current = null // { x, y, items, keepFocus, id }
let seq = 0
const listeners = new Set()
const emit = () => listeners.forEach((fn) => fn())
const subscribe = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * Drops falsy items and needless separators (at the ends, or doubled).
 *
 * @param {Array} items Raw items.
 * @returns {Array} Items to draw.
 */
function tidy (items) {
  const out = []
  for (const it of items.flat()) {
    if (!it) continue
    if (it === '-' && (!out.length || out[out.length - 1] === '-')) continue
    out.push(it)
  }
  while (out[out.length - 1] === '-') out.pop()
  return out
}

/**
 * Opens a menu.
 *
 * @param {MouseEvent|import('react').MouseEvent|{ clientX: number, clientY: number }} e Event that asked
 *   for it; opened from the keyboard, the menu goes under the element instead.
 * @param {Array} items Items (see the file comment).
 * @param {{ keepFocus?: boolean }} [opts] `keepFocus`: leave the focus where it is (text fields).
 */
export function openMenu (e, items, opts = {}) {
  const list = tidy(items)
  if (!list.length) return
  let x = e.clientX
  let y = e.clientY
  // Menu key or Shift+F10: no pointer position
  if ((!x && !y) && e.target?.getBoundingClientRect) {
    const r = e.target.getBoundingClientRect()
    x = r.left + 12
    y = r.top + Math.min(r.height, 28)
  }
  current = { x, y, items: list, keepFocus: !!opts.keepFocus, id: ++seq, back: document.activeElement }
  emit()
}

/** Closes the open menu, if any, and gives the focus back. */
export function closeMenu () {
  if (!current) return
  const back = current.back
  current = null
  emit()
  if (back?.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true })
}

/**
 * Handler for `onContextMenu` that opens a menu built on demand.
 *
 * @param {() => Array} build Returns the items (called on each opening, so they are up to date).
 * @returns {(e: import('react').MouseEvent) => void} Event handler.
 */
export function useMenu (build) {
  const ref = useRef(build)
  ref.current = build
  return useCallback((e) => {
    e.preventDefault()
    e.stopPropagation()
    openMenu(e, ref.current())
  }, [])
}

// ---------- Edit menu of text fields ----------

const TEXT_TYPES = new Set(['text', 'search', 'url', 'email', 'password', 'number', 'tel', ''])

/**
 * @param {EventTarget} el Element under the pointer.
 * @returns {HTMLInputElement|HTMLTextAreaElement|null} Editable text field, if any.
 */
function textField (el) {
  const f = el?.closest?.('input, textarea')
  if (!f || f.disabled) return null
  if (f.tagName === 'INPUT' && !TEXT_TYPES.has(f.type)) return null
  return f
}

/**
 * @param {(key: string) => string} t Translation function.
 * @param {HTMLInputElement|HTMLTextAreaElement|null} field Text field, or null for selected page text.
 * @returns {Array} Edit items.
 */
function editItems (t, field) {
  const run = (cmd) => window.api.edit(cmd).catch(() => {})
  if (!field) return [{ label: t('menu.copy'), icon: IconCopy, hint: 'Ctrl+C', onSelect: () => run('copy') }]
  let selected = false
  try { selected = field.selectionStart !== field.selectionEnd } catch {}
  const secret = field.type === 'password'
  return [
    { label: t('menu.cut'), icon: IconScissors, hint: 'Ctrl+X', disabled: !selected || field.readOnly || secret, onSelect: () => run('cut') },
    { label: t('menu.copy'), icon: IconCopy, hint: 'Ctrl+C', disabled: !selected || secret, onSelect: () => run('copy') },
    { label: t('menu.paste'), icon: IconClipboard, hint: 'Ctrl+V', disabled: field.readOnly, onSelect: () => run('paste') },
    '-',
    { label: t('menu.selectAll'), hint: 'Ctrl+A', disabled: !field.value, onSelect: () => run('selectAll') }
  ]
}

// ---------- Drawing ----------

/** Draws the open menu. Mount it once, at the root of the app. */
export function ContextMenuHost () {
  const t = useT()
  const menu = useSyncExternalStore(subscribe, () => current)
  const box = useRef(null)

  // Text fields and selected text: edit menu; everywhere else, no browser menu at all
  useEffect(() => {
    const onMenu = (e) => {
      if (e.defaultPrevented) return
      e.preventDefault()
      const field = textField(e.target)
      if (field) return openMenu(e, editItems(t, field), { keepFocus: true })
      if (String(window.getSelection() ?? '').trim()) openMenu(e, editItems(t, null), { keepFocus: true })
      else closeMenu()
    }
    document.addEventListener('contextmenu', onMenu)
    return () => document.removeEventListener('contextmenu', onMenu)
  }, [t])

  // Keep inside the window, then focus the first item (unless a text field keeps it)
  useLayoutEffect(() => {
    const el = box.current
    if (!menu || !el) return
    const r = el.getBoundingClientRect()
    const x = Math.max(6, Math.min(menu.x, window.innerWidth - r.width - 6))
    const y = menu.y + r.height > window.innerHeight - 6 ? Math.max(6, menu.y - r.height) : menu.y
    el.style.left = x + 'px'
    el.style.top = y + 'px'
    el.style.transformOrigin = `${menu.x - x}px ${menu.y > y ? '100%' : '0'}`
    if (!menu.keepFocus) el.querySelector('[role="menuitem"]:not([disabled]), input')?.focus({ preventScroll: true })
  }, [menu])

  // Closes on a click elsewhere, Escape, scrolling, resizing or leaving the window
  useEffect(() => {
    if (!menu) return
    const outside = (e) => { if (!box.current?.contains(e.target)) closeMenu() }
    const scrolled = (e) => { if (!box.current?.contains(e.target)) closeMenu() }
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeMenu() }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scrolled, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('resize', closeMenu)
    window.addEventListener('blur', closeMenu)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', scrolled, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', closeMenu)
      window.removeEventListener('blur', closeMenu)
    }
  }, [menu])

  if (!menu) return null

  // Arrows move between the items, Home/End jump to the ends
  const onKey = (e) => {
    const items = [...box.current.querySelectorAll('[role="menuitem"]:not([disabled])')]
    if (!items.length) return
    const i = items.indexOf(document.activeElement)
    let next = null
    if (e.key === 'ArrowDown') next = items[(i + 1) % items.length]
    else if (e.key === 'ArrowUp') next = items[(i - 1 + items.length) % items.length]
    else if (e.key === 'Home') next = items[0]
    else if (e.key === 'End') next = items[items.length - 1]
    else if (e.key === 'Tab') { e.preventDefault(); return closeMenu() }
    if (next && e.target.tagName !== 'INPUT') {
      e.preventDefault()
      next.focus()
    }
  }

  const select = (it) => {
    closeMenu()
    Promise.resolve().then(() => it.onSelect?.())
  }

  return (
    <div
      ref={box}
      key={menu.id}
      className="ctx-menu"
      role="menu"
      style={{ left: menu.x, top: menu.y }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
      // A text field keeps its focus (and its selection) while the menu is used
      onMouseDown={(e) => { if (menu.keepFocus) e.preventDefault() }}
    >
      {menu.items.map((it, i) => {
        if (it === '-') return <div key={i} className="ctx-sep" role="separator" />
        if (it.title) return <div key={i} className="ctx-title">{it.title}</div>
        if (it.render) return <div key={i} className="ctx-free">{it.render(closeMenu)}</div>
        const Icon = it.checked ? IconCheck : it.icon
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={'ctx-item' + (it.danger ? ' danger' : '') + (it.checked ? ' checked' : '')}
            disabled={it.disabled}
            onClick={() => select(it)}
          >
            <span className="ctx-ico">{Icon && <Icon width={15} height={15} />}</span>
            <span className="ctx-label">{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        )
      })}
    </div>
  )
}
