import { useEffect, useState } from 'react'
import { Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'
import BottomSheet, { ErrorBox } from './BottomSheet'
import { registrarLlegada } from '../../lib/materiales'

// "Sí, todo" o "Faltó algo" (cantidad total recibida por ítem).
export default function MarcarLlegoSheet({ open, onClose, onSaved, solicitud }) {
  const [modo, setModo] = useState(null) // null | 'parcial'
  const [cantidades, setCantidades] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open || !solicitud) return
    setModo(null); setError(''); setSaving(false)
    setCantidades(Object.fromEntries((solicitud.items || []).map(it => [it.id, String(Number(it.cantidad_recibida) > 0 ? it.cantidad_recibida : it.cantidad)])))
  }, [open, solicitud])

  const guardar = async (todo) => {
    setSaving(true); setError('')
    try {
      let recibidos = null
      if (!todo) {
        recibidos = (solicitud.items || []).map(it => {
          const v = Number(String(cantidades[it.id] ?? '').replace(',', '.'))
          return { id: it.id, cantidad_recibida: Number.isFinite(v) && v >= 0 ? v : 0 }
        })
      }
      const estado = await registrarLlegada(solicitud.id, recibidos)
      onSaved?.(estado)
    } catch (e) {
      setError(e?.message?.includes('Failed to fetch') ? 'Sin conexión. No se guardó; intenta de nuevo.' : (e?.message || 'No se pudo guardar'))
    } finally {
      setSaving(false)
    }
  }

  if (!solicitud) return null

  return (
    <BottomSheet open={open} onClose={onClose} title={`¿Llegó? · ${solicitud.obra?.nombre ?? ''}`}
      footer={modo === 'parcial' ? (
        <button className="btn-primary w-full justify-center" style={{ minHeight: 48 }} disabled={saving} onClick={() => guardar(false)}>
          {saving ? <><Loader2 size={16} className="animate-spin" /> Guardando…</> : 'Guardar lo que llegó'}
        </button>
      ) : null}>
      <ErrorBox>{error}</ErrorBox>
      {modo !== 'parcial' ? (
        <div className="flex flex-col gap-3">
          <button className="btn-primary justify-center" style={{ minHeight: 56 }} disabled={saving} onClick={() => guardar(true)}>
            {saving ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={18} />} Sí, llegó todo
          </button>
          <button className="btn-secondary justify-center" style={{ minHeight: 56 }} disabled={saving} onClick={() => setModo('parcial')}>
            <AlertTriangle size={18} style={{ color: 'var(--orange)' }} /> Faltó algo
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--muted)' }}>¿Cuánto llegó en total de cada cosa?</p>
          {(solicitud.items || []).map(it => (
            <div key={it.id} className="flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm truncate" style={{ color: 'var(--text)' }}>{it.material}</p>
                <p className="text-xs" style={{ color: 'var(--muted)' }}>de {Number(it.cantidad)} {it.unidad || ''}</p>
              </div>
              <input className="input text-right" style={{ width: 110, minHeight: 44 }} inputMode="decimal"
                aria-label={`Cantidad recibida de ${it.material}`}
                value={cantidades[it.id] ?? ''} onChange={e => setCantidades(p => ({ ...p, [it.id]: e.target.value }))} />
            </div>
          ))}
        </div>
      )}
    </BottomSheet>
  )
}
