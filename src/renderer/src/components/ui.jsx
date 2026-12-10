// Petits composants réutilisables
import { useEffect } from 'react'
import { IconFilm } from './Icons.jsx'
import { useT } from '../lib/store.jsx'

export function Progress ({ value = 0, ok = false, large = false, indeterminate = false }) {
  const cls = ['bar', ok && 'ok', large && 'lg', indeterminate && 'indeterminate'].filter(Boolean).join(' ')
  return (
    <div className={cls} role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <i style={indeterminate ? undefined : { width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
    </div>
  )
}

export const Spinner = ({ large }) => <span className={'spinner' + (large ? ' lg' : '')} />

export function Loading ({ text }) {
  const t = useT()
  return <div className="loading"><Spinner large />{text ?? t('common.loading')}</div>
}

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

export function Field ({ label, help, children }) {
  return (
    <label className="field">
      {label && <span className="label">{label}</span>}
      {children}
      {help && <span className="help">{help}</span>}
    </label>
  )
}

export function Modal ({ title, children, onClose, actions }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        {title && <h3>{title}</h3>}
        {children}
        {actions && <div className="row" style={{ justifyContent: 'flex-end' }}>{actions}</div>}
      </div>
    </div>
  )
}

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
