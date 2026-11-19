import { describe, it, expect } from 'vitest'
import { ordenarPorUrgencia, urgencia, viernesDeEstaSemana, sumarDias, itemsEnLinea, preguntarSiLlego } from './materiales'

const HOY = '2026-11-19' // jueves

describe('orden por urgencia', () => {
  const s = (id, fecha, created) => ({ id, fecha_necesaria: fecha, created_at: created })
  it('atrasadas, hoy, por fecha asc, sin fecha; dentro del grupo la más antigua primero', () => {
    const lista = [
      s('sinfecha-nueva', null, '2026-11-18T10:00:00Z'),
      s('semana', '2026-11-21', '2026-11-10T10:00:00Z'),
      s('hoy-nueva', HOY, '2026-11-19T09:00:00Z'),
      s('atrasada', '2026-11-17', '2026-11-15T10:00:00Z'),
      s('manana', '2026-11-20', '2026-11-19T08:00:00Z'),
      s('sinfecha-vieja', null, '2026-11-01T10:00:00Z'),
      s('hoy-vieja', HOY, '2026-11-12T09:00:00Z'),
    ]
    expect(ordenarPorUrgencia(lista, HOY).map(x => x.id)).toEqual([
      'atrasada', 'hoy-vieja', 'hoy-nueva', 'manana', 'semana', 'sinfecha-vieja', 'sinfecha-nueva',
    ])
  })
  it('etiquetas', () => {
    expect(urgencia({ fecha_necesaria: '2026-11-18' }, HOY).label).toBe('Atrasada')
    expect(urgencia({ fecha_necesaria: HOY }, HOY).label).toBe('Hoy')
    expect(urgencia({ fecha_necesaria: '2026-11-20' }, HOY).label).toBe('Mañana')
    expect(urgencia({ fecha_necesaria: null }, HOY).label).toBe('Sin fecha')
  })
})

describe('fechas', () => {
  it('esta semana = viernes', () => {
    expect(viernesDeEstaSemana('2026-11-16')).toBe('2026-11-20') // lunes
    expect(viernesDeEstaSemana('2026-11-20')).toBe('2026-11-20') // viernes
    expect(viernesDeEstaSemana('2026-11-21')).toBe('2026-11-27') // sábado → próximo
    expect(viernesDeEstaSemana('2026-11-22')).toBe('2026-11-27') // domingo → próximo
  })
  it('sumarDias cruza mes', () => { expect(sumarDias('2026-11-30', 1)).toBe('2026-12-01') })
})

describe('ítems y ¿llegó?', () => {
  const items = [
    { material: 'cemento', cantidad: 10, unidad: 'sacos', cantidad_recibida: 10 },
    { material: 'malla acma', cantidad: 4, unidad: null, cantidad_recibida: 1 },
  ]
  it('línea completa y solo faltante', () => {
    expect(itemsEnLinea(items)).toBe('10 sacos cemento · 4 malla acma')
    expect(itemsEnLinea(items, { soloFaltante: true })).toBe('3 malla acma')
  })
  it('¿llegó? solo si comprado y pasó la fecha estimada', () => {
    expect(preguntarSiLlego({ estado: 'comprado', fecha_estimada_llegada: '2026-11-18' }, HOY)).toBe(true)
    expect(preguntarSiLlego({ estado: 'comprado', fecha_estimada_llegada: HOY }, HOY)).toBe(false)
    expect(preguntarSiLlego({ estado: 'solicitado', fecha_estimada_llegada: '2026-11-01' }, HOY)).toBe(false)
  })
})
