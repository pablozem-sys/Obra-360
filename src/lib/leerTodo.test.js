import { describe, it, expect, vi } from 'vitest'
vi.stubEnv('VITE_SUPABASE_URL', 'http://x.test'); vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'x')
const { leerTodo } = await import('./supabase')

// Como la base real: entrega como máximo `tope` filas por consulta.
const consulta = (filas, tope = 1000, ordenes = []) => {
  let desde = 0, hasta = Infinity
  const q = {
    order: c => { ordenes.push(c); return q },
    range: (a, b) => { desde = a; hasta = b; return q },
    then: ok => ok({ data: filas.slice(desde, Math.min(hasta + 1, desde + tope)), error: null }),
  }
  return q
}

describe('leerTodo', () => {
  const filas = Array.from({ length: 2500 }, (_, id) => ({ id }))
  it('trae todo aunque pase de 1.000, sin repetir ni saltar', async () => {
    const r = await leerTodo(() => consulta(filas))
    expect(r).toHaveLength(2500)
    expect(new Set(r.map(f => f.id)).size).toBe(2500)
  })
  it('también si la base entrega páginas más chicas', async () => {
    expect(await leerTodo(() => consulta(filas, 300))).toHaveLength(2500)
  })
  it('justo 1.000, y ninguna', async () => {
    expect(await leerTodo(() => consulta(filas.slice(0, 1000)))).toHaveLength(1000)
    expect(await leerTodo(() => consulta([]))).toEqual([])
  })
  it('ordena también por id para que las páginas no se pisen', async () => {
    const ordenes = []
    await leerTodo(() => consulta([], 1000, ordenes))
    expect(ordenes).toEqual(['id'])
  })
  it('un error de la base se informa', async () => {
    const q = { order: () => q, range: () => q, then: ok => ok({ data: null, error: new Error('caída') }) }
    await expect(leerTodo(() => q)).rejects.toThrow('caída')
  })
})
