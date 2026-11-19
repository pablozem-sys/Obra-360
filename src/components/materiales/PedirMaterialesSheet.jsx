import { useEffect, useMemo, useState } from 'react'
import { Plus, Trash2, Loader2 } from 'lucide-react'
import BottomSheet, { Chips, ErrorBox } from './BottomSheet'
import ProveedorSelect, { resolverProveedor } from './ProveedorSelect'
import { getObrasActivas, getProviders } from '../../lib/supabase'
import {
  crearSolicitud, completarSolicitud, getAbiertasRecientesObra,
  hoyISO, sumarDias, viernesDeEstaSemana, itemsEnLinea, formatFechaHora,
} from '../../lib/materiales'

const ITEM_VACIO = () => ({ material: '', cantidad: '', unidad: '' })

function fechaAOpcion(iso) {
  if (!iso) return 'sin'
  const hoy = hoyISO()
  if (iso === hoy) return 'hoy'
  if (iso === sumarDias(hoy, 1)) return 'manana'
  if (iso === viernesDeEstaSemana(hoy)) return 'semana'
  return 'otra'
}

function opcionAFecha(op, otra) {
  const hoy = hoyISO()
  if (op === 'hoy') return hoy
  if (op === 'manana') return sumarDias(hoy, 1)
  if (op === 'semana') return viernesDeEstaSemana(hoy)
  if (op === 'otra') return otra || null
  return null
}

/**
 * modo: 'nuevo' | 'completar' (solicitud por_revisar) | 'externo' (pedido por fuera, nace comprado)
 * obraFija: project_id cuando se abre desde el detalle de la obra.
 */
export default function PedirMaterialesSheet({ open, onClose, onSaved, modo = 'nuevo', solicitud = null, obraFija = null }) {
  const [obras, setObras] = useState([])
  const [providers, setProviders] = useState([])
  const [cargaError, setCargaError] = useState('')

  const [obraId, setObraId] = useState('')
  const [items, setItems] = useState([ITEM_VACIO()])
  const [fechaOp, setFechaOp] = useState('sin')
  const [fechaOtra, setFechaOtra] = useState('')
  const [nota, setNota] = useState('')
  const [providerId, setProviderId] = useState('')
  const [provNuevo, setProvNuevo] = useState('')
  const [llegadaOp, setLlegadaOp] = useState('nada')
  const [llegadaOtra, setLlegadaOtra] = useState('')

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [recientes, setRecientes] = useState(null) // null = no revisado aún

  // Reinicia el formulario solo al abrir (si falla el guardado, lo escrito se mantiene).
  useEffect(() => {
    if (!open) return
    setError(''); setRecientes(null); setSaving(false)
    setObraId(solicitud?.project_id || obraFija || '')
    setItems(solicitud?.items?.length
      ? solicitud.items.map(it => ({ material: it.material, cantidad: String(it.cantidad), unidad: it.unidad || '' }))
      : [ITEM_VACIO()])
    const op = fechaAOpcion(solicitud?.fecha_necesaria)
    setFechaOp(op); setFechaOtra(op === 'otra' ? solicitud.fecha_necesaria : '')
    setNota(solicitud?.nota || '')
    setProviderId(''); setProvNuevo(''); setLlegadaOp('nada'); setLlegadaOtra('')

    setCargaError('')
    getObrasActivas()
      .then(lista => setObras(lista.filter(o => o.estado !== 'cotizada' || o.id === (solicitud?.project_id || obraFija))))
      .catch(() => setCargaError('No se pudieron cargar las obras. Revisa la señal y vuelve a abrir.'))
    if (modo === 'externo') getProviders().then(setProviders).catch(() => {})
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const titulo = modo === 'completar' ? 'Completar pedido' : modo === 'externo' ? 'Pedido por fuera' : 'Pedir materiales'
  const obraNombre = useMemo(() => obras.find(o => o.id === obraId)?.nombre, [obras, obraId])

  const setItem = (i, k, v) => setItems(prev => prev.map((it, j) => (j === i ? { ...it, [k]: v } : it)))

  const validar = () => {
    if (!obraId) return 'Elige la obra'
    const validos = items.filter(it => it.material.trim() && Number(String(it.cantidad).replace(',', '.')) > 0)
    if (validos.length === 0) return 'Agrega al menos un material con cantidad'
    if (items.some(it => it.material.trim() && !(Number(String(it.cantidad).replace(',', '.')) > 0))) return 'Falta la cantidad de algún material'
    if (fechaOp === 'otra' && !fechaOtra) return 'Elige la fecha'
    return ''
  }

  const guardar = async ({ saltarDuplicados = false } = {}) => {
    const msg = validar()
    if (msg) { setError(msg); return }
    setError('')
    setSaving(true)
    try {
      // "¿Es otro pedido o ya está acá?" — solo para pedidos nuevos.
      if (modo === 'nuevo' && !saltarDuplicados) {
        let abiertas = []
        try { abiertas = await getAbiertasRecientesObra(obraId) } catch { /* sin señal: no bloquea */ }
        if (abiertas.length > 0) { setRecientes(abiertas); setSaving(false); return }
      }
      const fechaNecesaria = opcionAFecha(fechaOp, fechaOtra)
      if (modo === 'completar') {
        await completarSolicitud({ id: solicitud.id, projectId: obraId, items, fechaNecesaria, nota })
      } else if (modo === 'externo') {
        const provId = await resolverProveedor(providerId, provNuevo)
        await crearSolicitud({
          projectId: obraId, items, fechaNecesaria, nota, externo: true,
          providerId: provId, fechaEstimadaLlegada: opcionAFecha(llegadaOp === 'nada' ? 'sin' : llegadaOp, llegadaOtra),
        })
      } else {
        await crearSolicitud({ projectId: obraId, items, fechaNecesaria, nota })
      }
      onSaved?.()
    } catch (e) {
      setError(e?.message?.includes('Failed to fetch')
        ? 'Sin conexión. No se guardó; lo escrito sigue acá, intenta de nuevo.'
        : (e?.message || 'No se pudo guardar. Intenta de nuevo.'))
      setRecientes(null)
    } finally {
      setSaving(false)
    }
  }

  const footer = recientes?.length ? (
    <div className="flex flex-col gap-2">
      <button className="btn-primary justify-center" style={{ minHeight: 48 }} disabled={saving}
        onClick={() => guardar({ saltarDuplicados: true })}>
        {saving ? <Loader2 size={16} className="animate-spin" /> : null} Es otro pedido, guardar
      </button>
      <button className="btn-secondary justify-center" style={{ minHeight: 48 }} onClick={onClose}>
        Ya está acá, no guardar
      </button>
    </div>
  ) : (
    <button className="btn-primary w-full justify-center" style={{ minHeight: 48 }} disabled={saving} onClick={() => guardar()}>
      {saving ? <><Loader2 size={16} className="animate-spin" /> Guardando…</> :
        modo === 'completar' ? 'Pasar a por comprar' : modo === 'externo' ? 'Guardar como comprado' : 'Pedir'}
    </button>
  )

  return (
    <BottomSheet open={open} onClose={onClose} title={titulo} footer={footer}>
      <ErrorBox>{cargaError}</ErrorBox>
      <ErrorBox>{error}</ErrorBox>

      {recientes?.length ? (
        <div>
          <p className="text-sm mb-3" style={{ color: 'var(--text)' }}>
            Ya hay {recientes.length === 1 ? 'un pedido abierto' : `${recientes.length} pedidos abiertos`} de <b>{obraNombre}</b> en los últimos 7 días. ¿Es otro pedido o ya está acá?
          </p>
          <ul className="space-y-2">
            {recientes.map(r => (
              <li key={r.id} className="card px-3 py-2 text-sm">
                <p style={{ color: 'var(--muted)' }} className="text-xs">
                  {formatFechaHora(r.created_at)} · {r.estado === 'comprado' ? 'en camino' : r.estado === 'recibido_parcial' ? 'llegó incompleto' : 'por comprar'}
                </p>
                <p style={{ color: 'var(--text)' }}>{r.estado === 'recibido_parcial' ? 'Falta: ' : ''}{itemsEnLinea(r.items, { soloFaltante: r.estado === 'recibido_parcial' })}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="space-y-4">
          {solicitud?.texto_original && (
            <div className="rounded-xl px-3 py-2 text-sm" style={{ background: 'var(--violet-dim)', color: 'var(--text)' }}>
              <p className="text-xs mb-1" style={{ color: 'var(--violet)' }}>Mensaje original</p>
              <p style={{ whiteSpace: 'pre-wrap' }}>{solicitud.texto_original}</p>
            </div>
          )}

          <div>
            <label className="label">Obra</label>
            <select aria-label="Obra" className="select" style={{ minHeight: 44 }} value={obraId} disabled={!!obraFija}
              onChange={e => setObraId(e.target.value)}>
              <option value="">Elige la obra…</option>
              {obras.map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}
            </select>
          </div>

          <div>
            <label className="label">Materiales</label>
            <div className="space-y-2">
              {items.map((it, i) => (
                <div key={i} className="rounded-xl p-2" style={{ background: 'var(--bg-elevated)' }}>
                  <input className="input mb-2" style={{ minHeight: 44 }} placeholder="Material (ej. cemento)"
                    value={it.material} onChange={e => setItem(i, 'material', e.target.value)} />
                  <div className="flex gap-2">
                    <input className="input" style={{ minHeight: 44, flex: 1 }} inputMode="decimal" placeholder="Cantidad"
                      value={it.cantidad} onChange={e => setItem(i, 'cantidad', e.target.value)} />
                    <input className="input" style={{ minHeight: 44, flex: 1 }} placeholder="Unidad (sacos, m…)"
                      value={it.unidad} onChange={e => setItem(i, 'unidad', e.target.value)} />
                    {items.length > 1 && (
                      <button type="button" aria-label="Quitar material" onClick={() => setItems(p => p.filter((_, j) => j !== i))}
                        className="flex items-center justify-center rounded-xl" style={{ width: 44, minHeight: 44, color: 'var(--red)' }}>
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <button type="button" className="btn-ghost mt-2" style={{ minHeight: 44 }} onClick={() => setItems(p => [...p, ITEM_VACIO()])}>
              <Plus size={16} /> Otro material
            </button>
          </div>

          <div>
            <label className="label">¿Para cuándo?</label>
            <Chips value={fechaOp} onChange={setFechaOp} opciones={[
              { value: 'hoy', label: 'Hoy' }, { value: 'manana', label: 'Mañana' },
              { value: 'semana', label: 'Esta semana' }, { value: 'sin', label: 'Sin fecha' },
              ...(fechaOp === 'otra' ? [{ value: 'otra', label: 'Otra fecha' }] : []),
            ]} />
            {fechaOp === 'otra' && (
              <input type="date" className="input mt-2" style={{ minHeight: 44 }} value={fechaOtra} onChange={e => setFechaOtra(e.target.value)} />
            )}
          </div>

          {modo === 'externo' && (
            <>
              <ProveedorSelect providers={providers} value={providerId} onChange={setProviderId} nuevo={provNuevo} onNuevo={setProvNuevo} />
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
            </>
          )}

          <div>
            <label className="label">Nota <span className="normal-case font-normal" style={{ color: 'var(--subtle)' }}>(opcional)</span></label>
            <textarea className="input" rows={2} value={nota} onChange={e => setNota(e.target.value)} placeholder="Ej. dejar en bodega" />
          </div>
        </div>
      )}
    </BottomSheet>
  )
}
