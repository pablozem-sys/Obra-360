import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { LogOut, Clock, CheckCircle2, Loader2, AlertTriangle, WifiOff, MapPinOff, MapPin, ChevronDown, Search } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import {
  getTodayOpenAttendance,
  registrarEntrada,
  registrarSalida,
  getWorkerObras,
} from '../lib/supabase'
import { BRAND_NAME } from '../lib/helpers'
import { RADIO_OBRA_M, distanciaM, formatDistancia } from '../lib/geo'

const num = v => (v == null || v === '' ? null : Number(v))

// Para que el siguiente que tome el teléfono no quede como el anterior
const CIERRE_TRAS_MARCAR_S = 15
const CIERRE_INACTIVO_MS = 3 * 60 * 1000

function distanciaAObra(geo, obra) {
  if (!geo || num(obra?.lat) == null || num(obra?.lng) == null) return null
  return distanciaM(geo, { lat: num(obra.lat), lng: num(obra.lng) })
}

// Obra dentro del radio más cercana al teléfono (o null)
function obraMasCercana(obras, geo) {
  let mejor = null
  let mejorD = Infinity
  for (const o of obras) {
    const d = distanciaAObra(geo, o)
    if (d != null && d <= RADIO_OBRA_M && d < mejorD) { mejor = o; mejorD = d }
  }
  return mejor
}

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])
  return online
}

// Falla de red (sin señal) vs. otro error del servidor
const esErrorDeRed = err =>
  !navigator.onLine || err instanceof TypeError || /fetch|network|load failed/i.test(err?.message ?? '')

function useClock() {
  const [time, setTime] = useState(new Date())
  useEffect(() => {
    const t = setInterval(() => setTime(new Date()), 1000)
    return () => clearInterval(t)
  }, [])
  return time
}

// Sin internet (o recién encendido) el GPS tarda más en ubicarse: 15 s
const GEO_TIMEOUT_MS = 15000

function getGeo() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(null); return }
    const timer = setTimeout(() => resolve(null), GEO_TIMEOUT_MS)
    navigator.geolocation.getCurrentPosition(
      p => { clearTimeout(timer); resolve({ lat: p.coords.latitude, lng: p.coords.longitude }) },
      () => { clearTimeout(timer); resolve(null) },
      { timeout: GEO_TIMEOUT_MS, enableHighAccuracy: true, maximumAge: 60000 }
    )
  })
}

async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`,
      { headers: { 'Accept-Language': 'es' } }
    )
    const data = await res.json()
    const { road, house_number, suburb, city, town } = data.address || {}
    const calle = road ? `${road}${house_number ? ` ${house_number}` : ''}` : null
    const sector = suburb || city || town || null
    return [calle, sector].filter(Boolean).join(', ') || null
  } catch {
    return null
  }
}

export default function Asistencia() {
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const time = useClock()

  const [registroAbierto, setRegistroAbierto] = useState(null)
  const [step, setStep]                       = useState('main')
  const [loading, setLoading]                 = useState(false)
  const [initLoading, setInitLoading]         = useState(true)
  const [lastAction, setLastAction]           = useState(null)
  const [fase, setFase]                       = useState(null) // 'gps' | 'guardando'
  const [errorMarcaje, setErrorMarcaje]       = useState('')
  const [estadoIncierto, setEstadoIncierto]   = useState(false)
  const online = useOnline()

  const [obras, setObras]                   = useState([])
  const [obraSeleccionada, setObraSeleccionada] = useState(null)
  // Cómo se eligió la obra: 'gps' (está a ≤300 m), 'unica' (su única obra
  // asignada, sin confirmar por GPS) o 'manual' (la tocó él)
  const [seleccionPor, setSeleccionPor]     = useState(null)
  const [geoInicial, setGeoInicial]         = useState(undefined) // undefined = buscando, null = sin GPS
  const [verOtras, setVerOtras]             = useState(false)
  const [filtroOtras, setFiltroOtras]       = useState('')
  const seleccionManual = useRef(false)
  const [cuentaCierre, setCuentaCierre]     = useState(CIERRE_TRAS_MARCAR_S)

  const cerrarYSalir = () => {
    logout()
    navigate('/trabajador', { replace: true })
  }

  // Tras marcar: cuenta regresiva y cierre de sesión automático
  useEffect(() => {
    if (step !== 'confirmado') return
    setCuentaCierre(CIERRE_TRAS_MARCAR_S)
    const iv = setInterval(() => setCuentaCierre(c => c - 1), 1000)
    return () => clearInterval(iv)
  }, [step])
  useEffect(() => {
    if (step === 'confirmado' && cuentaCierre <= 0) cerrarYSalir()
  }, [cuentaCierre, step])

  // Sin tocar la pantalla por 3 minutos: cierra la sesión
  useEffect(() => {
    if (step !== 'main' || loading) return
    let t = setTimeout(cerrarYSalir, CIERRE_INACTIVO_MS)
    const reiniciar = () => { clearTimeout(t); t = setTimeout(cerrarYSalir, CIERRE_INACTIVO_MS) }
    window.addEventListener('pointerdown', reiniciar)
    window.addEventListener('keydown', reiniciar)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pointerdown', reiniciar)
      window.removeEventListener('keydown', reiniciar)
    }
  }, [step, loading])

  useEffect(() => {
    if (!user?.id || !user?.session_token) {
      navigate('/trabajador', { replace: true })
      return
    }
    cargar()
  }, [user?.id])

  function cargar() {
    setInitLoading(true)
    const t = setTimeout(() => setInitLoading(false), 6000)
    let falloTurno = false
    Promise.all([
      getTodayOpenAttendance(user.id, user.session_token).catch(err => { if (!handleSesionExpirada(err)) falloTurno = true; return null }),
      getWorkerObras(user.id, user.session_token).catch(() => []),
    ]).then(([registro, listaObras]) => {
      // Sin poder leer el turno de hoy no sabemos si toca LLEGUÉ o ME VOY
      setEstadoIncierto(falloTurno)
      setRegistroAbierto(registro ?? null)
      setObras(listaObras)
      // `asignada` llega desde la migración 20261110120000; sin ella, todas cuentan como asignadas
      const asignadas = listaObras.filter(o => o.asignada !== false)
      if (!seleccionManual.current && asignadas.length === 1) {
        setObraSeleccionada(asignadas[0])
        setSeleccionPor('unica')
      }
      // Sin turno abierto: ubicar al trabajador para proponerle la obra donde está
      if (!registro && listaObras.length > 0) {
        setGeoInicial(undefined)
        getGeo().then(geo => {
          setGeoInicial(geo)
          const cercana = obraMasCercana(listaObras, geo)
          if (cercana && !seleccionManual.current) {
            setObraSeleccionada(cercana)
            setSeleccionPor('gps')
          }
        })
      }
    }).finally(() => { clearTimeout(t); setInitLoading(false) })
  }

  const elegirObra = (obra) => {
    seleccionManual.current = true
    setObraSeleccionada(obra)
    setSeleccionPor('manual')
  }

  const handleSesionExpirada = (err) => {
    if (err?.code === '28000') {
      logout()
      navigate('/trabajador', { replace: true })
      return true
    }
    return false
  }

  const tieneEntrada    = !!registroAbierto
  const obraActual      = registroAbierto?.projects ?? null
  const horasDesdeEntrada = registroAbierto
    ? ((time - new Date(registroAbierto.entrada)) / 3600000).toFixed(1)
    : null

  const handleLlegue = async () => {
    if (!obraSeleccionada) return
    setErrorMarcaje('')
    if (!navigator.onLine) { setErrorMarcaje('Sin internet: tu entrada NO quedó registrada. Busca señal e intenta de nuevo.'); return }
    setLoading(true)
    setFase('gps')
    const geo = await getGeo()
    setFase('guardando')
    try {
      const [record, address] = await Promise.all([
        registrarEntrada(user.id, obraSeleccionada.id, geo, user.session_token),
        geo ? reverseGeocode(geo.lat, geo.lng) : Promise.resolve(null),
      ])
      setRegistroAbierto({ ...record, projects: obraSeleccionada })
      setLastAction({ tipo: 'entrada', hora: new Date().toISOString(), obra: obraSeleccionada, address, sinGps: !geo })
      setStep('confirmado')
    } catch (err) {
      console.error('registrarEntrada:', err)
      if (err?.hint === 'obra_no_disponible') {
        setErrorMarcaje('Esa obra ya no está disponible para marcar. Elige otra.')
        seleccionManual.current = false
        setObraSeleccionada(null)
        cargar()
      } else if (!handleSesionExpirada(err)) {
        setErrorMarcaje(esErrorDeRed(err)
          ? 'Sin internet: tu entrada NO quedó registrada. Busca señal e intenta de nuevo.'
          : 'No se pudo registrar la entrada. Intenta de nuevo o avisa a tu jefe de obra.')
      }
    } finally {
      setLoading(false)
      setFase(null)
    }
  }

  const handleMeVoy = async () => {
    if (!tieneEntrada) return
    setErrorMarcaje('')
    if (!navigator.onLine) { setErrorMarcaje('Sin internet: tu salida NO quedó registrada. Busca señal e intenta de nuevo.'); return }
    setLoading(true)
    setFase('gps')
    const geo = await getGeo()
    setFase('guardando')
    try {
      const updated = await registrarSalida(user.id, registroAbierto.id, geo, user.session_token)
      setRegistroAbierto(null)
      setLastAction({ tipo: 'salida', hora: new Date().toISOString(), horas: Number(updated.horas_trabajadas).toFixed(1), obra: obraActual, sinGps: !geo })
      setStep('confirmado')
    } catch (err) {
      // Antes se mostraba "Salida registrada" aunque no se hubiera guardado
      console.error('registrarSalida:', err)
      if (!handleSesionExpirada(err)) {
        setErrorMarcaje(esErrorDeRed(err)
          ? 'Sin internet: tu salida NO quedó registrada. Busca señal e intenta de nuevo.'
          : 'No se pudo registrar la salida. Intenta de nuevo o avisa a tu jefe de obra.')
      }
    } finally {
      setLoading(false)
      setFase(null)
    }
  }

  const formatTime = (d) => d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const formatHour = (iso) => new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false })

  /* ── Obras: asignadas (+ la del GPS) arriba, el resto en «Otra obra» ── */
  const asignadas = obras.filter(o => o.asignada !== false)
  const obraGps   = obraMasCercana(obras, geoInicial)
  const principales = obraGps && !asignadas.some(o => o.id === obraGps.id) ? [obraGps, ...asignadas] : asignadas
  const otras = obras.filter(o => !principales.some(p => p.id === o.id))
  const q = filtroOtras.trim().toLowerCase()
  const otrasFiltradas = q
    ? otras.filter(o => `${o.nombre} ${o.direccion ?? ''}`.toLowerCase().includes(q))
    : otras
  const mostrarOtras = verOtras || principales.length === 0

  const distSeleccionada = distanciaAObra(geoInicial, obraSeleccionada)
  const nombreSel = <strong>{obraSeleccionada?.nombre}</strong>
  const avisoObra = !obraSeleccionada ? null
    : obraGps?.id === obraSeleccionada.id
      ? { bg: 'var(--green-dim)', borde: 'rgba(0,196,140,0.3)', icono: <MapPin size={18} className="flex-shrink-0" style={{ color: 'var(--green)' }} />,
          texto: <>Te ubicamos en {nombreSel}.</> }
    : distSeleccionada != null && distSeleccionada > RADIO_OBRA_M
      ? { bg: 'var(--amber-dim)', borde: 'var(--amber)', icono: <AlertTriangle size={18} className="flex-shrink-0" style={{ color: 'var(--amber)' }} />,
          texto: <>Estás a {formatDistancia(distSeleccionada)} de {nombreSel}. Si estás en otra obra, elígela en «Otra obra».</> }
    : seleccionPor === 'unica' && geoInicial === undefined
      ? { bg: 'var(--bg-card)', borde: 'var(--border)', icono: <Loader2 size={18} className="flex-shrink-0 animate-spin" style={{ color: 'var(--muted)' }} />,
          texto: 'Buscando tu ubicación…' }
    : seleccionPor === 'unica'
      ? { bg: 'var(--amber-dim)', borde: 'var(--amber)', icono: <AlertTriangle size={18} className="flex-shrink-0" style={{ color: 'var(--amber)' }} />,
          texto: <>¿Estás en {nombreSel}? Si estás en otra obra, elígela en «Otra obra».</> }
    : null

  const renderObra = (obra) => {
    const selected = obraSeleccionada?.id === obra.id
    const aqui = obraGps?.id === obra.id
    return (
      <button
        key={obra.id}
        onClick={() => elegirObra(obra)}
        className="w-full text-left rounded-2xl p-4 transition-all duration-150 active:scale-[0.98]"
        style={{
          background: selected ? 'var(--amber)' : 'var(--bg-card)',
          border: `1px solid ${selected ? 'var(--amber)' : 'var(--border)'}`,
          boxShadow: selected ? '0 0 20px var(--amber-glow)' : 'none',
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="font-semibold text-sm" style={{ color: selected ? '#000' : 'var(--text)' }}>
            {obra.nombre}
          </p>
          {aqui && (
            <span className="flex items-center gap-1 text-[11px] font-semibold flex-shrink-0" style={{ color: selected ? '#000' : 'var(--green)' }}>
              <MapPin size={12} /> Estás aquí
            </span>
          )}
        </div>
        {obra.direccion && (
          <p className="text-[12px] mt-0.5" style={{ color: selected ? 'rgba(0,0,0,0.6)' : 'var(--muted)' }}>
            {obra.direccion}
          </p>
        )}
      </button>
    )
  }

  /* ── Loading inicial ─────────────────────── */
  if (initLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-base)' }}>
        <Loader2 size={32} className="animate-spin" style={{ color: 'var(--amber)' }} />
      </div>
    )
  }

  /* ── Confirmado ─────────────────────────── */
  if (step === 'confirmado' && lastAction) {
    const esEntrada = lastAction.tipo === 'entrada'
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-5 text-center" style={{ background: 'var(--bg-base)' }}>
        <div
          className="w-24 h-24 rounded-3xl flex items-center justify-center mb-6"
          style={{
            background: esEntrada ? 'var(--green-dim)' : 'var(--red-dim)',
            border: `1px solid ${esEntrada ? 'rgba(0,196,140,0.3)' : 'rgba(255,69,96,0.3)'}`,
            boxShadow: `0 0 40px ${esEntrada ? 'var(--green-dim)' : 'var(--red-dim)'}`,
          }}
        >
          <CheckCircle2 size={44} style={{ color: esEntrada ? 'var(--green)' : 'var(--red)' }} />
        </div>

        <p className="font-display text-[11px] font-bold uppercase tracking-widest mb-2" style={{ color: 'var(--muted)' }}>
          {esEntrada ? 'Entrada registrada' : 'Salida registrada'}
        </p>
        <h2 className="font-display font-bold text-2xl mb-1" style={{ color: 'var(--text)', letterSpacing: '-0.04em' }}>
          {esEntrada ? '¡Buen trabajo!' : '¡Hasta luego!'}
        </h2>

        <div className="mt-5 w-full max-w-xs">
          <div className="rounded-2xl p-4" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div className="space-y-2 text-left">
              {lastAction.hora && (
                <div className="flex justify-between text-sm">
                  <span style={{ color: 'var(--muted)' }}>Hora</span>
                  <span className="num font-medium" style={{ color: 'var(--text)' }}>{formatHour(lastAction.hora)}</span>
                </div>
              )}
              {lastAction.obra && (
                <div className="flex justify-between text-sm">
                  <span style={{ color: 'var(--muted)' }}>Obra</span>
                  <span className="font-medium text-right max-w-[60%]" style={{ color: 'var(--text)' }}>{lastAction.obra.nombre}</span>
                </div>
              )}
              {lastAction.address && (
                <div className="flex justify-between text-sm gap-3">
                  <span style={{ color: 'var(--muted)', flexShrink: 0 }}>Ubicación</span>
                  <span className="text-right text-xs" style={{ color: 'var(--muted)' }}>{lastAction.address}</span>
                </div>
              )}
              {lastAction.sinGps && (
                <div className="flex items-start gap-2 text-xs rounded-xl p-2.5" style={{ background: 'var(--amber-dim)', color: 'var(--amber)' }}>
                  <MapPinOff size={14} className="flex-shrink-0 mt-px" />
                  <span>Quedó sin ubicación. Activa el permiso de ubicación del navegador para la próxima vez.</span>
                </div>
              )}
              {!esEntrada && lastAction.horas && (
                <>
                  <div className="flex justify-between text-sm">
                    <span style={{ color: 'var(--muted)' }}>Horas trabajadas</span>
                    <span className="num font-bold" style={{ color: 'var(--amber)' }}>{lastAction.horas} hrs</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex gap-3 mt-8 w-full max-w-xs">
          <button
            onClick={() => {
              const eraSalida = lastAction.tipo === 'salida'
              setStep('main')
              setLastAction(null)
              // Puede ir a otra obra después de salir: volver a ubicarlo
              if (eraSalida) {
                seleccionManual.current = false
                setObraSeleccionada(null)
                setSeleccionPor(null)
                setVerOtras(false)
                cargar()
              }
            }}
            className="btn-primary flex-1 justify-center"
          >
            Volver
          </button>
          <button
            onClick={() => { logout(); navigate('/') }}
            className="btn-secondary flex-1 justify-center"
          >
            Salir
          </button>
        </div>
        <p className="text-xs mt-4" style={{ color: 'var(--muted)' }} aria-live="polite">
          Tu sesión se cierra sola en {Math.max(cuentaCierre, 0)} s
        </p>
      </div>
    )
  }

  /* ── Main ────────────────────────────────── */
  return (
    <div className="min-h-screen flex flex-col px-5 py-8" style={{ background: 'var(--bg-base)' }}>
      {/* Header */}
      <div className="flex items-center justify-between mb-8">
        <div>
          <p className="font-display text-[11px] font-bold uppercase tracking-widest" style={{ color: 'var(--muted)' }}>
            {BRAND_NAME}
          </p>
          <p className="font-semibold text-lg mt-0.5" style={{ color: 'var(--text)' }}>{user?.nombre}</p>
        </div>
        <button
          onClick={() => { logout(); navigate('/') }}
          className="btn-ghost text-sm"
          style={{ color: 'var(--muted)' }}
        >
          <LogOut size={15} /> Salir
        </button>
      </div>

      {/* Clock */}
      <div className="text-center mb-8">
        <p className="num font-medium" style={{ fontSize: 52, letterSpacing: '-0.04em', color: 'var(--text)', fontFamily: 'DM Mono' }}>
          {formatTime(time)}
        </p>
        <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
          {time.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' })}
        </p>
      </div>

      {(!online || errorMarcaje || estadoIncierto) && (
        <div role="alert" className="mb-5 rounded-2xl p-4 flex items-start gap-3" style={{ background: 'var(--red-dim)', border: '1px solid rgba(255,69,96,0.3)' }}>
          {!online ? <WifiOff size={20} className="flex-shrink-0" style={{ color: 'var(--red)' }} /> : <AlertTriangle size={20} className="flex-shrink-0" style={{ color: 'var(--red)' }} />}
          <div className="flex-1 text-sm" style={{ color: 'var(--text)' }}>
            {errorMarcaje || (!online
              ? 'Sin internet. Las marcas no se pueden registrar hasta que vuelva la señal.'
              : 'No pudimos revisar tu turno de hoy. Reintenta antes de marcar.')}
            {estadoIncierto && online && (
              <button onClick={() => { setErrorMarcaje(''); cargar() }} className="btn-secondary text-xs mt-3 w-full justify-center" style={{ minHeight: 44 }}>
                Reintentar
              </button>
            )}
          </div>
        </div>
      )}

      {/* Si ya tiene entrada → mostrar estado y ME VOY */}
      {tieneEntrada && obraActual ? (
        <>
          <div
            className="rounded-2xl p-4 mb-6"
            style={{ background: 'var(--green-dim)', border: '1px solid rgba(0,196,140,0.25)' }}
          >
            <div className="flex items-center gap-2 mb-2">
              <div className="w-2 h-2 rounded-full animate-pulse" style={{ background: 'var(--green)' }} />
              <span className="text-[12px] font-semibold" style={{ color: 'var(--green)', fontFamily: 'Unbounded' }}>
                EN OBRA
              </span>
            </div>
            <p className="font-semibold" style={{ color: 'var(--text)' }}>{obraActual.nombre}</p>
            <div className="flex items-center gap-4 mt-2 text-[12px]" style={{ color: 'var(--muted)' }}>
              <span className="flex items-center gap-1">
                <Clock size={11} /> Desde {formatHour(registroAbierto.entrada)}
              </span>
              <span className="num font-medium" style={{ color: 'var(--amber)' }}>
                {horasDesdeEntrada} hrs acumuladas
              </span>
            </div>
          </div>

          <div className="flex-1 flex flex-col justify-center">
            <button
              onClick={handleMeVoy}
              disabled={loading}
              className="w-full rounded-3xl transition-all duration-200 active:scale-[0.97] disabled:opacity-60"
              style={{ background: 'var(--red)', padding: '32px 24px', boxShadow: '0 8px 40px rgba(255,69,96,0.35)' }}
              onMouseEnter={e => e.currentTarget.style.boxShadow = '0 12px 50px rgba(255,69,96,0.5)'}
              onMouseLeave={e => e.currentTarget.style.boxShadow = '0 8px 40px rgba(255,69,96,0.35)'}
            >
              {loading
                ? <>
                    <Loader2 size={36} className="mx-auto animate-spin" color="#fff" />
                    <p className="text-sm text-center mt-2" style={{ color: '#fff', opacity: 0.7 }}>{fase === 'gps' ? 'Buscando ubicación…' : 'Guardando…'}</p>
                  </>
                : <>
                    <p className="font-display font-black text-white text-center" style={{ fontSize: 32, letterSpacing: '-0.04em' }}>ME VOY</p>
                    <p className="text-white/60 text-sm text-center mt-1" style={{ fontFamily: 'Instrument Sans' }}>Registrar salida</p>
                  </>
              }
            </button>
          </div>
        </>
      ) : (
        /* Sin entrada → seleccionar obra y LLEGUÉ */
        <>
          <div className="mb-4">
            <p className="text-sm font-semibold mb-3" style={{ color: 'var(--text)' }}>
              ¿En qué obra estás?
            </p>
            {avisoObra && (
              <div
                className="mb-3 rounded-2xl p-3 flex items-start gap-2.5 text-sm"
                style={{ background: avisoObra.bg, border: `1px solid ${avisoObra.borde}`, color: 'var(--text)' }}
              >
                {avisoObra.icono}
                <p className="flex-1">{avisoObra.texto}</p>
              </div>
            )}
            {obras.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>No hay obras disponibles</p>
            ) : (
              <>
                <div className="space-y-2">
                  {principales.map(renderObra)}
                </div>
                {otras.length > 0 && (
                  <div className={principales.length ? 'mt-3' : ''}>
                    {principales.length > 0 && (
                      <button
                        onClick={() => setVerOtras(v => !v)}
                        className="btn-secondary w-full justify-center text-sm"
                        style={{ minHeight: 48 }}
                      >
                        Otra obra <ChevronDown size={16} style={{ transform: mostrarOtras ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />
                      </button>
                    )}
                    {mostrarOtras && (
                      <div className={principales.length ? 'mt-3' : ''}>
                        {otras.length > 6 && (
                          <div className="relative mb-2">
                            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted)' }} />
                            <input
                              className="input w-full"
                              style={{ paddingLeft: 36 }}
                              placeholder="Buscar obra"
                              value={filtroOtras}
                              onChange={e => setFiltroOtras(e.target.value)}
                            />
                          </div>
                        )}
                        <div className="space-y-2">
                          {otrasFiltradas.map(renderObra)}
                          {otrasFiltradas.length === 0 && (
                            <p className="text-sm" style={{ color: 'var(--muted)' }}>Ninguna obra coincide</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex-1 flex flex-col justify-end">
            <button
              onClick={handleLlegue}
              disabled={loading || !obraSeleccionada || estadoIncierto}
              className="w-full rounded-3xl transition-all duration-200 active:scale-[0.97] disabled:opacity-40"
              style={{ background: 'var(--green)', padding: '32px 24px', boxShadow: obraSeleccionada ? '0 8px 40px rgba(0,196,140,0.35)' : 'none' }}
              onMouseEnter={e => { if (obraSeleccionada) e.currentTarget.style.boxShadow = '0 12px 50px rgba(0,196,140,0.5)' }}
              onMouseLeave={e => { if (obraSeleccionada) e.currentTarget.style.boxShadow = '0 8px 40px rgba(0,196,140,0.35)' }}
            >
              {loading
                ? <>
                    <Loader2 size={36} className="mx-auto animate-spin" color="#000" />
                    <p className="text-sm text-center mt-2" style={{ color: '#000', opacity: 0.7 }}>{fase === 'gps' ? 'Buscando ubicación…' : 'Guardando…'}</p>
                  </>
                : <>
                    <p className="font-display font-black text-black text-center" style={{ fontSize: 32, letterSpacing: '-0.04em' }}>LLEGUÉ</p>
                    <p className="text-black/60 text-sm text-center mt-1" style={{ fontFamily: 'Instrument Sans' }}>Registrar entrada</p>
                  </>
              }
            </button>
          </div>
        </>
      )}

    </div>
  )
}
