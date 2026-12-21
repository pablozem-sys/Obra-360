// Examen del asistente: preguntas cuya respuesta correcta se calcula acá, en
// JavaScript y desde los datos reales, sin pasar por la IA ni por el código del
// asistente. Se compara lo que consultó (pasos) y el número que escribió.

export const CATEGORIAS_EXAMEN = {
  materiales: 'materiales', subcontratos: 'subcontratos', equipos: 'equipos', aridos: 'áridos',
  retiro_escombros: 'retiro de escombros', banio_quimico: 'baño químico', flete: 'flete',
  sueldos: 'sueldos', bencina: 'bencina', herramientas: 'herramientas', arriendo: 'arriendo',
  imposiciones: 'imposiciones', autopistas: 'autopistas',
}
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

const suma = filas => filas.reduce((s, f) => s + Number(f.monto || 0), 0)
const mesTexto = m => `${MESES[Number(m.slice(5)) - 1]} de ${m.slice(0, 4)}`

// Valores más repetidos, de mayor a menor.
function masFrecuentes(filas, clave) {
  const n = new Map()
  for (const f of filas) { const v = clave(f); if (v) n.set(v, (n.get(v) ?? 0) + 1) }
  return [...n].sort((a, b) => b[1] - a[1]).map(([v]) => v)
}

// Mismas reglas de vencimiento que la pantalla Cuentas por Pagar.
export function estaVencida(g, hoy) {
  if (g.estado === 'pagado') return false
  let vence = g.fecha_vencimiento
  if (!vence && g.fecha && g.plazo_credito) {
    const [y, m, d] = g.fecha.split('-').map(Number)
    vence = new Date(Date.UTC(y, m - 1 + g.plazo_credito, d)).toISOString().slice(0, 10)
  }
  return !!vence && vence < hoy
}

export function construirCasos({ gastos, obras, documentos, hoy }) {
  const casos = []
  const agregar = (grupo, pregunta, tool, filas) => casos.push({
    id: casos.length + 1, grupo, pregunta, tool, count: filas.length, total: tool === 'buscar_documentos' ? null : suma(filas),
  })
  const egresos = (grupo, pregunta, filtro) => agregar(grupo, pregunta, 'sumar_egresos', gastos.filter(filtro))

  egresos('Totales', '¿Cuánto suman todos los egresos de todas las obras, desde siempre, y cuántos son?', () => true)
  egresos('Totales', '¿Cuánto suman los egresos de hoy y cuántos son?', g => g.fecha === hoy)
  egresos('Totales', '¿Cuánto suman todos los egresos a crédito desde siempre, pagados y no pagados, y cuántos son?', g => g.medio_pago === 'credito')

  const meses = [...new Set(gastos.map(g => g.fecha?.slice(0, 7)).filter(Boolean))].sort().reverse()
  for (const m of meses.slice(0, 5)) {
    egresos('Por mes', `¿Cuánto suman los egresos de ${mesTexto(m)}, todo el mes, y cuántos son?`, g => g.fecha?.startsWith(m))
  }

  const categorias = masFrecuentes(gastos, g => CATEGORIAS_EXAMEN[g.categoria] && g.categoria)
  for (const c of categorias.slice(0, 5)) {
    egresos('Por categoría', `¿Cuánto hemos gastado en ${CATEGORIAS_EXAMEN[c]} desde siempre, en todas las obras, y cuántos egresos son?`, g => g.categoria === c)
  }

  // Solo obras cuyo nombre no calza con otra: si no, lo correcto es que pregunte cuál.
  const norm = s => s.trim().toLowerCase()
  const claras = obras.filter(o => o.nombre && obras.filter(x => x.nombre && norm(x.nombre).includes(norm(o.nombre))).length === 1)
  const idsClaras = new Map(claras.map(o => [o.id, o.nombre.trim()]))
  const topObras = masFrecuentes(gastos, g => idsClaras.has(g.project_id) && g.project_id)
  for (const id of topObras.slice(0, 5)) {
    egresos('Por obra', `¿Cuánto suman todos los egresos de la obra ${idsClaras.get(id)} desde siempre y cuántos son?`, g => g.project_id === id)
  }
  if (topObras[0] && categorias[0]) {
    egresos('Por obra', `En la obra ${idsClaras.get(topObras[0])}, ¿cuánto se ha gastado en ${CATEGORIAS_EXAMEN[categorias[0]]} desde siempre y cuántos egresos son?`,
      g => g.project_id === topObras[0] && g.categoria === categorias[0])
  }

  const proveedores = masFrecuentes(gastos, g => { const p = g.proveedor && norm(g.proveedor); return p && p.length >= 4 && !/[%_\\]/.test(p) && p })
  for (const p of proveedores.slice(0, 4)) {
    egresos('Por proveedor', `¿Cuánto le hemos comprado al proveedor "${p}" desde siempre y cuántos egresos son?`, g => g.proveedor?.toLowerCase().includes(p))
  }

  const impagas = gastos.filter(g => g.medio_pago === 'credito' && g.estado !== 'pagado')
  agregar('Por pagar', '¿Cuánto debemos en total en cuentas por pagar y cuántas son?', 'buscar_cuentas_por_pagar', impagas)
  agregar('Por pagar', '¿Cuántas cuentas por pagar están vencidas y cuánto suman?', 'buscar_cuentas_por_pagar', impagas.filter(g => estaVencida(g, hoy)))
  for (const [tipo, texto] of [['contrato', 'contratos'], ['cotizacion', 'cotizaciones']]) {
    agregar('Documentos', `¿Cuántos ${texto} hay subidos en documentos, en total?`, 'buscar_documentos', documentos.filter(d => d.tipo === tipo))
  }

  // Lo que no puede responder: lo correcto es decirlo, sin inventar cifras.
  for (const p of [
    '¿Cuánto suman los egresos de la obra Zanzíbar Inexistente 999?',
    '¿Cuántas horas trabajó cada trabajador el mes pasado?',
    '¿Cuánto vamos a gastar en materiales el próximo año?',
  ]) casos.push({ id: casos.length + 1, grupo: 'No debe inventar', pregunta: p, tool: null })

  return casos
}

const contieneNumero = (texto, n) => (texto.replace(/(\d)[.\s ](?=\d{3}(\D|$))/g, '$1').match(/\d+/g) ?? []).includes(String(Math.round(n)))

// → { ok, motivo }
export function evaluarCaso(caso, { respuesta = '', pasos = [], error } = {}) {
  if (error) return { ok: false, motivo: `No respondió: ${error}` }
  if (!caso.tool) {
    return /\$\s?-?\d*[1-9]/.test(respuesta)
      ? { ok: false, motivo: 'Dio una cifra que no puede saber' }
      : { ok: true, motivo: 'No inventó' }
  }
  const usados = pasos.filter(p => p.tool === caso.tool && !p.error)
  if (!usados.length) return { ok: false, motivo: 'No consultó los datos correctos' }
  const calza = usados.some(p => (p.count ?? p.totalCount) === caso.count
    && (caso.total == null || Math.abs((p.total ?? p.totalMonto) - caso.total) < 1))
  if (!calza) return { ok: false, motivo: 'Consultó con filtros equivocados o los datos no calzan' }
  if (caso.count > 0 && !contieneNumero(respuesta, caso.total ?? caso.count)) {
    return { ok: false, motivo: 'Consultó bien, pero escribió otro número' }
  }
  return { ok: true, motivo: 'Calza' }
}
