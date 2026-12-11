/**
 * @file Small reusable components.
 */

import { useEffect } from 'react'
import { IconFilm } from './Icons.jsx'
import { useT } from '../lib/store.jsx'

/**
 * Progress bar.
 *
 * @param {object} props
 * @param {number} [props.value=0] Progress between 0 and 1.
 * @param {boolean} [props.ok=false] Success color.
 * @param {boolean} [props.large=false] Thicker bar.
 * @param {boolean} [props.indeterminate=false] Animated bar without a value.
 */
export function Progress ({ value = 0, ok = false, large = false, indeterminate = false }) {
  // "running": the film moves through the gate while a download is under way
  const running = !ok && !indeterminate && value > 0 && value < 1
  const cls = ['bar', ok && 'ok', large && 'lg', indeterminate && 'indeterminate', running && 'running'].filter(Boolean).join(' ')
  return (
    <div className={cls} role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <i style={indeterminate ? undefined : { width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
    </div>
  )
}

/**
 * Loading spinner.
 *
 * @param {{ large?: boolean }} props
 */
export const Spinner = ({ large }) => <span className={'spinner' + (large ? ' lg' : '')} />

/**
 * Centered spinner with a text.
 *
 * @param {{ text?: string }} props Text ("Loading…" by default).
 */
export function Loading ({ text }) {
  const t = useT()
  return <div className="loading"><Spinner large />{text ?? t('common.loading')}</div>
}

/**
 * Empty state.
 *
 * @param {object} props
 * @param {import('react').ComponentType} [props.icon] Icon.
 * @param {string} props.title Title.
 * @param {import('react').ReactNode} [props.children] Explanation.
 * @param {import('react').ReactNode} [props.action] Button.
 */
export function Empty ({ icon: Icon = IconFilm, title, children, action }) {
  return (
    <div className="empty">
      <Icon />
      {title && <b>{title}</b>}
      {children && <div>{children}</div>}
      {action}
    </div>
  )
}

/**
 * Switch with a title and a hint.
 *
 * @param {object} props
 * @param {boolean} props.checked State.
 * @param {(checked: boolean) => void} props.onChange Called with the new state.
 * @param {string} props.title Label.
 * @param {string} [props.hint] Explanation under the label.
 * @param {boolean} [props.disabled] Read-only.
 */
export function Toggle ({ checked, onChange, title, hint, disabled }) {
  return (
    <label className="toggle" style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
      <span className="t-text"><b>{title}</b>{hint && <span>{hint}</span>}</span>
      <span className="switch">
        <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <i />
      </span>
    </label>
  )
}

/**
 * Form field with a label and a help text.
 *
 * @param {object} props
 * @param {string} props.label Label.
 * @param {import('react').ReactNode} [props.help] Help under the field.
 * @param {import('react').ReactNode} props.children Input.
 */
export function Field ({ label, help, children }) {
  return (
    <label className="field">
      {label && <span className="label">{label}</span>}
      {children}
      {help && <span className="help">{help}</span>}
    </label>
  )
}

/**
 * Modal dialog, closed with Escape or by clicking outside.
 *
 * @param {object} props
 * @param {string} props.title Title.
 * @param {import('react').ReactNode} props.children Content.
 * @param {() => void} props.onClose Called to close.
 * @param {import('react').ReactNode} [props.actions] Buttons at the bottom.
 * @param {boolean} [props.wide] Wider dialog (for grids).
 */
export function Modal ({ title, children, onClose, actions, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        {title && <h3>{title}</h3>}
        {children}
        {actions && <div className="row" style={{ justifyContent: 'flex-end' }}>{actions}</div>}
      </div>
    </div>
  )
}

/**
 * Tabs.
 *
 * @param {object} props
 * @param {string} props.value Active tab id.
 * @param {(id: string) => void} props.onChange Called with the chosen tab id.
 * @param {Array<[string, string]>} props.items `[id, label]` pairs.
 */
export function Tabs ({ value, onChange, items }) {
  return (
    <div className="tabs" role="tablist">
      {items.map(([id, label]) => (
        <button key={id} role="tab" aria-selected={value === id} className={'tab' + (value === id ? ' active' : '')} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  )
}
