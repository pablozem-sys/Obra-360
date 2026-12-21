import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { useEffect, lazy, Suspense } from 'react'
import { useAuth } from './context/AuthContext'
import { IS_VAION, ASISTENTE_HABILITADO } from './lib/helpers'
import { Loader2 } from 'lucide-react'

import AppLayout         from './components/layout/AppLayout'
import EnvironmentBanner from './components/EnvironmentBanner'

const Landing           = lazy(() => import('./pages/Landing'))
const Login             = lazy(() => import('./pages/Login'))
const AccesoTrabajador  = lazy(() => import('./pages/AccesoTrabajador'))
const Asistencia        = lazy(() => import('./pages/Asistencia'))
const Dashboard         = lazy(() => import('./pages/Dashboard'))
const Obras             = lazy(() => import('./pages/Obras'))
const DetalleObra       = lazy(() => import('./pages/DetalleObra'))
const NuevoGasto        = lazy(() => import('./pages/NuevoGasto'))
const CuentasPagar      = lazy(() => import('./pages/CuentasPagar'))
const CuentasCobrar     = lazy(() => import('./pages/CuentasCobrar'))
const EstadoResultado   = lazy(() => import('./pages/EstadoResultado'))
const FlujoCaja         = lazy(() => import('./pages/FlujoCaja'))
const Biblioteca        = lazy(() => import('./pages/Biblioteca'))
const Gastos            = lazy(() => import('./pages/Gastos'))
const ControlAsistencia = lazy(() => import('./pages/ControlAsistencia'))
const Usuarios          = lazy(() => import('./pages/Usuarios'))
const ResetPassword     = lazy(() => import('./pages/ResetPassword'))
const BanosQuimicos     = lazy(() => import('./pages/BanosQuimicos'))
const Gestion           = lazy(() => import('./pages/Gestion'))
const PorComprar        = lazy(() => import('./pages/PorComprar'))
const CotizadorList     = lazy(() => import('./pages/Cotizador/CotizadorList'))
const CotizadorBuilder  = lazy(() => import('./pages/Cotizador/CotizadorBuilder'))
const VistaCliente      = lazy(() => import('./pages/Cotizador/VistaCliente'))
const Monitoreo         = lazy(() => import('./pages/Monitoreo'))
const AsistentePrueba   = lazy(() => import('./pages/AsistentePrueba'))

// Detecta token de recovery en cualquier ruta y redirige a /reset-password
function RecoveryRedirect() {
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    if (location.pathname === '/reset-password') return
    const code = new URLSearchParams(location.search).get('code')
    const hash = new URLSearchParams(window.location.hash.replace('#', '?'))
    if (code || hash.get('type') === 'recovery') {
      navigate('/reset-password' + location.search + window.location.hash, { replace: true })
    }
  }, [location])
  return null
}

function Spinner() {
  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-base)' }}>
      <Loader2 size={28} className="animate-spin" style={{ color: 'var(--amber)' }} />
    </div>
  )
}

function SinAcceso() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center text-center px-6" style={{ background: 'var(--bg-base)' }}>
      <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 text-3xl"
        style={{ background: 'var(--red-dim)', border: '1px solid rgba(255,69,96,0.25)' }}>
        🔒
      </div>
      <h2 className="font-display font-bold text-xl mb-2" style={{ color: 'var(--text)', letterSpacing: '-0.03em' }}>
        Sin acceso
      </h2>
      <p className="text-sm" style={{ color: 'var(--muted)' }}>
        Tu cuenta no tiene acceso a esta empresa.
      </p>
    </div>
  )
}

// Protege rutas admin — redirige a /login si no hay sesión, muestra "sin acceso" si el usuario no pertenece a la empresa de este despliegue
function ProtectedRoute({ children, roles }) {
  const { isAuth, rol, loading, empresa } = useAuth()
  if (loading) return <Spinner />
  if (!isAuth) return <Navigate to="/login" replace />
  if (!empresa) return <SinAcceso />
  if (roles && !roles.includes(rol)) return <Navigate to="/dashboard" replace />
  return children
}

// Ruta solo para dueño — muestra mensaje bloqueado si es admin
function DuenoRoute({ children }) {
  const { rol } = useAuth()
  if (rol !== 'dueno') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 text-3xl"
          style={{ background: 'var(--red-dim)', border: '1px solid rgba(255,69,96,0.25)' }}>
          🔒
        </div>
        <h2 className="font-display font-bold text-xl mb-2" style={{ color: 'var(--text)', letterSpacing: '-0.03em' }}>
          Acceso restringido
        </h2>
        <p className="text-sm" style={{ color: 'var(--muted)' }}>
          Esta sección solo está disponible para el Dueño / Gerente.
        </p>
      </div>
    )
  }
  return children
}

// Ruta solo para la allowlist de ADMIN_EMAILS (app_errors es de plataforma,
// no de tenant — ver comment en la migración). No usa `rol`/`can()`, es un
// control aparte del sistema de permisos por empresa.
function AdminRoute({ children, habilitado = IS_VAION }) {
  const { isAdmin } = useAuth()
  // + IS_VAION: app_errors no está instalada en la base de VRION todavía.
  if (!isAdmin || !habilitado) return <Navigate to="/dashboard" replace />
  return children
}

export default function App() {
  return (
    <>
    <EnvironmentBanner />
    <div style={{ paddingTop: 'var(--env-banner-h)' }}>
    <RecoveryRedirect />
    <Suspense fallback={<Spinner />}>
    <Routes>
      {/* ── Públicas ──────────────────────────────── */}
      <Route path="/"                      element={<Landing />} />
      <Route path="/login"                 element={<Login />} />
      <Route path="/reset-password"         element={<ResetPassword />} />
      <Route path="/trabajador"            element={<AccesoTrabajador />} />
      <Route path="/trabajador/asistencia" element={<Asistencia />} />

      {/* ── Admin / Dueño (layout con sidebar) ───── */}
      <Route element={<ProtectedRoute><AppLayout /></ProtectedRoute>}>
        <Route path="/dashboard"        element={<Dashboard />} />
        <Route path="/obras"            element={<Obras />} />
        <Route path="/obras/:id"        element={<DetalleObra />} />
        <Route path="/gastos/nuevo"     element={<NuevoGasto />} />
        <Route path="/cuentas-pagar"    element={<CuentasPagar />} />
        <Route path="/asistencia-control" element={<ControlAsistencia />} />
        <Route path="/gastos"           element={<Gastos />} />
        <Route path="/documentos"       element={<Biblioteca />} />
        <Route path="/banos-quimicos"   element={<BanosQuimicos />} />
        <Route path="/gestion"          element={<Gestion />} />
        <Route path="/por-comprar"      element={<ProtectedRoute roles={['dueno', 'administrativo']}><PorComprar /></ProtectedRoute>} />
        <Route path="/cotizador"        element={<CotizadorList />} />
        <Route path="/cotizador/:id"    element={<CotizadorBuilder />} />
        <Route path="/cotizador/:id/cliente" element={<VistaCliente />} />

        {/* Solo dueño */}
        <Route path="/cuentas-cobrar"   element={<DuenoRoute><CuentasCobrar /></DuenoRoute>} />
        <Route path="/eerr"             element={<DuenoRoute><EstadoResultado /></DuenoRoute>} />
        <Route path="/flujo-caja"       element={<DuenoRoute><FlujoCaja /></DuenoRoute>} />
        <Route path="/usuarios"         element={<DuenoRoute><Usuarios /></DuenoRoute>} />
        <Route path="/monitoreo"        element={<AdminRoute><Monitoreo /></AdminRoute>} />
        <Route path="/asistente-prueba" element={<AdminRoute habilitado={ASISTENTE_HABILITADO}><AsistentePrueba /></AdminRoute>} />

        <Route path="*"                 element={<Navigate to="/dashboard" replace />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    </div>
    </>
  )
}
