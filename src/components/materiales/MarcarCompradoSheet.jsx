import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import BottomSheet, { Chips, ErrorBox } from './BottomSheet'
import ProveedorSelect, { resolverProveedor } from './ProveedorSelect'
import { getProviders } from '../../lib/supabase'
import { marcarComprado, getProveedorSugerido, hoyISO, sumarDias } from '../../lib/materiales'

// Marca 1..N solicitudes como compradas en un solo UPDATE.
export default function MarcarCompradoSheet({ open, onClose, onSaved, solicitudes, userId }) {
  const [providers, setProviders] = useState([])
  const [providerId, setProviderId] = useState('')
  const [provNuevo, setProvNuevo] = useState('')
  const [sugerido, setSugerido] = useState(false)
  const [llegadaOp, setLlegadaOp] = useState('nada')
  const [llegadaOtra, setLlegadaOtra] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError(''); setSaving(false); setProviderId(''); setProvNuevo(''); setSugerido(false)
    setLlegadaOp('nada'); setLlegadaOtra('')
    getProviders().then(setProviders).catch(() => {})
    const primerMaterial = solicitudes?.[0]?.items?.[0]?.material
    if (primerMaterial) {
      getProveedorSugerido(primerMaterial)
        .then(id => { if (id) { setProviderId(prev => prev || id); setSugerido(true) } })
        .catch(() => {})
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const n = solicitudes?.length ?? 0

  const confirmar = async () => {
    if (llegadaOp === 'otra' && !llegadaOtra) { setError('Elige la fecha de llegada'); return }
    setSaving(true); setError('')
    try {
      const hoy = hoyISO()
      const fecha = llegadaOp === 'hoy' ? hoy : llegadaOp === 'manana' ? sumarDias(hoy, 1) : llegadaOp === 'otra' ? llegadaOtra : null
      const provId = await resolverProveedor(providerId, provNuevo)
      const actualizadas = await marcarComprado({ ids: solicitudes.map(s => s.id), userId, providerId: provId, fechaEstimadaLlegada: fecha })
      onSaved?.(actualizadas)
    } catch (e) {
      setError(e?.message?.includes('Failed to fetch') ? 'Sin conexión. No se marcó nada; intenta de nuevo.' : (e?.message || 'No se pudo guardar'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose}
      title={n === 1 ? 'Marcar comprado' : `Marcar ${n} como comprados`}
      footer={
        <button className="btn-primary w-full justify-center" style={{ minHeight: 48 }} disabled={saving || n === 0} onClick={confirmar}>
          {saving ? <><Loader2 size={16} className="animate-spin" /> Guardando…</> : 'Confirmar compra'}
        </button>
      }>
      <ErrorBox>{error}</ErrorBox>
      <div className="space-y-4">
        <div>
          <ProveedorSelect providers={providers} value={providerId} onChange={v => { setProviderId(v); setSugerido(false) }} nuevo={provNuevo} onNuevo={setProvNuevo} />
          {sugerido && providerId && (
            <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>Sugerido: a quien se le compró esto la última vez.</p>
          )}
        </div>
        <div>
          <label className="label">¿Cuándo llega? <span className="normal-case font-normal" style={{ color: 'var(--subtle)' }}>(opcional)</span></label>
          <Chips value={llegadaOp} onChange={setLlegadaOp} opciones={[
            { value: 'hoy', label: 'Hoy' }, { value: 'manana', label: 'Mañana' },
            { value: 'otra', label: 'Otra fecha' }, { value: 'nada', label: 'No sé' },
          ]} />
          {llegadaOp === 'otra' && (
            <input type="date" className="input mt-2" style={{ minHeight: 44 }} value={llegadaOtra} onChange={e => setLlegadaOtra(e.target.value)} />
          )}
        </div>
      </div>
    </BottomSheet>
  )
}
