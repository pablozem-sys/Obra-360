import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, Loader2, Paperclip, Receipt, X, FileText, PackageCheck } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { getSignedDocUrl } from '../../lib/supabase'
import PedirMaterialesSheet from './PedirMaterialesSheet'
import MarcarLlegoSheet from './MarcarLlegoSheet'
import {
  getSolicitudesObra, cancelarSolicitud, adjuntarFactura,
  itemsEnLinea, preguntarSiLlego, formatFechaCorta, formatFechaHora, urgencia, ESTADOS_SOLICITUD,
} from '../../lib/materiales'

const PENDIENTES = ['por_revisar', 'solicitado', 'comprado', 'recibido_parcial']

// Sección "Materiales" del detalle de la obra.
export default function MaterialesObra({ obraId }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [lista, setLista] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [vista, setVista] = useState('pendientes')
  const [pedirOpen, setPedirOpen] = useState(false)
  const [llego, setLlego] = useState(null)
  const [ocupado, setOcupado] = useState(null) // id en proceso
  const [confirmCancel, setConfirmCancel] = useState(null)
  const [aviso, setAviso] = useState('')
  const fileRef = useRef()
  const adjuntarA = useRef(null)

  const cargar = useCallback(async () => {
    setLoading(true); setError('')
    try { setLista(await getSolicitudesObra(obraId)) } catch (e) {
      setError(e?.message?.includes('Failed to fetch') ? 'Sin conexión.' : (e?.message || 'No se pudo cargar'))
    } finally { setLoading(false) }
  }, [obraId])

  useEffect(() => { cargar() }, [cargar])
  useEffect(() => { if (!aviso) return; const t = setTimeout(() => setAviso(''), 3500); return () => clearTimeout(t) }, [aviso])

  const pendientes = lista.filter(s => PENDIENTES.includes(s.estado))
  const recibidos = lista.filter(s => s.estado === 'recibido')
  const mostrados = vista === 'pendientes' ? pendientes : recibidos

  const elegirFactura = (s) => { adjuntarA.current = s; fileRef.current?.click() }
  const onFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    const s = adjuntarA.current
    if (!file || !s) return
    setOcupado(s.id); setError('')
    try { await adjuntarFactura({ solicitud: s, file, userId: user?.id }); setAviso('Factura adjuntada.'); cargar() } catch (err) {
      setError(err?.message?.includes('Failed to fetch') ? 'Sin conexión: la factura no se subió.' : (err?.message || 'No se pudo subir la factura'))
    } finally { setOcupado(null) }
  }

  const verFactura = async (adj) => {
    try { const url = await getSignedDocUrl(adj.archivo_url); if (url) window.open(url, '_blank', 'noopener') } catch {
      setError('No se pudo abrir la factura')
    }
  }

  const cancelar = async (s) => {
    setOcupado(s.id); setError('')
    try { await cancelarSolicitud({ id: s.id, userId: user?.id }); setConfirmCancel(null); setAviso('Pedido cancelado.'); cargar() } catch (err) {
      setError(err?.message || 'No se pudo cancelar')
    } finally { setOcupado(null) }
  }

  const registrarEgreso = (s) => navigate('/gastos/nuevo', {
    state: { obraId, proveedor: s.proveedor?.nombre || '', solicitudId: s.id, categoria: 'materiales' },
  })

  return (
    <div className="card p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="section-title">Materiales</h2>
        <button className="btn-primary" style={{ minHeight: 44 }} onClick={() => setPedirOpen(true)}>
          <Plus size={15} /> Pedir
        </button>
      </div>

      <div className="flex gap-1 p-1 rounded-xl mb-3" role="tablist" style={{ background: 'var(--bg-elevated)' }}>
        {[['pendientes', `Pendientes (${pendientes.length})`], ['recibidos', `Recibidos (${recibidos.length})`]].map(([id, label]) => (
          <button key={id} role="tab" aria-selected={vista === id} onClick={() => setVista(id)}
            className="flex-1 rounded-lg text-xs font-semibold"
            style={{
              minHeight: 44,
              background: vista === id ? 'var(--bg-card)' : 'transparent',
              color: vista === id ? 'var(--amber)' : 'var(--muted)',
            }}>{label}</button>
        ))}
      </div>

      {aviso && <p role="status" className="text-sm rounded-xl px-3 py-2 mb-3" style={{ background: 'var(--green-dim)', color: 'var(--green)' }}>{aviso}</p>}
      {error && (
        <p role="alert" className="text-sm rounded-xl px-3 py-2 mb-3 flex items-center justify-between gap-2" style={{ background: 'var(--red-dim)', color: 'var(--red)' }}>
          {error} <button className="underline" style={{ minHeight: 44 }} onClick={cargar}>Reintentar</button>
        </p>
      )}

      <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={onFile} />

      {loading && lista.length === 0 ? (
        <div className="flex justify-center py-6"><Loader2 className="animate-spin" style={{ color: 'var(--muted)' }} /></div>
      ) : mostrados.length === 0 ? (
        <p className="text-sm py-4 text-center" style={{ color: 'var(--muted)' }}>
          {vista === 'pendientes' ? 'No hay pedidos pendientes.' : 'Todavía no llega nada.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {mostrados.map(s => {
            const est = ESTADOS_SOLICITUD[s.estado]
            const u = urgencia(s)
            const puedeLlegar = ['solicitado', 'comprado', 'recibido_parcial'].includes(s.estado)
            const puedeCancelar = ['por_revisar', 'solicitado', 'comprado'].includes(s.estado)
            return (
              <li key={s.id} className="rounded-xl p-3" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md" style={{ color: est.color, background: est.bg }}>{est.label}</span>
                  {preguntarSiLlego(s) && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md" style={{ color: 'var(--orange)', background: 'var(--orange-dim)' }}>¿llegó?</span>}
                  {s.estado === 'solicitado' && s.fecha_necesaria && <span className="text-[11px]" style={{ color: u.color }}>Para {u.label.toLowerCase() === 'atrasada' ? formatFechaCorta(s.fecha_necesaria) + ' (atrasada)' : u.label}</span>}
                  {s.estado === 'comprado' && s.fecha_estimada_llegada && !preguntarSiLlego(s) && <span className="text-[11px]" style={{ color: 'var(--muted)' }}>Llega {formatFechaCorta(s.fecha_estimada_llegada)}</span>}
                </div>
                {s.estado === 'por_revisar'
                  ? <p className="text-sm italic" style={{ color: 'var(--text)' }}>“{s.texto_original}”</p>
                  : <p className="text-sm" style={{ color: 'var(--text)' }}>
                      {s.estado === 'recibido_parcial' && <span style={{ color: 'var(--orange)' }}>Falta: </span>}
                      {itemsEnLinea(s.items, { soloFaltante: s.estado === 'recibido_parcial' })}
                    </p>}
                <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
                  Pidió {s.solicitante?.nombre ?? '—'} · {formatFechaHora(s.created_at)}
                  {s.proveedor?.nombre ? ` · ${s.proveedor.nombre}` : ''}
                  {s.estado === 'recibido' && s.receptor?.nombre ? ` · recibió ${s.receptor.nombre}` : ''}
                </p>

                {s.adjuntos?.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {s.adjuntos.map((a, i) => (
                      <button key={a.id} className="btn-ghost" style={{ minHeight: 44 }} onClick={() => verFactura(a)}>
                        <FileText size={14} /> Factura {s.adjuntos.length > 1 ? i + 1 : ''}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 mt-2">
                  {puedeLlegar && (
                    <button className="btn-secondary" style={{ minHeight: 44 }} onClick={() => setLlego(s)}>
                      <PackageCheck size={15} /> Marcar llegó
                    </button>
                  )}
                  {s.estado !== 'por_revisar' && (
                    <button className="btn-secondary" style={{ minHeight: 44 }} disabled={ocupado === s.id} onClick={() => elegirFactura(s)}>
                      {ocupado === s.id ? <Loader2 size={15} className="animate-spin" /> : <Paperclip size={15} />} Adjuntar factura
                    </button>
                  )}
                  {['comprado', 'recibido_parcial', 'recibido'].includes(s.estado) && (
                    <button className="btn-secondary" style={{ minHeight: 44 }} onClick={() => registrarEgreso(s)}>
                      <Receipt size={15} /> Registrar como egreso
                    </button>
                  )}
                  {puedeCancelar && (confirmCancel === s.id ? (
                    <span className="flex items-center gap-2">
                      <button className="btn-secondary" style={{ minHeight: 44, color: 'var(--red)' }} disabled={ocupado === s.id} onClick={() => cancelar(s)}>Sí, cancelar</button>
                      <button className="btn-ghost" style={{ minHeight: 44 }} onClick={() => setConfirmCancel(null)}>No</button>
                    </span>
                  ) : (
                    <button className="btn-ghost" style={{ minHeight: 44 }} onClick={() => setConfirmCancel(s.id)}>
                      <X size={15} /> Cancelar
                    </button>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <PedirMaterialesSheet open={pedirOpen} obraFija={obraId} onClose={() => setPedirOpen(false)}
        onSaved={() => { setPedirOpen(false); setAviso('Listo, quedó en la lista de compras.'); cargar() }} />
      <MarcarLlegoSheet open={!!llego} solicitud={llego} onClose={() => setLlego(null)}
        onSaved={estado => { setLlego(null); setAviso(estado === 'recibido' ? 'Listo, llegó todo.' : 'Listo. Lo que faltó volvió a Por comprar.'); cargar() }} />
    </div>
  )
}
