import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

// Hoja inferior en celular, panel centrado en pantallas anchas.
// createPortal a body: .page-enter deja un transform que ancla los fixed a la página.
export default function BottomSheet({ open, onClose, title, children, footer }) {
  useEffect(() => {
    if (!open) return
    document.body.style.overflow = 'hidden'
    const onKey = e => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', onKey) }
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 flex items-end sm:items-center justify-center"
      style={{ zIndex: 9998, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={e => e.stopPropagation()}
        className="w-full sm:max-w-lg flex flex-col rounded-t-2xl sm:rounded-2xl"
        style={{
          background: 'var(--bg-card)', border: '1px solid var(--border-light)',
          maxHeight: '92dvh', boxShadow: '0 -10px 40px rgba(0,0,0,0.5)',
        }}
      >
        <div className="flex items-center justify-between px-4 pt-3 pb-2" style={{ borderBottom: '1px solid var(--border)' }}>
          <h3 className="font-display font-bold text-sm" style={{ color: 'var(--text)', letterSpacing: '-0.02em' }}>{title}</h3>
          <button onClick={onClose} aria-label="Cerrar"
            className="flex items-center justify-center rounded-xl"
            style={{ width: 44, height: 44, color: 'var(--muted)' }}>
            <X size={18} />
          </button>
        </div>
        <div className="px-4 py-4 overflow-y-auto" style={{ flex: 1 }}>{children}</div>
        {footer && (
          <div className="px-4 pt-3" style={{ borderTop: '1px solid var(--border)', paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// Grupo de opciones tipo "chip" (Hoy / Mañana / …), área táctil ≥44px.
export function Chips({ opciones, value, onChange }) {
  return (
    <div className="flex flex-wrap gap-2">
      {opciones.map(o => {
        const activo = value === o.value
        return (
          <button key={o.value} type="button" onClick={() => onChange(o.value)}
            className="px-4 rounded-xl text-sm font-semibold"
            style={{
              minHeight: 44,
              background: activo ? 'var(--amber-dim)' : 'var(--bg-elevated)',
              color: activo ? 'var(--amber)' : 'var(--text)',
              border: `1px solid ${activo ? 'rgba(255,149,0,0.4)' : 'var(--border)'}`,
            }}>
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function ErrorBox({ children }) {
  if (!children) return null
  return (
    <p role="alert" className="text-sm rounded-xl px-3 py-2 mb-3"
      style={{ background: 'var(--red-dim)', color: 'var(--red)', border: '1px solid rgba(255,69,96,0.3)' }}>
      {children}
    </p>
  )
}
