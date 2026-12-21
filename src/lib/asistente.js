import { supabase, getEmpresaId } from './supabase'

export async function preguntarAsistente({ pregunta, projectId = null, prueba = false }) {
  const { data, error } = await supabase.functions.invoke('asistente-busqueda', {
    body: { pregunta, projectId, empresaId: getEmpresaId(), prueba },
  })
  if (error) {
    // Con un 4xx/5xx supabase-js no entrega el cuerpo: ahí viene el motivo real.
    const cuerpo = await error.context?.json?.().catch(() => null)
    throw new Error(cuerpo?.error || 'No se pudo conectar con el asistente. Prueba de nuevo en un momento.')
  }
  if (data?.error) throw new Error(data.error)
  return data
}

export async function evaluarConsulta(id, voto, comentario = null) {
  const { data, error } = await supabase.from('asistente_consultas')
    .update({ voto, comentario }).eq('id', id).select('id')
  if (error) throw error
  if (!data.length) throw new Error('No se guardó la evaluación')
}

export async function getConsultasPorRevisar() {
  const { data, error } = await supabase.from('asistente_consultas')
    .select('id, pregunta, respuesta, comentario, pasos, created_at')
    .eq('empresa_id', getEmpresaId()).eq('voto', -1).eq('revisada', false)
    .order('created_at', { ascending: false }).limit(100)
  if (error) throw error
  return data
}

export async function marcarRevisada(id) {
  const { error } = await supabase.from('asistente_consultas').update({ revisada: true }).eq('id', id)
  if (error) throw error
}

// Trae la tabla completa por páginas (la base corta en 1.000 filas).
async function leerTodo(tabla, columnas) {
  const filas = []
  let total = 0
  do {
    const { data, error, count } = await supabase.from(tabla).select(columnas, { count: 'exact' })
      .eq('empresa_id', getEmpresaId()).order('id').range(filas.length, filas.length + 999)
    if (error) throw error
    total = count
    if (!data.length) break
    filas.push(...data)
  } while (filas.length < total)
  if (filas.length !== total) throw new Error(`No se pudo leer ${tabla} completa`)
  return filas
}

export async function getDatosExamen() {
  const [gastos, obras, documentos] = await Promise.all([
    leerTodo('expenses', 'id, monto, fecha, categoria, proveedor, medio_pago, estado, plazo_credito, fecha_vencimiento, project_id'),
    leerTodo('projects', 'id, nombre'),
    leerTodo('documents', 'id, tipo'),
  ])
  return { gastos, obras, documentos }
}
