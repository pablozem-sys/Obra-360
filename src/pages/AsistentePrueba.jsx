import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2, Play, Send, Square, XCircle } from 'lucide-react'
import { getConsultasPorRevisar, getDatosExamen, marcarRevisada, preguntarAsistente } from '../lib/asistente'
import { construirCasos, evaluarCaso } from '../lib/asistenteExamen'
import { localDateString } from '../lib/supabase'
import { formatCLP } from '../lib/helpers'
import EvaluarRespuesta from '../components/EvaluarRespuesta'

const COSTO_USD_POR_PREGUNTA = 0.03 // aproximado, según el uso real registrado
const FUENTES = {
  buscar_egresos: 'Buscó egresos', sumar_egresos: 'Sumó egresos', buscar_documentos: 'Buscó documentos',
  buscar_cuentas_por_pagar: 'Buscó cuentas por pagar', buscar_cuentas_por_cobrar: 'Buscó cuentas por cobrar',
  buscar_ventas_adicionales: 'Buscó ventas adicionales', buscar_asistencia_activa: 'Vio quién está en obra',
}
const PUEDE = ['Egresos: buscar, sumar y contar por obra, fecha, categoría, proveedor o forma de pago', 'Cuentas por pagar: pendientes, próximas y vencidas',
  'Documentos subidos: tipo, fecha y monto (no lee el archivo por dentro)', 'Cuentas por cobrar y ventas adicionales', 'Quién está en obra ahora']
const NO_PUEDE = ['Pedidos de materiales', 'Horas o asistencia de días pasados', 'Tareas', 'Utilidad o margen por obra', 'Recordar la pregunta anterior', 'Modificar datos']

function Pasos({ pasos }) {
  if (!pasos?.length) return <p className="text-xs" style={{ color: 'var(--orange)' }}>No consultó ningún dato para responder.</p>
  return (
    <div className="space-y-2">
      {pasos.map((p, i) => {
        const n = p.count ?? p.totalCount
        const total = p.total ?? p.totalMonto
        const filtros = Object.entries(p.filtros ?? {})
        return (
          <div key={i} className="rounded-xl p-3 text-xs space-y-1" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--muted)' }}>
            <p className="font-semibold" style={{ color: 'var(--text)' }}>{i + 1}. {FUENTES[p.tool] ?? p.tool}</p>
            <p>Filtros: {filtros.length ? filtros.map(([k, v]) => `${k} = ${v}`).join(' · ') : 'ninguno'}</p>
            {n != null && <p>Encontró: <span className="num">{n}</span>{p.filas < n ? ` (vio las primeras ${p.filas})` : ''}</p>}
            {total != null && <p>Total calculado por el sistema: <span className="num">{formatCLP(total)}</span></p>}
            {p.obraAmbigua && <p>Varias obras calzan: {p.coincidencias?.join(', ')}</p>}
            {p.obraNoEncontrada && <p>No existe esa obra</p>}
            {p.error && <p style={{ color: 'var(--red)' }}>Error: {p.error}</p>}
          </div>
        )
      })}
    </div>
  )
}

function Probar() {
  const [pregunta, setPregunta] = useState('')
  const [cargando, setCargando] = useState(false)
  const [res, setRes] = useState(null)

  const enviar = async e => {
    e.preventDefault()
    const texto = pregunta.trim()
    if (!texto || cargando) return
    setCargando(true)
    setRes(null)
    try { setRes({ pregunta: texto, ...await preguntarAsistente({ pregunta: texto, prueba: true }) }) }
    catch (err) { setRes({ pregunta: texto, error: err.message }) }
    finally { setCargando(false) }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={enviar} className="flex gap-2">
        <input className="input flex-1" value={pregunta} onChange={e => setPregunta(e.target.value)} maxLength={2000}
          placeholder="Ej. ¿cuánto gastamos en materiales en noviembre?" aria-label="Pregunta de prueba" />
        <button className="btn-primary flex items-center gap-2 disabled:opacity-50" disabled={cargando || !pregunta.trim()}>
          {cargando ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Probar
        </button>
      </form>
      {res && (
        <div className="card p-4 space-y-3">
          <p className="text-xs" style={{ color: 'var(--muted)' }}>{res.pregunta}</p>
          {res.error
            ? <p className="text-sm" style={{ color: 'var(--red)' }}>{res.error}</p>
            : <>
                <p className="text-sm whitespace-pre-line" style={{ color: 'var(--text)' }}>{res.respuesta}</p>
                <EvaluarRespuesta key={res.consultaId} consultaId={res.consultaId} />
                <p className="label">De dónde lo sacó</p>
                <Pasos pasos={res.pasos} />
              </>}
        </div>
      )}
      <div className="grid sm:grid-cols-2 gap-3">
        {[['Puede consultar', PUEDE, 'var(--green)'], ['Todavía no', NO_PUEDE, 'var(--orange)']].map(([titulo, lista, color]) => (
          <div key={titulo} className="card p-4">
            <p className="text-sm font-semibold mb-2" style={{ color }}>{titulo}</p>
            <ul className="space-y-1 text-xs" style={{ color: 'var(--muted)' }}>{lista.map(x => <li key={x}>{x}</li>)}</ul>
          </div>
        ))}
      </div>
    </div>
  )
}

function Examen() {
  const [casos, setCasos] = useState(null)
  const [error, setError] = useState('')
  const [resultados, setResultados] = useState({})
  const [corriendo, setCorriendo] = useState(false)
  const detener = useRef(false)

  useEffect(() => {
    getDatosExamen().then(d => setCasos(construirCasos({ ...d, hoy: localDateString() }))).catch(e => setError(e.message))
    return () => { detener.current = true }
  }, [])

  // De a una, para no chocar con el límite de uso de la IA.
  const correr = async () => {
    detener.current = false
    setCorriendo(true)
    setResultados({})
    for (const c of casos) {
      if (detener.current) break
      let r
      try { r = await preguntarAsistente({ pregunta: c.pregunta, prueba: true }) } catch (e) { r = { error: e.message } }
      setResultados(prev => ({ ...prev, [c.id]: { ...r, ...evaluarCaso(c, r) } }))
    }
    setCorriendo(false)
  }

  if (error) return <p className="text-sm" style={{ color: 'var(--red)' }}>No se pudieron cargar los datos: {error}</p>
  if (!casos) return <Loader2 className="animate-spin" style={{ color: 'var(--muted)' }} />

  const hechos = Object.values(resultados)
  const buenas = hechos.filter(r => r.ok).length
  return (
    <div className="space-y-4">
      <div className="card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
            {hechos.length ? `${buenas} correctas de ${hechos.length}${hechos.length < casos.length ? ` (faltan ${casos.length - hechos.length})` : ''}` : `${casos.length} preguntas con respuesta conocida`}
          </p>
          <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
            Solo lee datos. Cuesta aprox. US${(casos.length * COSTO_USD_POR_PREGUNTA).toFixed(2)} cada vez.
          </p>
        </div>
        {corriendo
          ? <button className="btn-ghost flex items-center gap-2" onClick={() => { detener.current = true }}><Square size={13} /> Detener</button>
          : <button className="btn-primary flex items-center gap-2" onClick={correr}><Play size={13} /> Correr examen</button>}
      </div>
      {casos.map(c => {
        const r = resultados[c.id]
        return (
          <details key={c.id} className="card p-4">
            <summary className="flex items-start gap-3 cursor-pointer list-none">
              <span className="mt-0.5 flex-shrink-0" style={{ color: r ? (r.ok ? 'var(--green)' : 'var(--red)') : 'var(--subtle)' }}>
                {r ? (r.ok ? <CheckCircle2 size={16} aria-label="Correcta" /> : <XCircle size={16} aria-label="Incorrecta" />) : <span className="num text-xs">{c.id}</span>}
              </span>
              <span className="min-w-0">
                <span className="block text-sm" style={{ color: 'var(--text)' }}>{c.pregunta}</span>
                <span className="block text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                  Correcto: {c.tool ? `${c.count}${c.total != null ? ` por ${formatCLP(c.total)}` : ''}` : 'decir que no lo sabe'}{r && ` · ${r.motivo}`}
                </span>
              </span>
            </summary>
            {r && !r.error && <div className="mt-3 space-y-3"><p className="text-sm whitespace-pre-line" style={{ color: 'var(--text)' }}>{r.respuesta}</p><Pasos pasos={r.pasos} /></div>}
          </details>
        )
      })}
    </div>
  )
}

function PorRevisar() {
  const [filas, setFilas] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { getConsultasPorRevisar().then(setFilas).catch(e => setError(e.message)) }, [])

  const revisar = async id => {
    try { await marcarRevisada(id); setFilas(f => f.filter(x => x.id !== id)) } catch (e) { setError(e.message) }
  }

  return (
    <div className="space-y-3">
      {error && <p className="text-sm" style={{ color: 'var(--red)' }}>{error}</p>}
      {!filas && !error && <Loader2 className="animate-spin" style={{ color: 'var(--muted)' }} />}
      {filas?.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>No hay respuestas marcadas como incorrectas.</p>}
      {filas?.map(f => (
        <div key={f.id} className="card p-4 space-y-2">
          <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>{f.pregunta}</p>
          <p className="text-sm whitespace-pre-line" style={{ color: 'var(--muted)' }}>{f.respuesta}</p>
          <p className="text-sm" style={{ color: 'var(--orange)' }}>Corrección: {f.comentario || 'sin comentario'}</p>
          <Pasos pasos={f.pasos} />
          <button className="btn-ghost text-xs" onClick={() => revisar(f.id)}>Marcar como revisada</button>
        </div>
      ))}
    </div>
  )
}

const PESTANAS = { probar: ['Probar', Probar], examen: ['Examen', Examen], revisar: ['Por revisar', PorRevisar] }

export default function AsistentePrueba() {
  const [tab, setTab] = useState('probar')
  const Contenido = PESTANAS[tab][1]
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display font-bold text-xl" style={{ color: 'var(--text)' }}>Probar asistente</h1>
        <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>Pregunta con los datos reales y revisa de dónde saca cada respuesta. Desde acá no se modifica nada de las obras.</p>
      </div>
      <div className="flex gap-2" role="tablist">
        {Object.entries(PESTANAS).map(([k, [label]]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className="px-3 py-1.5 rounded-lg text-xs font-semibold"
            style={{ background: tab === k ? 'var(--amber)' : 'var(--bg-card)', color: tab === k ? '#000' : 'var(--muted)', border: '1px solid var(--border)' }}>
            {label}
          </button>
        ))}
      </div>
      <Contenido />
    </div>
  )
}
