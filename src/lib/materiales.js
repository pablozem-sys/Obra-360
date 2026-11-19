// Pedidos de materiales (solicitudes_material + ítems + adjuntos).
// Todo con el JWT del usuario: RLS (tiene_acceso_empresa) filtra por empresa;
// además cada query fuerza empresa_id = empresa activa.
import { supabase, getEmpresaId, uploadDocumento } from './supabase'
import { logError } from './logger'

const SELECT_SOLICITUD = `
  id, empresa_id, project_id, estado, canal, texto_original, fecha_necesaria, nota,
  provider_id, comprado_at, fecha_estimada_llegada, recibido_at, cancelado_at, created_at,
  obra:projects(id, nombre),
  proveedor:providers(id, nombre),
  solicitante:users!solicitudes_material_solicitado_por_fkey(nombre),
  comprador:users!solicitudes_material_comprado_por_fkey(nombre),
  receptor:users!solicitudes_material_recibido_por_fkey(nombre),
  items:solicitud_material_items(id, material, cantidad, unidad, cantidad_recibida),
  adjuntos:solicitud_material_adjuntos(id, archivo_url, created_at)
`

export const ESTADOS_SOLICITUD = {
  por_revisar:      { label: 'Por revisar',     color: 'var(--violet)', bg: 'var(--violet-dim)' },
  solicitado:       { label: 'Por comprar',     color: 'var(--amber)',  bg: 'var(--amber-dim)' },
  comprado:         { label: 'En camino',       color: 'var(--blue)',   bg: 'var(--blue-dim)' },
  recibido_parcial: { label: 'Llegó incompleto', color: 'var(--orange)', bg: 'var(--orange-dim)' },
  recibido:         { label: 'Recibido',        color: 'var(--green)',  bg: 'var(--green-dim)' },
  cancelado:        { label: 'Cancelado',       color: 'var(--muted)',  bg: 'var(--bg-elevated)' },
}

function empresa() {
  const id = getEmpresaId()
  if (!id) throw new Error('No hay empresa activa')
  return id
}

function conLog(nombre, fn) {
  return async (...args) => {
    try { return await fn(...args) } catch (err) {
      logError(err, { origen: 'data', operacion: nombre })
      throw err
    }
  }
}

// ── Fechas (hora local de Chile, igual que el resto de la app) ─────
export function hoyISO(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
export function sumarDias(iso, n) {
  const [y, m, d] = iso.split('-').map(Number)
  return hoyISO(new Date(y, m - 1, d + n))
}
// "Esta semana" = viernes de esta semana (si hoy es sábado/domingo, el viernes que viene).
export function viernesDeEstaSemana(iso = hoyISO()) {
  const [y, m, d] = iso.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay() // 0 dom … 6 sáb
  const delta = dow === 6 ? 6 : dow === 0 ? 5 : 5 - dow
  return sumarDias(iso, delta)
}
// Para timestamps (created_at, recibido_at): día local, no el día UTC.
export function formatFechaHora(ts) {
  return ts ? formatFechaCorta(hoyISO(new Date(ts))) : ''
}
export function formatFechaCorta(iso) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' })
}

// ── Urgencia y orden ──────────────────────────────────────────────
// grupo: 0 atrasada · 1 hoy · 2 con fecha futura · 3 sin fecha
export function urgencia(s, hoy = hoyISO()) {
  if (!s.fecha_necesaria) return { grupo: 3, label: 'Sin fecha', color: 'var(--muted)', bg: 'var(--bg-elevated)' }
  if (s.fecha_necesaria < hoy) return { grupo: 0, label: 'Atrasada', color: 'var(--red)', bg: 'var(--red-dim)' }
  if (s.fecha_necesaria === hoy) return { grupo: 1, label: 'Hoy', color: 'var(--amber)', bg: 'var(--amber-dim)' }
  if (s.fecha_necesaria === sumarDias(hoy, 1)) return { grupo: 2, label: 'Mañana', color: 'var(--blue)', bg: 'var(--blue-dim)' }
  return { grupo: 2, label: formatFechaCorta(s.fecha_necesaria), color: 'var(--blue)', bg: 'var(--blue-dim)' }
}

export function ordenarPorUrgencia(lista, hoy = hoyISO()) {
  return [...lista].sort((a, b) => {
    const ga = urgencia(a, hoy).grupo, gb = urgencia(b, hoy).grupo
    if (ga !== gb) return ga - gb
    if (ga === 2 && a.fecha_necesaria !== b.fecha_necesaria) return a.fecha_necesaria < b.fecha_necesaria ? -1 : 1
    return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
  })
}

// "¿llegó?": comprado con fecha estimada ya pasada (calculado, no es estado).
export function preguntarSiLlego(s, hoy = hoyISO()) {
  return s.estado === 'comprado' && !!s.fecha_estimada_llegada && s.fecha_estimada_llegada < hoy
}

export function faltante(it) {
  return Math.max(0, Number(it.cantidad) - Number(it.cantidad_recibida || 0))
}

function fmtCant(n) {
  const v = Number(n)
  return Number.isInteger(v) ? String(v) : v.toLocaleString('es-CL', { maximumFractionDigits: 2 })
}

// Ítems en una línea. soloFaltante: para recibido_parcial.
export function itemsEnLinea(items = [], { soloFaltante = false } = {}) {
  return items
    .map(it => ({ ...it, q: soloFaltante ? faltante(it) : Number(it.cantidad) }))
    .filter(it => it.q > 0)
    .map(it => `${fmtCant(it.q)}${it.unidad ? ' ' + it.unidad : ''} ${it.material}`)
    .join(' · ')
}

// ── Lecturas ──────────────────────────────────────────────────────
export const getSolicitudesPorComprar = conLog('getSolicitudesPorComprar', async () => {
  const { data, error } = await supabase.from('solicitudes_material').select(SELECT_SOLICITUD)
    .eq('empresa_id', empresa())
    .in('estado', ['por_revisar', 'solicitado', 'recibido_parcial'])
  if (error) throw error
  return ordenarPorUrgencia(data ?? [])
})

export const getSolicitudesEnCamino = conLog('getSolicitudesEnCamino', async () => {
  const { data, error } = await supabase.from('solicitudes_material').select(SELECT_SOLICITUD)
    .eq('empresa_id', empresa())
    .eq('estado', 'comprado')
    .order('fecha_estimada_llegada', { ascending: true, nullsFirst: false })
  if (error) throw error
  return data ?? []
})

export const getSolicitudesRecibidas = conLog('getSolicitudesRecibidas', async () => {
  const desde = new Date(Date.now() - 30 * 86400000).toISOString()
  const { data, error } = await supabase.from('solicitudes_material').select(SELECT_SOLICITUD)
    .eq('empresa_id', empresa())
    .eq('estado', 'recibido')
    .gte('recibido_at', desde)
    .order('recibido_at', { ascending: false })
  if (error) throw error
  return data ?? []
})

export const getSolicitudesObra = conLog('getSolicitudesObra', async (projectId) => {
  const { data, error } = await supabase.from('solicitudes_material').select(SELECT_SOLICITUD)
    .eq('empresa_id', empresa())
    .eq('project_id', projectId)
    .neq('estado', 'cancelado')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
})

// Abiertas de esa obra en los últimos 7 días (para "¿es otro pedido o ya está acá?").
export const getAbiertasRecientesObra = conLog('getAbiertasRecientesObra', async (projectId, excluirId = null) => {
  const desde = new Date(Date.now() - 7 * 86400000).toISOString()
  let q = supabase.from('solicitudes_material').select('id, estado, created_at, fecha_necesaria, items:solicitud_material_items(material, cantidad, unidad, cantidad_recibida)')
    .eq('empresa_id', empresa())
    .eq('project_id', projectId)
    .in('estado', ['solicitado', 'comprado', 'recibido_parcial'])
    .gte('created_at', desde)
    .order('created_at', { ascending: false })
  if (excluirId) q = q.neq('id', excluirId)
  const { data, error } = await q
  if (error) throw error
  return data ?? []
})

// Proveedor sugerido: el de la última solicitud comprada de la empresa que
// tenga algún ítem con material ILIKE al indicado.
export const getProveedorSugerido = conLog('getProveedorSugerido', async (material) => {
  const texto = (material || '').trim().replace(/[%_]/g, '')
  if (!texto) return null
  const { data, error } = await supabase.from('solicitud_material_items')
    .select('solicitud:solicitudes_material!inner(provider_id, comprado_at, empresa_id)')
    .eq('empresa_id', empresa())
    .ilike('material', `%${texto}%`)
    .not('solicitud.provider_id', 'is', null)
    .not('solicitud.comprado_at', 'is', null)
    .limit(200)
  if (error) throw error
  const ultima = (data ?? []).map(r => r.solicitud).filter(Boolean)
    .sort((a, b) => (a.comprado_at < b.comprado_at ? 1 : -1))[0]
  return ultima?.provider_id ?? null
})

// ── Escrituras ────────────────────────────────────────────────────
function limpiarItems(items) {
  return items
    .map(it => ({ material: (it.material || '').trim(), cantidad: Number(String(it.cantidad).replace(',', '.')), unidad: (it.unidad || '').trim() || null }))
    .filter(it => it.material && it.cantidad > 0)
}

export const crearSolicitud = conLog('crearSolicitud', async ({ projectId, items, fechaNecesaria = null, nota = null, externo = false, providerId = null, fechaEstimadaLlegada = null }) => {
  const limpios = limpiarItems(items)
  if (!projectId) throw new Error('Elige la obra')
  if (limpios.length === 0) throw new Error('Agrega al menos un material con cantidad')
  const { data, error } = await supabase.rpc('crear_solicitud_material', {
    p_empresa_id: empresa(),
    p_project_id: projectId,
    p_items: limpios,
    p_fecha_necesaria: fechaNecesaria || null,
    p_nota: nota || null,
    p_externo: externo,
    p_provider_id: providerId || null,
    p_fecha_estimada_llegada: fechaEstimadaLlegada || null,
  })
  if (error) throw error
  return data
})

export const completarSolicitud = conLog('completarSolicitud', async ({ id, projectId, items, fechaNecesaria = null, nota = null }) => {
  const limpios = limpiarItems(items)
  if (!projectId) throw new Error('Elige la obra')
  if (limpios.length === 0) throw new Error('Agrega al menos un material con cantidad')
  const { error } = await supabase.rpc('completar_solicitud_material', {
    p_id: id, p_project_id: projectId, p_items: limpios,
    p_fecha_necesaria: fechaNecesaria || null, p_nota: nota || null,
  })
  if (error) throw error
})

// Un solo UPDATE para 1..N solicitudes.
export const marcarComprado = conLog('marcarComprado', async ({ ids, userId, providerId = null, fechaEstimadaLlegada = null }) => {
  if (!ids?.length) throw new Error('No hay pedidos seleccionados')
  const { data, error } = await supabase.from('solicitudes_material')
    .update({
      estado: 'comprado',
      comprado_por: userId,
      comprado_at: new Date().toISOString(),
      provider_id: providerId || null,
      fecha_estimada_llegada: fechaEstimadaLlegada || null,
    })
    .in('id', ids)
    .eq('empresa_id', empresa())
    .in('estado', ['solicitado', 'recibido_parcial'])
    .select('id')
  if (error) throw error
  return data?.length ?? 0
})

// recibidos: null = llegó todo; si no [{id, cantidad_recibida}] (total recibido por ítem)
export const registrarLlegada = conLog('registrarLlegada', async (id, recibidos = null) => {
  const { data, error } = await supabase.rpc('registrar_llegada_material', { p_id: id, p_recibidos: recibidos })
  if (error) throw error
  return data
})

export const cancelarSolicitud = conLog('cancelarSolicitud', async ({ id, userId }) => {
  const { data, error } = await supabase.from('solicitudes_material')
    .update({ estado: 'cancelado', cancelado_por: userId, cancelado_at: new Date().toISOString() })
    .eq('id', id)
    .eq('empresa_id', empresa())
    .in('estado', ['por_revisar', 'solicitado', 'comprado'])
    .select('id')
  if (error) throw error
  if (!data?.length) throw new Error('No se pudo cancelar (ya llegó o ya estaba cancelado)')
})

// Factura: mismo bucket privado 'documents' que Biblioteca/egresos.
export const adjuntarFactura = conLog('adjuntarFactura', async ({ solicitud, file, userId }) => {
  const { url } = await uploadDocumento(solicitud.project_id || 'sin-obra', file)
  const { error } = await supabase.from('solicitud_material_adjuntos').insert([{
    solicitud_id: solicitud.id, empresa_id: empresa(), archivo_url: url, subido_por: userId,
  }])
  if (error) throw error
})
