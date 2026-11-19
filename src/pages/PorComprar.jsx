import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { ShoppingCart, Plus, Loader2, RefreshCw, Check, Truck, PackageCheck } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import PedirMaterialesSheet from '../components/materiales/PedirMaterialesSheet'
import MarcarCompradoSheet from '../components/materiales/MarcarCompradoSheet'
import MarcarLlegoSheet from '../components/materiales/MarcarLlegoSheet'
import {
  getSolicitudesPorComprar, getSolicitudesEnCamino, getSolicitudesRecibidas,
  urgencia, itemsEnLinea, preguntarSiLlego, formatFechaCorta, formatFechaHora, ESTADOS_SOLICITUD,
} from '../lib/materiales'

const TABS = [
  { id: 'por_comprar', label: 'Por comprar', icon: ShoppingCart, cargar: getSolicitudesPorComprar },
  { id: 'en_camino', label: 'En camino', icon: Truck, cargar: getSolicitudesEnCamino },
  { id: 'recibidos', label: 'Recibidos', icon: PackageCheck, cargar: getSolicitudesRecibidas },
]

function Etiqueta({ color, bg, children }) {
  return (
    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap" style={{ color, background: bg }}>
      {children}
    </span>
  )
}

function Tarjeta({ s, tab, seleccionada, onToggle, onCompletar, onLlego }) {
  const u = urgencia(s)
  const est = ESTADOS_SOLICITUD[s.estado]
  const seleccionable = tab === 'por_comprar' && s.estado !== 'por_revisar'
  const linea = itemsEnLinea(s.items, { soloFaltante: s.estado === 'recibido_parcial' })

  return (
    <li className="card flex items-stretch overflow-hidden"
      style={{ borderColor: seleccionada ? 'rgba(255,149,0,0.5)' : u.grupo === 0 && tab === 'por_comprar' ? 'rgba(255,69,96,0.35)' : undefined }}>
      {seleccionable && (
        <label className="flex items-center justify-center cursor-pointer" style={{ width: 52, minHeight: 44 }}>
          <input type="checkbox" className="sr-only" checked={seleccionada} onChange={() => onToggle(s.id)}
            aria-label={`Seleccionar pedido de ${s.obra?.nombre ?? 'obra'}`} />
          <span className="flex items-center justify-center rounded-lg"
            style={{
              width: 26, height: 26,
              border: `2px solid ${seleccionada ? 'var(--amber)' : 'var(--border-light)'}`,
              background: seleccionada ? 'var(--amber)' : 'transparent',
            }}>
            {seleccionada && <Check size={16} color="#000" strokeWidth={3} />}
          </span>
        </label>
      )}
      <div className="flex-1 min-w-0 py-3 pr-3" style={{ paddingLeft: seleccionable ? 0 : 14 }}>
        <div className="flex items-center justify-between gap-2 mb-1">
          <p className="text-sm font-semibold truncate" style={{ color: 'var(--text)' }}>
            {s.obra?.nombre ?? 'Sin obra'}
          </p>
          {tab === 'por_comprar' && <Etiqueta color={u.color} bg={u.bg}>{u.label}</Etiqueta>}
          {tab === 'en_camino' && (preguntarSiLlego(s)
            ? <Etiqueta color="var(--orange)" bg="var(--orange-dim)">¿llegó?</Etiqueta>
            : s.fecha_estimada_llegada && <Etiqueta color="var(--blue)" bg="var(--blue-dim)">Llega {formatFechaCorta(s.fecha_estimada_llegada)}</Etiqueta>)}
        </div>

        {s.estado === 'por_revisar' ? (
          <p className="text-sm italic" style={{ color: 'var(--text)', whiteSpace: 'pre-wrap' }}>“{s.texto_original || 'Sin texto'}”</p>
        ) : (
          <p className="text-sm" style={{ color: 'var(--text)' }}>
            {s.estado === 'recibido_parcial' && <span style={{ color: 'var(--orange)' }}>Falta: </span>}
            {linea || '—'}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-xs" style={{ color: 'var(--muted)' }}>
          <span>Pidió {s.solicitante?.nombre ?? '—'}</span>
          {s.canal === 'whatsapp' && <span>· WhatsApp</span>}
          {s.canal === 'externo' && <span>· por fuera</span>}
          {s.proveedor?.nombre && <span>· {s.proveedor.nombre}</span>}
          {(s.estado === 'por_revisar' || s.estado === 'recibido_parcial') && <Etiqueta color={est.color} bg={est.bg}>{est.label}</Etiqueta>}
          {tab === 'recibidos' && s.recibido_at && <span>· llegó {formatFechaHora(s.recibido_at)}</span>}
        </div>
        {s.nota && <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>Nota: {s.nota}</p>}

        {s.estado === 'por_revisar' && (
          <button className="btn-secondary mt-2" style={{ minHeight: 44 }} onClick={() => onCompletar(s)}>Completar</button>
        )}
        {tab === 'en_camino' && (
          <button className="btn-secondary mt-2" style={{ minHeight: 44 }} onClick={() => onLlego(s)}>Marcar llegó</button>
        )}
      </div>
    </li>
  )
}

export default function PorComprar() {
  const { user } = useAuth()
  const [tab, setTab] = useState('por_comprar')
  const [lista, setLista] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [seleccion, setSeleccion] = useState(() => new Set())
  const [aviso, setAviso] = useState('')

  const [pedir, setPedir] = useState(null) // { modo, solicitud? }
  const [comprarOpen, setComprarOpen] = useState(false)
  const [llego, setLlego] = useState(null)

  const cargar = useCallback(async (t = tab) => {
    setLoading(true); setError('')
    try {
      const fn = TABS.find(x => x.id === t).cargar
      setLista(await fn())
    } catch (e) {
      setError(e?.message?.includes('Failed to fetch') ? 'Sin conexión. Toca Reintentar.' : (e?.message || 'No se pudo cargar'))
    } finally {
      setLoading(false)
    }
  }, [tab])

  useEffect(() => { setSeleccion(new Set()); cargar(tab) }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!aviso) return
    const t = setTimeout(() => setAviso(''), 3500)
    return () => clearTimeout(t)
  }, [aviso])

  const toggle = id => setSeleccion(prev => {
    const n = new Set(prev)
    n.has(id) ? n.delete(id) : n.add(id)
    return n
  })

  const seleccionadas = useMemo(() => lista.filter(s => seleccion.has(s.id)), [lista, seleccion])

  const tras = (msg) => { setAviso(msg); setSeleccion(new Set()); cargar(tab) }

  return (
    <div className="pb-24">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h1 className="font-display font-bold text-xl" style={{ color: 'var(--text)', letterSpacing: '-0.03em' }}>Por comprar</h1>
          <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>Pedidos de materiales de todas las obras</p>
        </div>
        <button className="btn-ghost" style={{ minHeight: 44, minWidth: 44 }} onClick={() => cargar(tab)} aria-label="Actualizar">
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div className="flex gap-2 mb-4">
        <button className="btn-primary flex-1 justify-center" style={{ minHeight: 44 }} onClick={() => setPedir({ modo: 'nuevo' })}>
          <Plus size={16} /> Pedir materiales
        </button>
        <button className="btn-secondary flex-1 justify-center" style={{ minHeight: 44 }} onClick={() => setPedir({ modo: 'externo' })}>
          Pedido por fuera
        </button>
      </div>

      <div className="flex gap-1 p-1 rounded-xl mb-4" role="tablist" style={{ background: 'var(--bg-elevated)' }}>
        {TABS.map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className="flex-1 rounded-lg text-xs font-semibold"
            style={{
              minHeight: 44,
              background: tab === t.id ? 'var(--bg-card)' : 'transparent',
              color: tab === t.id ? 'var(--amber)' : 'var(--muted)',
              border: tab === t.id ? '1px solid var(--border-light)' : '1px solid transparent',
            }}>
            {t.label}
          </button>
        ))}
      </div>

      {aviso && (
        <p role="status" className="text-sm rounded-xl px-3 py-2 mb-3" style={{ background: 'var(--green-dim)', color: 'var(--green)' }}>{aviso}</p>
      )}

      {error ? (
        <div className="card p-4 text-center">
          <p className="text-sm mb-3" style={{ color: 'var(--red)' }}>{error}</p>
          <button className="btn-secondary" style={{ minHeight: 44 }} onClick={() => cargar(tab)}>Reintentar</button>
        </div>
      ) : loading && lista.length === 0 ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin" style={{ color: 'var(--muted)' }} /></div>
      ) : lista.length === 0 ? (
        <div className="card p-6 text-center text-sm" style={{ color: 'var(--muted)' }}>
          {tab === 'por_comprar' ? 'No hay nada por comprar.' : tab === 'en_camino' ? 'No hay pedidos en camino.' : 'Nada recibido en los últimos 30 días.'}
        </div>
      ) : (
        <ul className="space-y-2">
          {lista.map(s => (
            <Tarjeta key={s.id} s={s} tab={tab} seleccionada={seleccion.has(s.id)} onToggle={toggle}
              onCompletar={sol => setPedir({ modo: 'completar', solicitud: sol })}
              onLlego={setLlego} />
          ))}
        </ul>
      )}

      {/* Portal: .page-enter deja un transform que ancla los fixed a la página */}
      {tab === 'por_comprar' && seleccion.size > 0 && createPortal(
        <div className="fixed left-0 right-0 lg:left-60 px-4 lg:bottom-6" style={{ zIndex: 50, bottom: 'calc(84px + env(safe-area-inset-bottom))' }}>
          <div className="max-w-3xl mx-auto">
            <button className="btn-primary w-full justify-center" style={{ minHeight: 52, boxShadow: '0 8px 30px rgba(0,0,0,0.5)' }}
              onClick={() => setComprarOpen(true)}>
              <Check size={18} /> Marcar {seleccion.size} como {seleccion.size === 1 ? 'comprado' : 'comprados'}
            </button>
          </div>
        </div>,
        document.body
      )}

      <PedirMaterialesSheet open={!!pedir} modo={pedir?.modo} solicitud={pedir?.solicitud}
        onClose={() => setPedir(null)}
        onSaved={() => {
          const m = pedir?.modo
          setPedir(null)
          tras(m === 'completar' ? 'Listo, quedó por comprar.' : m === 'externo' ? 'Listo, quedó en camino.' : 'Listo, quedó en la lista.')
        }} />

      <MarcarCompradoSheet open={comprarOpen} solicitudes={seleccionadas} userId={user?.id}
        onClose={() => setComprarOpen(false)}
        onSaved={n => { setComprarOpen(false); tras(`Listo, ${n} ${n === 1 ? 'pedido marcado' : 'pedidos marcados'} como comprado.`) }} />

      <MarcarLlegoSheet open={!!llego} solicitud={llego}
        onClose={() => setLlego(null)}
        onSaved={estado => { setLlego(null); tras(estado === 'recibido' ? 'Listo, llegó todo.' : 'Listo. Lo que faltó volvió a Por comprar.') }} />

      <p className="text-xs mt-6 text-center" style={{ color: 'var(--subtle)' }}>
        También puedes ver los materiales de cada obra en <Link to="/obras" style={{ color: 'var(--muted)', textDecoration: 'underline' }}>Obras</Link>.
      </p>
    </div>
  )
}
