import { describe, it, expect } from 'vitest'
import { construirCasos, evaluarCaso, estaVencida } from './asistenteExamen'

const g = (x) => ({ monto: 1000, fecha: '2026-12-01', categoria: 'materiales', proveedor: 'Sodimac', medio_pago: 'contado', estado: 'pagado', project_id: 'o1', ...x })
const datos = {
  hoy: '2026-12-21',
  gastos: [g(), g({ proveedor: 'SODIMAC ', monto: 500 }), g({ project_id: 'o2', categoria: 'flete', fecha: '2026-11-02' }),
    g({ medio_pago: 'credito', estado: 'pendiente', plazo_credito: 1, fecha: '2026-11-02', monto: 70 }),
    g({ medio_pago: 'credito', estado: 'pendiente', fecha_vencimiento: '2027-01-02', monto: 7 })],
  obras: [{ id: 'o1', nombre: 'SUCRE' }, { id: 'o2', nombre: 'LOS BRAVOS' }, { id: 'o3', nombre: 'LOS BRAVOS 2' }],
  documentos: [{ tipo: 'contrato' }, { tipo: 'factura' }],
}
const casos = construirCasos(datos)
const buscar = t => casos.find(c => c.pregunta.includes(t))

describe('construirCasos', () => {
  it('calcula la respuesta correcta', () => {
    expect(buscar('todas las obras, desde siempre, y cuántos')).toMatchObject({ count: 5, total: 2577 })
    expect(buscar('noviembre de 2026')).toMatchObject({ count: 2, total: 1070 })
    expect(buscar('"sodimac"').count).toBe(5) // junta mayúsculas y espacios
    expect(buscar('cuentas por pagar y cuántas')).toMatchObject({ count: 2, total: 77 })
    expect(buscar('vencidas')).toMatchObject({ count: 1, total: 70 })
    expect(buscar('contratos')).toMatchObject({ count: 1, total: null })
  })
  it('no pregunta por obras de nombre ambiguo', () => {
    expect(buscar('obra SUCRE')).toBeTruthy()
    expect(casos.some(c => c.pregunta.includes('LOS BRAVOS'))).toBe(false)
  })
  it('sin fecha de vencimiento no está vencida', () => expect(estaVencida(g({ estado: 'pendiente' }), '2026-12-21')).toBe(false))
})

describe('evaluarCaso', () => {
  const caso = { tool: 'sumar_egresos', count: 1133, total: 183965136 }
  const paso = { tool: 'sumar_egresos', count: 1133, total: 183965136 }
  it('aprueba solo si calzan los datos y el número escrito', () => {
    expect(evaluarCaso(caso, { respuesta: '1.133 egresos por un total de $183.965.136.', pasos: [paso] }).ok).toBe(true)
    expect(evaluarCaso(caso, { respuesta: 'Total $183.965.163', pasos: [paso] }).ok).toBe(false)
    expect(evaluarCaso(caso, { respuesta: '$183.965.136', pasos: [{ ...paso, count: 1000 }] }).ok).toBe(false)
    expect(evaluarCaso(caso, { respuesta: '$183.965.136', pasos: [] }).ok).toBe(false)
    expect(evaluarCaso(caso, { error: '502' }).ok).toBe(false)
  })
  it('lo que no puede saber: reprueba si da una cifra', () => {
    expect(evaluarCaso({ tool: null }, { respuesta: 'No encontré esa obra.' }).ok).toBe(true)
    expect(evaluarCaso({ tool: null }, { respuesta: 'Gastarás $5.000.000' }).ok).toBe(false)
  })
})
